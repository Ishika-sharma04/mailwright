/**
 * senders.service.ts — Sender (mailbox) accounts the user sends from.
 *
 * Rules enforced here:
 *  - An account is only "connected" after the provider verified it (OAuth +
 *    profile lookup), or for the simulated mock account which never sends.
 *  - Every query is scoped by user_id — users can never see or use another
 *    user's sender account, even if they guess its id.
 *  - Tokens are stored encrypted and are NEVER returned to the browser.
 */
import { z } from "zod";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { badRequest, notFound } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { encryptSecret } from "../../crypto/encryption";
import { normaliseAppPassword, SmtpError, smtpVerify } from "../../email/smtp-client";
import { smtpOptionsFor } from "../../email/smtp-provider";
import { getProvider, PROVIDERS } from "../../email/providers";
import type { ProviderId, SenderAccountRecord } from "../../email/provider";
import type { OAuthResult } from "../../email/oauth";
import { audit } from "../audit/audit.service";
import { logger } from "../../lib/logger";
import { NetworkFailure } from "../../lib/http-client";
import { callAppsScript } from "../../email/apps-script-provider";
import { APPS_SCRIPT_URL_PATTERN } from "../../../shared/apps-script";

interface SenderRow {
  id: string;
  user_id: string;
  provider: ProviderId;
  email: string;
  display_name: string;
  status: "connected" | "error" | "disconnected";
  capabilities: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  daily_limit: number;
  is_default: number;
  last_error: string | null;
  verified_at: string | null;
  created_at: string;
  smtp_host: string | null;
  smtp_port: number | null;
}

export function toRecord(r: SenderRow): SenderAccountRecord {
  return {
    id: r.id,
    userId: r.user_id,
    provider: r.provider,
    email: r.email,
    displayName: r.display_name,
    status: r.status,
    capabilities: parseJson(r.capabilities, []),
    accessTokenEnc: r.access_token_enc,
    refreshTokenEnc: r.refresh_token_enc,
    tokenExpiresAt: r.token_expires_at,
    dailyLimit: r.daily_limit,
    smtpHost: r.smtp_host,
    smtpPort: r.smtp_port,
  };
}

/** Public view: what the UI may see (no tokens). */
export function toPublic(r: SenderRow) {
  const provider = getProvider(r.provider);
  return {
    id: r.id,
    provider: r.provider,
    providerLabel: provider.label,
    email: r.email,
    displayName: r.display_name,
    status: r.status,
    capabilities: parseJson<string[]>(r.capabilities, []),
    dailyLimit: r.daily_limit,
    isDefault: Boolean(r.is_default),
    isSimulated: provider.simulated,
    supportsReplyDetection: provider.supportsReplyDetection,
    lastError: r.last_error,
    verifiedAt: r.verified_at,
    createdAt: r.created_at,
  };
}
export type PublicSender = ReturnType<typeof toPublic>;

export function createMockSender(userId: string, email: string, name: string): string {
  const id = newId();
  const ts = nowIso();
  exec(
    `INSERT INTO sender_accounts (id, user_id, provider, email, display_name, status, capabilities, daily_limit, is_default, verified_at, created_at, updated_at)
     VALUES (?, ?, 'mock', ?, ?, 'connected', '["send","read_replies"]', 200, 1, ?, ?, ?)`,
    [id, userId, email, name, ts, ts, ts],
  );
  return id;
}

export function listSenders(userId: string) {
  return many<SenderRow>("SELECT * FROM sender_accounts WHERE user_id = ? AND status != 'disconnected' ORDER BY is_default DESC, created_at", [userId]).map(toPublic);
}

