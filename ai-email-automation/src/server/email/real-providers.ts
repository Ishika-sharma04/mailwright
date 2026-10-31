/**
 * real-providers.ts — Adapters for real email APIs: Gmail API, Microsoft Graph
 * and Resend (a transactional email service).
 *
 * STATUS: Implemented against the providers' documented REST APIs but NOT
 * verified end-to-end in this build environment (no credentials were available).
 * They are only usable after you configure credentials and connect an account;
 * until then the UI shows them as "Not configured". See README → Email providers.
 */
import { config } from "../config";
import { fetchWithTimeout, NetworkFailure } from "../lib/http-client";
import { decryptSecret } from "../crypto/encryption";
import { getAccessToken, isOAuthConfigured } from "./oauth";
import {
  buildMimeMessage,
  classifyHttpError,
  ProviderError,
  type EmailProvider,
  type OutgoingEmail,
  type ReplyCheckResult,
  type SenderAccountRecord,
} from "./provider";

const SEND_TIMEOUT = 30_000;

/** Convert network failures: ambiguous ones become "unknown" (never auto-retried). */
// A network error AFTER the request may have reached the provider is ambiguous. If the
// provider supports idempotency keys a retry is safe ("temporary"); otherwise we must not
// retry automatically ("unknown"), or the recipient could get the email twice.
function wrapNetwork(err: unknown, idempotent: boolean): never {
  if (err instanceof NetworkFailure) {
    throw new ProviderError(err.ambiguous && !idempotent ? "unknown" : "temporary", err.message);
  }
  throw err;
}

// Gmail: send = POST a base64url-encoded MIME message to users/me/messages/send.
// Reply check = search the mailbox for messages from the recipient since the first send.
export const gmailProvider: EmailProvider = {
  id: "gmail",
  label: "Gmail (Google Workspace)",
  simulated: false,
  // Gmail's send endpoint has no idempotency key, so ambiguous timeouts are "unknown".
  idempotentSends: false,
  supportsReplyDetection: true,
  isConfigured: () => isOAuthConfigured("gmail"),
  setupHint: "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (Google Cloud Console → OAuth client, Gmail API enabled).",

  async send(account: SenderAccountRecord, email: OutgoingEmail) {
    const token = await getAccessToken(account);
    const raw = Buffer.from(buildMimeMessage({ email: account.email, name: account.displayName }, email)).toString("base64url");
    let res: Response;
    try {
      res = await fetchWithTimeout(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }) },
        SEND_TIMEOUT,
      );
    } catch (err) {
      wrapNetwork(err, false);
    }
    if (!res.ok) throw classifyHttpError(res.status, await res.text(), res.headers.get("retry-after"));
    const body = (await res.json()) as { id: string; threadId?: string };
    return { providerMessageId: body.id, threadId: body.threadId, simulated: false };
  },

  async checkReply(account, query): Promise<ReplyCheckResult> {
    try {
      const token = await getAccessToken(account);
      const after = Math.floor(new Date(query.since).getTime() / 1000);
      const q = encodeURIComponent(`from:${query.from} after:${after}`);
      const res = await fetchWithTimeout(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=${q}`, { headers: { Authorization: `Bearer ${token}` } }, 15000);
      if (!res.ok) return { checked: false, replied: false };
      const body = (await res.json()) as { messages?: { id: string }[] };
      const first = body.messages?.[0];
      return first ? { checked: true, replied: true, messageId: first.id, receivedAt: new Date().toISOString() } : { checked: true, replied: false };
    } catch {
      return { checked: false, replied: false };
    }
  },
};

// Microsoft Graph: send = POST /me/sendMail (answers 202 with no message id).
// Reply check = filter /me/messages by sender address and received date.
export const microsoftProvider: EmailProvider = {
  id: "microsoft",
  label: "Microsoft 365 / Outlook (Graph)",
  simulated: false,
  idempotentSends: false,
  supportsReplyDetection: true,
  isConfigured: () => isOAuthConfigured("microsoft"),
  setupHint: "Set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in .env (Azure portal → App registrations, Mail.Send + Mail.Read delegated permissions).",

  async send(account, email) {
    const token = await getAccessToken(account);
    const message = {
      subject: email.subject,
      body: { contentType: "HTML", content: email.html },
      toRecipients: [{ emailAddress: { address: email.to } }],
      internetMessageHeaders: Object.entries(email.headers)
        .filter(([k]) => k.toLowerCase().startsWith("x-") || k.toLowerCase().startsWith("list-"))
        .map(([name, value]) => ({ name, value })),
    };
    let res: Response;
    try {
      res = await fetchWithTimeout(
        "https://graph.microsoft.com/v1.0/me/sendMail",
        { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ message, saveToSentItems: true }) },
        SEND_TIMEOUT,
      );
    } catch (err) {
      wrapNetwork(err, false);
    }
    if (res.status !== 202 && !res.ok) throw classifyHttpError(res.status, await res.text(), res.headers.get("retry-after"));
    // Graph's sendMail returns 202 with no message id; we record our own key.
    return { providerMessageId: `graph-${email.idempotencyKey}`, simulated: false };
  },

  async checkReply(account, query) {
    try {
      const token = await getAccessToken(account);
      const filter = encodeURIComponent(`from/emailAddress/address eq '${query.from.replace(/'/g, "''")}' and receivedDateTime ge ${query.since}`);
      const res = await fetchWithTimeout(`https://graph.microsoft.com/v1.0/me/messages?$top=1&$select=id,receivedDateTime&$filter=${filter}`, { headers: { Authorization: `Bearer ${token}` } }, 15000);
      if (!res.ok) return { checked: false, replied: false };
      const body = (await res.json()) as { value?: { id: string; receivedDateTime: string }[] };
      const first = body.value?.[0];
      return first ? { checked: true, replied: true, messageId: first.id, receivedAt: first.receivedDateTime } : { checked: true, replied: false };
    } catch {
      return { checked: false, replied: false };
    }
  },
};

// Resend: transactional API with an Idempotency-Key header (so retries are safe).
// It has no inbox access, so it cannot detect replies.
export const resendProvider: EmailProvider = {
  id: "resend",
  label: "Resend (transactional email API)",
  simulated: false,
  // Resend honours the Idempotency-Key header, so retries cannot duplicate.
  idempotentSends: true,
  // A transactional API cannot read your inbox, so replies cannot be detected.
  supportsReplyDetection: false,
  isConfigured: () => Boolean(config.RESEND_API_KEY),
  setupHint: "Set RESEND_API_KEY in .env and verify your sending domain in the Resend dashboard.",

  async send(account, email) {
    const apiKey = config.RESEND_API_KEY ?? (account.accessTokenEnc ? decryptSecret(account.accessTokenEnc) : "");
    if (!apiKey) throw new ProviderError("auth", "RESEND_API_KEY is not configured.");
    let res: Response;
    try {
      res = await fetchWithTimeout(
        "https://api.resend.com/emails",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": email.idempotencyKey },
          body: JSON.stringify({
            from: account.displayName ? `${account.displayName} <${account.email}>` : account.email,
            to: [email.to],
            subject: email.subject,
            text: email.text,
            html: email.html,
            headers: email.headers,
          }),
        },
        SEND_TIMEOUT,
      );
    } catch (err) {
      wrapNetwork(err, true);
    }
    if (!res.ok) throw classifyHttpError(res.status, await res.text(), res.headers.get("retry-after"));
    const body = (await res.json()) as { id: string };
    return { providerMessageId: body.id, simulated: false };
  },
};
