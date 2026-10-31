/**
 * mock-provider.ts — The development / test email provider.
 *
 * It NEVER contacts any external server. "Sending" inserts a row into the
 * mock_outbox table, which you can inspect in the app (Campaign → Outbox).
 * Every send is marked `simulated: true` and shown as "Simulated" in the UI and
 * analytics, so a mock send can never be mistaken for real delivery.
 *
 * Built-in failure simulation (so retries and bounces can be demonstrated):
 *   anything@bounce.test     → permanent failure (hard bounce)
 *   anything@fail-temp.test  → temporary failure on every attempt
 *   anything@flaky.test      → temporary failure on the first attempt only
 * Simulated replies come from the mock_inbox table ("Simulate reply" button).
 */
import { exec, one } from "../db/database";
import { newId, nowIso } from "../lib/ids";
import { ProviderError, type EmailProvider, type OutgoingEmail, type SenderAccountRecord } from "./provider";

const flakyAttempts = new Map<string, number>();

export const mockProvider: EmailProvider = {
  id: "mock",
  label: "Simulated sender (development)",
  simulated: true,
  idempotentSends: true,
  supportsReplyDetection: true,
  isConfigured: () => true,
  setupHint: "Always available. Messages are stored locally and never leave your computer.",

  async send(account: SenderAccountRecord, email: OutgoingEmail) {
    const domain = email.to.split("@")[1]?.toLowerCase() ?? "";
    if (domain === "bounce.test") throw new ProviderError("permanent", "Simulated hard bounce: mailbox does not exist.", undefined, true);
    if (domain === "fail-temp.test") throw new ProviderError("temporary", "Simulated temporary failure (provider unavailable).");
    if (domain === "flaky.test") {
      const n = (flakyAttempts.get(email.idempotencyKey) ?? 0) + 1;
      flakyAttempts.set(email.idempotencyKey, n);
      if (n === 1) throw new ProviderError("temporary", "Simulated temporary failure on first attempt.");
    }

    // IDEMPOTENCY: the idempotency_key column is UNIQUE. If this job was already
    // "sent" (e.g. the worker crashed after sending but before recording it),
    // we return the original message instead of creating a second one.
    const existing = one<{ id: string }>("SELECT id FROM mock_outbox WHERE idempotency_key = ?", [email.idempotencyKey]);
    if (existing) return { providerMessageId: existing.id, threadId: existing.id, simulated: true };

    const id = `mock-${newId()}`;
    exec(
      `INSERT INTO mock_outbox (id, user_id, idempotency_key, from_email, to_email, subject, text_body, html_body, headers_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, account.userId, email.idempotencyKey, account.email, email.to, email.subject, email.text, email.html, JSON.stringify(email.headers), nowIso()],
    );
    return { providerMessageId: id, threadId: id, simulated: true };
  },

  async checkReply(account, query) {
    const row = one<{ id: string; received_at: string }>(
      `SELECT id, received_at FROM mock_inbox WHERE user_id = ? AND from_email = ? COLLATE NOCASE AND received_at >= ?
       ORDER BY received_at LIMIT 1`,
      [account.userId, query.from, query.since],
    );
    return row ? { checked: true, replied: true, messageId: row.id, receivedAt: row.received_at } : { checked: true, replied: false };
  },
};

export function resetMockProviderForTests(): void {
  flakyAttempts.clear();
}