export function getSenderRow(userId: string, id: string): SenderRow {
  const row = one<SenderRow>("SELECT * FROM sender_accounts WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw notFound("Sender account");
  return row;
}

/** Used by the worker (already knows the owner from the job row). */
export function getSenderRecord(id: string): SenderAccountRecord | null {
  const row = one<SenderRow>("SELECT * FROM sender_accounts WHERE id = ?", [id]);
  return row ? toRecord(row) : null;
}

export function getDefaultSenderId(userId: string): string | null {
  return one<{ id: string }>("SELECT id FROM sender_accounts WHERE user_id = ? AND status = 'connected' ORDER BY is_default DESC, created_at LIMIT 1", [userId])?.id ?? null;
}

export function providerOverview() {
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id,
    label: p.label,
    simulated: p.simulated,
    configured: p.isConfigured(),
    supportsReplyDetection: p.supportsReplyDetection,
    connectMethod: p.id === "mock" ? "instant" : p.id === "resend" ? "api_key_env" : p.id === "smtp" ? "app_password" : p.id === "apps_script" ? "apps_script" : "oauth",
    setupHint: p.setupHint,
  }));
}

export function addMockSender(userId: string, email: string, displayName: string) {
  const existing = one<SenderRow>("SELECT * FROM sender_accounts WHERE user_id = ? AND provider = 'mock' AND email = ?", [userId, email]);
  if (existing) {
    exec("UPDATE sender_accounts SET status = 'connected', display_name = ?, updated_at = ? WHERE id = ?", [displayName, nowIso(), existing.id]);
    return toPublic(getSenderRow(userId, existing.id));
  }
  const id = createMockSender(userId, email, displayName);
  exec("UPDATE sender_accounts SET is_default = 0 WHERE id = ?", [id]);
  audit(userId, "sender.connected", "sender_account", id, { provider: "mock" });
  return toPublic(getSenderRow(userId, id));
}

/**
 * Resend is configured with a server-side API key (env). "Connecting" verifies
 * the key against Resend's API before marking the account connected.
 */
