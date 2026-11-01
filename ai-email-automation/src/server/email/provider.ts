/**
 * provider.ts — The email-provider abstraction.
 *
 * WHY: Email GENERATION (AI drafts) and email DELIVERY are deliberately separate.
 * The queue worker only knows this interface; whether a message goes through the
 * mock outbox, Gmail, Microsoft Graph or Resend is decided by the sender account.
 * Adding a provider = implement `EmailProvider` + register it in providers.ts.
 *
 * ERROR CLASSIFICATION (drives retry behaviour in the worker):
 *   temporary → safe to retry later with exponential backoff (429, 5xx, network
 *               error BEFORE the request was accepted).
 *   permanent → retrying cannot help (invalid recipient, rejected message).
 *   unknown   → the request may or may not have been delivered (e.g. timeout
 *               after sending to a provider without idempotency keys). We NEVER
 *               auto-retry these, because that could send a duplicate email.
 *   auth      → the sender account's authorization is broken; pause and ask the user.
 */
export type ProviderId = "mock" | "gmail" | "microsoft" | "resend" | "smtp" | "apps_script";

export interface SenderAccountRecord {
  id: string;
  userId: string;
  provider: ProviderId;
  email: string;
  displayName: string;
  status: "connected" | "error" | "disconnected";
  capabilities: string[];
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  tokenExpiresAt: string | null;
  dailyLimit: number;
  /** Only for provider "smtp": mail server and port (e.g. smtp.gmail.com, 465). */
  smtpHost: string | null;
  smtpPort: number | null;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  /** Stable per job: providers that support it use it to drop duplicate requests. */
  idempotencyKey: string;
}

export interface SendResult {
  providerMessageId: string;
  threadId?: string;
  /** true when nothing was really sent (mock provider). Never reported as a real send. */
  simulated: boolean;
}

export type ProviderErrorKind = "temporary" | "permanent" | "unknown" | "auth";

export class ProviderError extends Error {
  constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly retryAfterMs?: number,
    public readonly bounce = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ReplyCheckResult {
  /** false = the mailbox could not be checked; callers must not assume "no reply". */
  checked: boolean;
  replied: boolean;
  messageId?: string;
  receivedAt?: string;
}

export interface EmailProvider {
  id: ProviderId;
  label: string;
  /** Simulated providers never deliver real email. */
  simulated: boolean;
  /** True if retrying a send with the same idempotency key cannot create a duplicate. */
  idempotentSends: boolean;
  /** Can this provider check the mailbox for replies (needed for follow-up stop rules)? */
  supportsReplyDetection: boolean;
  /** Is the provider configured on this server (credentials present)? */
  isConfigured(): boolean;
  setupHint: string;
  send(account: SenderAccountRecord, email: OutgoingEmail): Promise<SendResult>;
  checkReply?(account: SenderAccountRecord, query: { from: string; since: string; threadId?: string | null }): Promise<ReplyCheckResult>;
}

/** Map an HTTP status from a provider API into our error categories. */
export function classifyHttpError(status: number, body: string, retryAfterHeader?: string | null): ProviderError {
  const snippet = body.slice(0, 300);
  if (status === 401) return new ProviderError("auth", `Provider rejected the credentials (401). Reconnect the sender account. ${snippet}`);
  if (status === 429) {
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) * 1000 : undefined;
    return new ProviderError("temporary", `Provider rate limit reached (429). ${snippet}`, Number.isFinite(retryAfter) ? retryAfter : undefined);
  }
  if (status >= 500) return new ProviderError("temporary", `Provider server error (${status}). ${snippet}`);
  if (status === 403) return new ProviderError("permanent", `Provider refused the request (403) — check sending permissions and quotas. ${snippet}`);
  return new ProviderError("permanent", `Provider rejected the message (${status}). ${snippet}`);
}

/** Build an RFC 5322 MIME message (used by the Gmail API, which takes raw messages). */
export function buildMimeMessage(from: { email: string; name: string }, email: OutgoingEmail): string {
  const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`);
  const boundary = `b_${email.idempotencyKey.replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}`;
  const fromHeader = from.name ? `${encodeHeader(from.name)} <${from.email}>` : from.email;
  const extra = Object.entries(email.headers).map(([k, v]) => `${k}: ${v.replace(/[\r\n]/g, " ")}`);
  // Base64 lines must stay short (RFC 2045: 76 characters) for SMTP servers.
  const b64 = (v: string) => (Buffer.from(v, "utf8").toString("base64").match(/.{1,76}/g) ?? [""]).join("\r\n");
  const domain = from.email.split("@")[1] ?? "localhost";
  const hasMessageId = Object.keys(email.headers).some((k) => k.toLowerCase() === "message-id");
  return [
    `From: ${fromHeader}`,
    `To: ${email.to}`,
    `Subject: ${encodeHeader(email.subject.replace(/[\r\n]/g, " "))}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    // A stable Message-ID per job: if a send is ever repeated, mail systems can spot the duplicate.
    ...(hasMessageId ? [] : [`Message-ID: <${email.idempotencyKey.replace(/[^a-zA-Z0-9.-]/g, "")}@${domain}>`]),
    "MIME-Version: 1.0",
    ...extra,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(email.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(email.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}
