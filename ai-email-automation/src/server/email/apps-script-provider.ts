/**
 * apps-script-provider.ts — Send from your own Gmail through a Google Apps
 * Script web app that you deploy in your account (see shared/apps-script.ts).
 *
 * Use this when the server cannot reach smtp.gmail.com (Render's free plan
 * blocks ports 465/587) and you do not want a Google Cloud project. Everything
 * goes over HTTPS to script.google.com.
 *
 * STORED CREDENTIAL: { url, key } as JSON, encrypted with APP_SECRET in
 * access_token_enc, never sent back to the browser. The key stops anyone else
 * who learns the URL from sending through the script.
 *
 * ERROR MAPPING:
 *   wrong key / script not reachable as "Anyone"   → auth (pause; reconnect)
 *   Apps Script daily email quota (~100/day)       → temporary, retry in an hour
 *   invalid recipient address                      → permanent + bounce
 *   other script errors                            → temporary (nothing was sent)
 *   timeout after the request was sent             → unknown (never auto-retried)
 */
import { decryptSecret } from "../crypto/encryption";
import { fetchWithTimeout, NetworkFailure } from "../lib/http-client";
import { buildMimeMessage, classifyHttpError, ProviderError, type EmailProvider, type ReplyCheckResult, type SenderAccountRecord } from "./provider";

export interface AppsScriptCredential {
  url: string;
  key: string;
}

type ScriptReply = { ok: true; [k: string]: unknown } | { ok: false; kind: string; error: string };

export function appsScriptCredential(account: SenderAccountRecord): AppsScriptCredential {
  if (!account.accessTokenEnc) throw new ProviderError("auth", "This sender has no saved Apps Script link. Reconnect it in Sender accounts.");
  return JSON.parse(decryptSecret(account.accessTokenEnc)) as AppsScriptCredential;
}

/**
 * POST one request to the script. Apps Script answers a POST with a redirect to
 * the result, which fetch follows. A non-JSON answer is Google's own page (most
 * often a sign-in page because the deployment is not shared with "Anyone").
 */
export async function callAppsScript(cred: AppsScriptCredential, body: Record<string, unknown>, timeoutMs: number): Promise<ScriptReply> {
  const res = await fetchWithTimeout(cred.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, key: cred.key }) }, timeoutMs);
  const text = await res.text();
  // Google answers with its own HTML page (not our script's JSON) when the link is wrong or not shared publicly.
  if (!res.ok && /^\s*</.test(text)) {
    if (res.status === 404) throw new ProviderError("auth", "Google could not find this Apps Script link (404). Copy the Web app URL again from Deploy → Manage deployments — it must end with /exec.");
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError(
        "auth",
        `Google refused access to the script (${res.status}). In Apps Script open Deploy → Manage deployments → edit, and set "Who has access" to "Anyone" (not "Anyone within your company" or "Only myself"), then deploy a new version. Company (Google Workspace) accounts may not offer "Anyone" — then your Workspace admin must allow it, or use a personal Gmail.`,
      );
    }
  }
  if (!res.ok) throw classifyHttpError(res.status, text, res.headers.get("retry-after"));
  try {
    return JSON.parse(text) as ScriptReply;
  } catch {
    // Company (Google Workspace) links look like script.google.com/a/macros/<domain>/…; their admins
    // often allow sharing only inside the company, which Mailwright's server cannot use.
    const workspace = /\/a\/macros\/([^/]+)\//.exec(cred.url)?.[1];
    throw new ProviderError(
      "auth",
      workspace
        ? `The Apps Script did not answer. This is a company (${workspace}) Google account: the deployment's "Who has access" must be "Anyone" — "Anyone within ${workspace}" does not work. If "Anyone" is not in the list, your Google Workspace admin has turned it off; ask them to allow it, or use a personal Gmail for the script.`
        : "The Apps Script did not answer. Check it is deployed as a Web app with \"Execute as: Me\" and \"Who has access: Anyone\", and that you used the /exec link.",
    );
  }
}

/** Turn a script failure into the worker's error categories. */
export function classifyScriptFailure(reply: { kind: string; error: string }): ProviderError {
  if (reply.kind === "auth") return new ProviderError("auth", "The Apps Script rejected the key. Copy the script again from Sender accounts, redeploy it and reconnect.");
  if (reply.kind === "quota") return new ProviderError("temporary", `Gmail's daily Apps Script email limit reached. Will retry later. (${reply.error})`, 60 * 60 * 1000);
  if (reply.kind === "recipient") return new ProviderError("permanent", `Recipient address rejected: ${reply.error}`, undefined, true);
  return new ProviderError("temporary", `Apps Script error: ${reply.error}`);
}

export const appsScriptProvider: EmailProvider = {
  id: "apps_script",
  label: "Gmail via Apps Script",
  simulated: false,
  // The script drops repeats of the same key for 6 hours, but that cache is best effort,
  // so ambiguous timeouts stay "unknown" rather than being retried automatically.
  idempotentSends: false,
  supportsReplyDetection: true,
  isConfigured: () => true,
  setupHint: "Each user deploys a small Apps Script from their own Gmail. Works where mail ports are blocked (e.g. Render free plan).",

  async send(account, email) {
    const cred = appsScriptCredential(account);
    const mime = buildMimeMessage({ email: account.email, name: account.displayName }, email);
    let reply: ScriptReply;
    try {
      reply = await callAppsScript(
        cred,
        { action: "send", idempotencyKey: email.idempotencyKey, mime, to: email.to, subject: email.subject, text: email.text, html: email.html, fromName: account.displayName },
        60_000,
      );
    } catch (err) {
      if (err instanceof NetworkFailure) throw new ProviderError(err.ambiguous ? "unknown" : "temporary", err.message);
      throw err;
    }
    if (!reply.ok) throw classifyScriptFailure(reply);
    return { providerMessageId: String(reply.id), threadId: reply.threadId ? String(reply.threadId) : undefined, simulated: false };
  },

  async checkReply(account, query): Promise<ReplyCheckResult> {
    try {
      const reply = await callAppsScript(appsScriptCredential(account), { action: "checkReply", from: query.from, since: query.since }, 30_000);
      if (!reply.ok) return { checked: false, replied: false };
      return reply.replied
        ? { checked: true, replied: true, messageId: String(reply.messageId), receivedAt: String(reply.receivedAt) }
        : { checked: true, replied: false };
    } catch {
      return { checked: false, replied: false };
    }
  },
};