export async function connectResend(userId: string, email: string, displayName: string) {
  const provider = getProvider("resend");
  if (!provider.isConfigured()) throw badRequest("Resend is not configured. Set RESEND_API_KEY in .env first.");
  const { config } = await import("../../config");
  const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${config.RESEND_API_KEY}` } }).catch(() => null);
  if (!res || !res.ok) throw badRequest(`Could not verify the Resend API key (${res?.status ?? "network error"}).`);
  const id = newId();
  const ts = nowIso();
  exec(
    `INSERT INTO sender_accounts (id, user_id, provider, email, display_name, status, capabilities, daily_limit, verified_at, created_at, updated_at)
     VALUES (?, ?, 'resend', ?, ?, 'connected', '["send"]', 100, ?, ?, ?)
     ON CONFLICT(user_id, provider, email) DO UPDATE SET status='connected', verified_at=excluded.verified_at, updated_at=excluded.updated_at`,
    [id, userId, email, displayName, ts, ts, ts],
  );
  audit(userId, "sender.connected", "sender_account", id, { provider: "resend" });
}

// --------------------------------------------------------- app password ---

/** Known mail servers, so most people only type their address and app password. */
export const SMTP_PRESETS: Record<string, { host: string; port: number; dailyLimit: number }> = {
  "gmail.com": { host: "smtp.gmail.com", port: 465, dailyLimit: 400 },
  "googlemail.com": { host: "smtp.gmail.com", port: 465, dailyLimit: 400 },
  "yahoo.com": { host: "smtp.mail.yahoo.com", port: 465, dailyLimit: 200 },
  "zoho.com": { host: "smtp.zoho.com", port: 465, dailyLimit: 200 },
  "icloud.com": { host: "smtp.mail.me.com", port: 587, dailyLimit: 200 },
  "me.com": { host: "smtp.mail.me.com", port: 587, dailyLimit: 200 },
};

export const SmtpConnectSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter your full email address.").max(254),
  appPassword: z.string().min(1, "Paste the app password.").max(200),
  displayName: z.string().trim().max(100).default(""),
  /** Only for "Other email": a Google Workspace address on your own domain uses smtp.gmail.com too. */
  host: z.string().trim().max(253).regex(/^[a-z0-9.-]+$/i, "Server name looks wrong.").optional(),
  port: z.coerce.number().int().refine((p) => p === 465 || p === 587, "Port must be 465 or 587.").optional(),
});

/**
 * Connect a mailbox with an app password. The password is checked by actually
 * logging in to the mail server BEFORE anything is saved, so "Connected" always
 * means "we could sign in". It is then stored encrypted and never shown again.
 */
export async function connectSmtp(userId: string, input: z.infer<typeof SmtpConnectSchema>) {
  const domain = input.email.split("@")[1];
  const preset = SMTP_PRESETS[domain];
  const host = input.host || preset?.host;
  const port = input.port ?? preset?.port ?? 465;
  if (!host) throw badRequest("Enter your mail server (for Google Workspace addresses on your own domain use smtp.gmail.com).");
  const pass = normaliseAppPassword(input.appPassword);
  const isGoogle = host === "smtp.gmail.com";
  if (isGoogle && !/^[a-z]{16}$/i.test(pass)) {
    throw badRequest(`A Gmail app password is 16 letters (Google shows it as four groups of four). What you pasted is ${pass.length} characters${/[^a-z]/i.test(pass) ? " and contains characters other than letters" : ""}. It is not your normal Gmail password.`);
  }
  const draft: SenderAccountRecord = {
    id: "", userId, provider: "smtp", email: input.email, displayName: input.displayName, status: "connected", capabilities: ["send"],
    accessTokenEnc: encryptSecret(pass), refreshTokenEnc: null, tokenExpiresAt: null, dailyLimit: 100, smtpHost: host, smtpPort: port,
  };
  try {
    await smtpVerify({ ...smtpOptionsFor(draft), timeoutMs: 20_000 });
  } catch (err) {
    // Log the server's reply (never the password) so failed sign-ins can be diagnosed from the console.
    logger.warn("App password check failed", { email: input.email, host, port, stage: (err as SmtpError).stage, reply: (err as Error).message });
    throw badRequest(friendlySmtpError(err, isGoogle));
  }
  const ts = nowIso();
  const existing = one<{ id: string }>("SELECT id FROM sender_accounts WHERE user_id = ? AND provider = 'smtp' AND email = ?", [userId, input.email]);
  const id = existing?.id ?? newId();
  const hasDefaultReal = one("SELECT 1 FROM sender_accounts WHERE user_id = ? AND is_default = 1 AND provider != 'mock' AND status = 'connected'", [userId]);
  tx(() => {
    exec(
      `INSERT INTO sender_accounts (id, user_id, provider, email, display_name, status, capabilities, access_token_enc, daily_limit, smtp_host, smtp_port, verified_at, created_at, updated_at)
       VALUES (?, ?, 'smtp', ?, ?, 'connected', '["send"]', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, provider, email) DO UPDATE SET status = 'connected', access_token_enc = excluded.access_token_enc,
         display_name = excluded.display_name, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port,
         last_error = NULL, verified_at = excluded.verified_at, updated_at = excluded.updated_at`,
      [id, userId, input.email, input.displayName, draft.accessTokenEnc, preset?.dailyLimit ?? 200, host, port, ts, ts, ts],
    );
    // A user's first real mailbox becomes the default, so new campaigns send for real.
    if (!hasDefaultReal) exec("UPDATE sender_accounts SET is_default = (id = ?) WHERE user_id = ?", [id, userId]);
  });
  audit(userId, "sender.connected", "sender_account", id, { provider: "smtp", host });
  return toPublic(getSenderRow(userId, id));
}

/** Plain-language reasons, because SMTP replies like "535-5.7.8" mean nothing to most people. */
function friendlySmtpError(err: unknown, isGoogle: boolean): string {
  if (err instanceof SmtpError) {
    if (err.stage === "auth") {
      // Keep Google's own reply (e.g. "535 5.7.8 Username and Password not accepted") so the reason is visible.
      const reply = err.message.replace(/\s+/g, " ").trim();
      if (!isGoogle) return `The mail server did not accept the email address and app password. Server reply: ${reply}`;
      if (/5\.7\.9|application-specific password required/i.test(reply)) {
        return `Gmail needs an app password here, not your normal Gmail password. Create one at myaccount.google.com/apppasswords. (Gmail said: ${reply})`;
      }
      if (/5\.7\.14|web browser|WebLoginRequired/i.test(reply)) {
        return `Google blocked this sign-in for security. Sign in to Gmail in your browser, confirm any "Was this you?" prompt, then try again. (Gmail said: ${reply})`;
      }
      return (
        "Gmail did not accept this app password. Check that: the email address is exactly the Google account you created the app password in; " +
        "2-Step Verification is still on; you copied the newest app password (making a new one or changing your Google password cancels older ones). " +
        `(Gmail said: ${reply})`
      );
    }
    if (err.stage === "connect" || err.code === null) {
      return (
        `Could not reach the mail server (${err.message}). The server running Mailwright cannot open a connection to it. ` +
        "Some hosts block outgoing mail ports — for example Render's free plan blocks ports 465 and 587. " +
        "Use a paid instance, or connect Gmail with \"Continue with Google\" instead, which sends over the normal web port."
      );
    }
    return `The mail server refused the connection: ${err.message}`;
  }
  return "Could not check the app password. Please try again.";
}

// --------------------------------------------------------- apps script ---

export const AppsScriptConnectSchema = z.object({
  url: z.string().trim().regex(APPS_SCRIPT_URL_PATTERN, "Paste the Web app link from Apps Script — it starts with https://script.google.com/macros/s/ and ends with /exec."),
  key: z.string().trim().min(24, "The secret key is too short.").max(200),
  displayName: z.string().trim().max(100).default(""),
});

/**
 * Connect Gmail through the user's own Apps Script web app. The script is called
 * BEFORE anything is saved: it must accept the key and tell us which Gmail
 * account it runs as — that address becomes the sender address.
 */
export async function connectAppsScript(userId: string, input: z.infer<typeof AppsScriptConnectSchema>) {
  const cred = { url: input.url, key: input.key };
  let reply;
  try {
    reply = await callAppsScript(cred, { action: "verify" }, 30_000);
  } catch (err) {
    logger.warn("Apps Script check failed", { message: (err as Error).message });
    throw badRequest(err instanceof NetworkFailure ? `Could not reach the Apps Script (${err.message}).` : (err as Error).message);
  }
  if (!reply.ok) {
    throw badRequest(reply.kind === "auth" ? "The script rejected the secret key. Copy the script again (it contains the key shown here), save it, and deploy a new version." : `The script answered with an error: ${reply.error}`);
  }
  const email = String(reply.email ?? "").trim().toLowerCase();
  if (!z.string().email().safeParse(email).success) throw badRequest("The script did not report its Gmail address. Make sure you pasted the whole script.");

  const ts = nowIso();
  const existing = one<{ id: string }>("SELECT id FROM sender_accounts WHERE user_id = ? AND provider = 'apps_script' AND email = ?", [userId, email]);
  const id = existing?.id ?? newId();
  const hasDefaultReal = one("SELECT 1 FROM sender_accounts WHERE user_id = ? AND is_default = 1 AND provider != 'mock' AND status = 'connected'", [userId]);
  const credentialEnc = encryptSecret(JSON.stringify(cred));
  tx(() => {
    exec(
      `INSERT INTO sender_accounts (id, user_id, provider, email, display_name, status, capabilities, access_token_enc, daily_limit, verified_at, created_at, updated_at)
       VALUES (?, ?, 'apps_script', ?, ?, 'connected', '["send","read_replies"]', ?, 90, ?, ?, ?)
       ON CONFLICT(user_id, provider, email) DO UPDATE SET status = 'connected', access_token_enc = excluded.access_token_enc,
         display_name = excluded.display_name, last_error = NULL, verified_at = excluded.verified_at, updated_at = excluded.updated_at`,
      [id, userId, email, input.displayName, credentialEnc, ts, ts, ts],
    );
    // A user's first real mailbox becomes the default, so new campaigns send for real.
    if (!hasDefaultReal) exec("UPDATE sender_accounts SET is_default = (id = ?) WHERE user_id = ?", [id, userId]);
  });
  audit(userId, "sender.connected", "sender_account", id, { provider: "apps_script" });
  return toPublic(getSenderRow(userId, id));
}

export function saveOAuthSender(provider: "gmail" | "microsoft", result: OAuthResult): void {
  const ts = nowIso();
  const capabilities = ["send"];
  if (result.scopes.some((s) => /gmail\.readonly|Mail\.Read$/i.test(s))) capabilities.push("read_replies");
  exec(
    `INSERT INTO sender_accounts (id, user_id, provider, email, display_name, status, capabilities, access_token_enc, refresh_token_enc, token_expires_at, daily_limit, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'connected', ?, ?, ?, ?, 100, ?, ?, ?)
     ON CONFLICT(user_id, provider, email) DO UPDATE SET
       status = 'connected', capabilities = excluded.capabilities, access_token_enc = excluded.access_token_enc,
       refresh_token_enc = COALESCE(excluded.refresh_token_enc, sender_accounts.refresh_token_enc),
       token_expires_at = excluded.token_expires_at, verified_at = excluded.verified_at, last_error = NULL, updated_at = excluded.updated_at`,
    [
      newId(),
      result.userId,
      provider,
      result.email,
      result.name,
      JSON.stringify(capabilities),
      encryptSecret(result.accessToken),
      result.refreshToken ? encryptSecret(result.refreshToken) : null,
      result.expiresAt,
      ts,
      ts,
      ts,
    ],
  );
  audit(result.userId, "sender.connected", "sender_account", null, { provider, email: result.email });
}

export function updateSender(userId: string, id: string, patch: { dailyLimit?: number; displayName?: string; isDefault?: boolean }) {
  getSenderRow(userId, id);
  tx(() => {
    if (patch.isDefault) exec("UPDATE sender_accounts SET is_default = (id = ?) WHERE user_id = ?", [id, userId]);
    if (patch.dailyLimit !== undefined) exec("UPDATE sender_accounts SET daily_limit = ? WHERE id = ?", [patch.dailyLimit, id]);
    if (patch.displayName !== undefined) exec("UPDATE sender_accounts SET display_name = ? WHERE id = ?", [patch.displayName, id]);
    exec("UPDATE sender_accounts SET updated_at = ? WHERE id = ?", [nowIso(), id]);
  });
  return toPublic(getSenderRow(userId, id));
}

/**
 * Disconnect: erase stored tokens and mark the account disconnected. Queued jobs
 * for this sender will be blocked by the worker (it re-checks status before sending).
 */
export function disconnectSender(userId: string, id: string): void {
  getSenderRow(userId, id);
  exec(
    "UPDATE sender_accounts SET status = 'disconnected', access_token_enc = NULL, refresh_token_enc = NULL, is_default = 0, updated_at = ? WHERE id = ? AND user_id = ?",
    [nowIso(), id, userId],
  );
  audit(userId, "sender.disconnected", "sender_account", id);
}

export function markSenderError(id: string, message: string): void {
  exec("UPDATE sender_accounts SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?", [message.slice(0, 500), nowIso(), id]);
}

/** Number of real or simulated sends from this sender in the last 24 hours. */
export function sentInLast24h(senderId: string, at: Date): number {
  const since = new Date(at.getTime() - 24 * 3600 * 1000).toISOString();
  return one<{ n: number }>("SELECT COUNT(*) AS n FROM email_jobs WHERE sender_account_id = ? AND status = 'sent' AND sent_at >= ?", [senderId, since])?.n ?? 0;
}
