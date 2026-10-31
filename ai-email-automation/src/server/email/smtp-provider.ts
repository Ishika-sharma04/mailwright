/**
 * smtp-provider.ts — Send from your own mailbox with an APP PASSWORD over SMTP.
 *
 * This is how most people connect Gmail without any Google Cloud setup:
 *   1. turn on 2-Step Verification in the Google account,
 *   2. create an app password (Google shows 16 letters, e.g. "abcd efgh ijkl mnop"),
 *   3. paste it into Sender accounts → Gmail.
 * The app password is NOT the Google account password. It only gives mail access,
 * Google shows it once, and the owner can revoke it at any time. We store it
 * encrypted (AES-256-GCM with APP_SECRET) and never send it back to the browser.
 *
 * Works the same way with other providers that offer SMTP + app passwords
 * (Yahoo, Zoho, iCloud, Fastmail…) via the "Other email" option.
 *
 * ERROR MAPPING (see provider.ts for what each kind means to the worker):
 *   535/534/530 at login           → auth       (pause; the user must reconnect)
 *   5xx at RCPT (no such mailbox)  → permanent + bounce (address suppressed)
 *   Gmail "5.4.5" daily limit      → temporary, retry in an hour
 *   any 4xx / connection problems  → temporary  (safe: nothing was accepted yet)
 *   connection lost AFTER the full message was sent → unknown (may have been
 *     delivered; never retried automatically to avoid a duplicate email)
 */
import { decryptSecret } from "../crypto/encryption";
import { buildMimeMessage, ProviderError, type EmailProvider, type OutgoingEmail, type SenderAccountRecord } from "./provider";
import { SmtpError, smtpSend, type SmtpOptions } from "./smtp-client";

/**
 * Test hook: send every SMTP connection to a local test server (with its own
 * self-signed certificate) instead of the real mail server. Never set in the app.
 */
let testServer: { port: number; ca: string } | null = null;
export function setSmtpTestServer(server: { port: number; ca: string } | null): void {
  testServer = server;
}

export function smtpOptionsFor(account: SenderAccountRecord): SmtpOptions {
  if (!account.accessTokenEnc || !account.smtpHost || !account.smtpPort) {
    throw new ProviderError("auth", "This sender has no saved app password. Reconnect it in Sender accounts.");
  }
  const base = { user: account.email, pass: decryptSecret(account.accessTokenEnc) };
  if (testServer) return { ...base, host: "127.0.0.1", servername: "localhost", port: testServer.port, secure: true, ca: testServer.ca };
  return { ...base, host: account.smtpHost, port: account.smtpPort };
}

/** Turn an SmtpError into the worker's error categories. */
export function classifySmtpError(err: unknown): ProviderError {
  if (!(err instanceof SmtpError)) return new ProviderError("temporary", (err as Error)?.message ?? "Unknown SMTP error");
  const { code, stage, message } = err;
  if (err.afterMessageSent && code === null) {
    return new ProviderError("unknown", `Connection lost after the email was handed to the mail server; it may have been sent. ${message}`);
  }
  if (stage === "auth" && code !== null && code >= 500) {
    return new ProviderError("auth", `The mail server rejected the app password (${message}). Create a new app password and reconnect this sender.`);
  }
  if (/5\.4\.5|sending limit|quota/i.test(message)) {
    return new ProviderError("temporary", `Daily sending limit reached at the mail provider. Will retry later. (${message})`, 60 * 60 * 1000);
  }
  if (code !== null && code >= 400 && code < 500) return new ProviderError("temporary", `Mail server asked to try later: ${message}`);
  if (stage === "rcpt" && code !== null && code >= 500) return new ProviderError("permanent", `Recipient address rejected: ${message}`, undefined, true);
  if (code !== null && code >= 500) return new ProviderError("permanent", `Mail server refused the message: ${message}`);
  return new ProviderError("temporary", message);
}

export const smtpProvider: EmailProvider = {
  id: "smtp",
  label: "Gmail / email app password",
  simulated: false,
  // SMTP has no idempotency keys: an ambiguous failure is "unknown", never auto-retried.
  idempotentSends: false,
  // Reading replies would need IMAP; until then follow-ups that depend on replies are held.
  supportsReplyDetection: false,
  // Nothing to configure on the server: each user brings their own app password.
  isConfigured: () => true,
  setupHint: "Each user connects their own mailbox with an app password. No server setup needed.",

  async send(account: SenderAccountRecord, email: OutgoingEmail) {
    const raw = buildMimeMessage({ email: account.email, name: account.displayName }, email);
    try {
      const res = await smtpSend(smtpOptionsFor(account), { from: account.email, to: email.to }, raw);
      // Gmail replies "2.0.0 OK  1730000000 abc123.45 - gsmtp"; keep it as the message reference.
      return { providerMessageId: res.response.slice(0, 200) || email.idempotencyKey, simulated: false };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw classifySmtpError(err);
    }
  },
};
