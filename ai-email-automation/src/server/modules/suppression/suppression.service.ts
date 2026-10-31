/**
 * suppression.service.ts — Suppression list and unsubscribe handling.
 *
 * An address lands on the suppression list when the recipient unsubscribes,
 * hard-bounces, files a complaint, or the user adds it manually. Suppressed
 * addresses are:
 *   - excluded when a campaign's recipients are chosen,
 *   - flagged as an ERROR by the quality checker (cannot be approved),
 *   - re-checked by the worker immediately before every send, and
 *   - have their pending jobs cancelled at the moment they are suppressed.
 *
 * Unsubscribe links carry a signed token (contactId + HMAC), so they work
 * without the recipient logging in and cannot be forged for other contacts.
 */
import { config } from "../../config";
import { exec, many, one, tx } from "../../db/database";
import { badRequest, notFound } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { sign, verifySignature } from "../../crypto/encryption";
import { emailFormatError, normalizeEmail } from "../../../shared/email-validation";
import { audit } from "../audit/audit.service";

export type SuppressionReason = "unsubscribed" | "bounced" | "complaint" | "manual";

export function isSuppressed(userId: string, email: string): boolean {
  return Boolean(one("SELECT 1 FROM suppressions WHERE user_id = ? AND email_normalized = ?", [userId, normalizeEmail(email)]));
}

/**
 * Add an address to the suppression list and stop everything pending for it.
 * Idempotent: suppressing twice keeps the first reason.
 */
export function suppress(userId: string, email: string, reason: SuppressionReason, note = ""): void {
  const normalized = normalizeEmail(email);
  tx(() => {
    exec(
      "INSERT OR IGNORE INTO suppressions (id, user_id, email_normalized, reason, note, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [newId(), userId, normalized, reason, note.slice(0, 300), nowIso()],
    );
    if (reason === "unsubscribed" || reason === "complaint") {
      exec("UPDATE contacts SET status = 'unsubscribed', updated_at = ? WHERE user_id = ? AND email_normalized = ?", [nowIso(), userId, normalized]);
    } else if (reason === "bounced") {
      exec("UPDATE contacts SET status = 'bounced', updated_at = ? WHERE user_id = ? AND email_normalized = ?", [nowIso(), userId, normalized]);
    }
    // Cancel every queued (not yet sending) job for this address and stop its follow-ups.
    exec(
      `UPDATE email_jobs SET status = 'cancelled', last_error = ?, updated_at = ?
        WHERE user_id = ? AND status = 'queued'
          AND recipient_id IN (SELECT r.id FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
                                WHERE c.user_id = ? AND c.email_normalized = ?)`,
      [`Recipient suppressed (${reason}).`, nowIso(), userId, userId, normalized],
    );
    exec(
      `UPDATE campaign_recipients SET status = 'stopped', stop_reason = ?
        WHERE status = 'active' AND contact_id IN (SELECT id FROM contacts WHERE user_id = ? AND email_normalized = ?)`,
      [reason, userId, normalized],
    );
  });
  audit(userId, "suppression.added", "suppression", null, { reason });
}

export function listSuppressions(userId: string) {
  return many<{ id: string; email_normalized: string; reason: string; note: string; created_at: string }>(
    "SELECT * FROM suppressions WHERE user_id = ? ORDER BY created_at DESC",
    [userId],
  ).map((s) => ({ id: s.id, email: s.email_normalized, reason: s.reason, note: s.note, createdAt: s.created_at }));
}

export function addManualSuppression(userId: string, email: string, note: string) {
  const err = emailFormatError(email);
  if (err) throw badRequest(err);
  suppress(userId, email, "manual", note);
}

/** Removing is allowed only for manual entries — an unsubscribe must be respected. */
export function removeSuppression(userId: string, id: string): void {
  const row = one<{ reason: string; email_normalized: string }>("SELECT reason, email_normalized FROM suppressions WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw notFound("Suppression entry");
  if (row.reason !== "manual") {
    throw badRequest("Only manually added entries can be removed. Unsubscribes, bounces and complaints must be respected.");
  }
  exec("DELETE FROM suppressions WHERE id = ? AND user_id = ?", [id, userId]);
  audit(userId, "suppression.removed", "suppression", id);
}

// -------------------------------------------------------------- Unsubscribe --
export function unsubscribeToken(contactId: string): string {
  return `${contactId}.${sign(`unsub:${contactId}`)}`;
}

export function unsubscribeUrl(contactId: string): string {
  return new URL(`/u/${unsubscribeToken(contactId)}`, config.APP_URL).toString();
}

export function resolveUnsubscribeToken(token: string): { contactId: string; userId: string; email: string } | null {
  const [contactId, sig] = token.split(".");
  if (!contactId || !sig || !verifySignature(`unsub:${contactId}`, sig)) return null;
  const c = one<{ user_id: string; email: string }>("SELECT user_id, email FROM contacts WHERE id = ?", [contactId]);
  return c ? { contactId, userId: c.user_id, email: c.email } : null;
}

export function unsubscribeByToken(token: string): boolean {
  const info = resolveUnsubscribeToken(token);
  if (!info) return false;
  suppress(info.userId, info.email, "unsubscribed", "Recipient used the unsubscribe link.");
  return true;
}
