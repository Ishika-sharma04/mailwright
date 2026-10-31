/**
 * webhooks.service.ts — Incoming provider delivery events (delivered, bounced,
 * complained).
 *
 * SECURITY: every request must carry `X-Webhook-Signature: sha256=<hex>`, the
 * HMAC-SHA256 of the raw body using WEBHOOK_SECRET. Unsigned or wrongly signed
 * requests are rejected, so nobody can forge "delivered" statistics or
 * suppress your contacts. If WEBHOOK_SECRET is not set, the endpoint is disabled.
 *
 * FORMAT (provider-neutral; map your provider's payload to this in a small relay):
 *   { "events": [ { "id": "evt_1", "type": "delivered"|"bounced"|"complained",
 *                   "messageId": "<provider message id>", "occurredAt": "ISO", "detail": "…" } ] }
 * Events are de-duplicated by (provider, id).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config } from "../../config";
import { exec, one } from "../../db/database";
import { AppError, badRequest } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { suppress } from "../suppression/suppression.service";

const EventsSchema = z.object({
  events: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        type: z.enum(["delivered", "bounced", "complained"]),
        messageId: z.string().min(1).max(300),
        occurredAt: z.string().datetime({ offset: true }).optional(),
        detail: z.string().max(500).default(""),
      }),
    )
    .max(500),
});

export function verifyWebhookSignature(rawBody: string, header: string | undefined): boolean {
  if (!config.WEBHOOK_SECRET || !header) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", config.WEBHOOK_SECRET).update(rawBody).digest("hex")}`);
  const actual = Buffer.from(header);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function processDeliveryWebhook(provider: string, rawBody: string, signature: string | undefined) {
  if (!config.WEBHOOK_SECRET) throw new AppError(503, "WEBHOOKS_DISABLED", "Webhooks are disabled: set WEBHOOK_SECRET to enable them.");
  if (!["gmail", "microsoft", "resend"].includes(provider)) throw badRequest("Unknown provider.");
  if (!verifyWebhookSignature(rawBody, signature)) throw new AppError(401, "BAD_SIGNATURE", "Invalid webhook signature.");
  let parsed: z.infer<typeof EventsSchema>;
  try {
    parsed = EventsSchema.parse(JSON.parse(rawBody));
  } catch {
    throw badRequest("Invalid webhook payload.");
  }
  let accepted = 0;
  let unmatched = 0;
  for (const e of parsed.events) {
    const job = one<{ id: string; user_id: string; campaign_id: string; contact_id: string; email: string }>(
      `SELECT j.id, j.user_id, j.campaign_id, c.id AS contact_id, c.email FROM email_jobs j
         JOIN campaign_recipients r ON r.id = j.recipient_id JOIN contacts c ON c.id = r.contact_id
        WHERE j.provider = ? AND j.provider_message_id = ?`,
      [provider, e.messageId],
    );
    if (!job) {
      unmatched++;
      continue;
    }
    const inserted = exec(
      `INSERT OR IGNORE INTO delivery_events (id, user_id, job_id, campaign_id, contact_id, type, provider, is_simulated, detail, external_id, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      [newId(), job.user_id, job.id, job.campaign_id, job.contact_id, e.type, provider, e.detail, e.id, e.occurredAt ?? nowIso(), nowIso()],
    );
    if (inserted) {
      accepted++;
      if (e.type === "bounced") suppress(job.user_id, job.email, "bounced", e.detail || "Provider reported a bounce.");
      if (e.type === "complained") suppress(job.user_id, job.email, "complaint", "Recipient marked the email as spam.");
    }
  }
  return { accepted, unmatched };
}
