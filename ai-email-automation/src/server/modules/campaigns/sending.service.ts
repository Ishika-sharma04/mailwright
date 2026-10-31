/**
 * sending.service.ts — Turning an APPROVED campaign into queued jobs, plus
 * pause / resume / cancel.
 *
 * QUEUEING RULES:
 *  - The campaign must be in "approved" status.
 *  - Only CURRENT, APPROVED, initial (step 0) drafts of ACTIVE recipients that
 *    are NOT suppressed become jobs. Follow-up jobs are created later by the
 *    worker, one at a time, only if their draft is approved.
 *  - Each job's idempotency key is "draft:<draftId>" and the column is UNIQUE,
 *    so the same draft can never be queued twice.
 *  - The sender account must belong to the user and be connected.
 *  - Jobs are rows in the database (durable) — closing the browser or
 *    restarting the server does not lose them.
 */
import { z } from "zod";
import { exec, many, one, tx } from "../../db/database";
import { badRequest, conflict } from "../../lib/errors";
import { newId, now, nowIso } from "../../lib/ids";
import { audit } from "../audit/audit.service";
import { getSenderRow } from "../senders/senders.service";
import { getProvider } from "../../email/providers";
import { isValidTimeZone } from "../settings/settings.service";
import { getCampaign, getCampaignRow, transition } from "./campaigns.service";
import { nextAllowedTime, type SendWindow } from "../queue/send-window";

// "24:00" is allowed as an end time meaning "until midnight".
const HHMM = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "Use HH:MM (24-hour) format.");

export const SendSchema = z
  .object({
    mode: z.enum(["now", "schedule"]),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    timezone: z.string().max(64).refine(isValidTimeZone, "Unknown time zone."),
    sendDays: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one sending day.").max(7),
    windowStart: HHMM,
    windowEnd: HHMM,
    delaySeconds: z.number().int().min(0).max(3600),
    maxPerDay: z.number().int().min(1).max(2000),
    senderAccountId: z.string().max(64),
    /** The user must explicitly confirm — the UI shows the number of emails first. */
    confirm: z.literal(true, { errorMap: () => ({ message: "Please confirm that you want to queue these emails." }) }),
  })
  .refine((v) => v.windowEnd > v.windowStart, { message: "The window end must be after the start.", path: ["windowEnd"] })
  .refine((v) => v.mode === "now" || Boolean(v.scheduledAt), { message: "Choose a date and time.", path: ["scheduledAt"] });

export function queueCampaign(userId: string, campaignId: string, input: z.infer<typeof SendSchema>, ip?: string) {
  const campaign = getCampaignRow(userId, campaignId);
  if (campaign.status !== "approved") throw conflict("Only an approved campaign can be sent or scheduled. Review and approve it first.");

  const sender = getSenderRow(userId, input.senderAccountId);
  if (sender.status !== "connected") throw badRequest("The selected sender account is not connected.");
  const provider = getProvider(sender.provider);
  if (!provider.isConfigured()) throw badRequest(`${provider.label} is not configured on this server.`);

  const startAt = input.mode === "now" ? now() : new Date(input.scheduledAt!);
  if (input.mode === "schedule" && startAt.getTime() < now().getTime() - 60_000) throw badRequest("The scheduled time is in the past.");
  const window: SendWindow = { timezone: input.timezone, sendDays: input.sendDays, windowStart: input.windowStart, windowEnd: input.windowEnd };
  let firstSlot: Date;
  try {
    firstSlot = nextAllowedTime(startAt, window);
  } catch (err) {
    throw badRequest((err as Error).message);
  }

  // Only approved, current, initial drafts for active, non-suppressed recipients.
  const eligible = many<{ draft_id: string; recipient_id: string }>(
    `SELECT d.id AS draft_id, r.id AS recipient_id
       FROM email_drafts d
       JOIN campaign_recipients r ON r.id = d.recipient_id
       JOIN contacts c ON c.id = r.contact_id
      WHERE d.campaign_id = ? AND d.is_current = 1 AND d.step_number = 0
        AND d.approval_status = 'approved' AND d.has_blocking_issues = 0
        AND r.status = 'active' AND c.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.user_id = ? AND s.email_normalized = c.email_normalized)
      ORDER BY c.email`,
    [campaignId, userId],
  );
  if (eligible.length === 0) throw badRequest("There are no approved emails to queue.");

  const ts = nowIso();
  tx(() => {
    exec(
      `UPDATE campaigns SET sender_account_id = ?, scheduled_at = ?, timezone = ?, send_days = ?, window_start = ?, window_end = ?,
              delay_seconds = ?, max_per_day = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      [sender.id, firstSlot.toISOString(), input.timezone, JSON.stringify(input.sendDays), input.windowStart, input.windowEnd,
        input.delaySeconds, input.maxPerDay, ts, campaignId, userId],
    );
    eligible.forEach((e, i) => {
      // Spread jobs by the configured delay. The worker still enforces the
      // window, per-day limits and provider limits when each job comes due.
      const runAt = new Date(firstSlot.getTime() + i * input.delaySeconds * 1000).toISOString();
      exec(
        `INSERT INTO email_jobs (id, user_id, campaign_id, recipient_id, draft_id, sender_account_id, step_number, status, run_at, idempotency_key, provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'queued', ?, ?, ?, ?, ?)`,
        [newId(), userId, campaignId, e.recipient_id, e.draft_id, sender.id, runAt, `draft:${e.draft_id}`, sender.provider, ts, ts],
      );
    });
    transition(userId, campaignId, input.mode === "now" ? "queued" : "scheduled");
  });
  audit(userId, "campaign.queued", "campaign", campaignId, { jobs: eligible.length, mode: input.mode, provider: sender.provider, simulated: provider.simulated }, ip);
  return { campaign: getCampaign(userId, campaignId), queued: eligible.length, simulated: provider.simulated, firstSendAt: firstSlot.toISOString() };
}

export function pauseCampaign(userId: string, campaignId: string) {
  const row = getCampaignRow(userId, campaignId);
  transition(userId, campaignId, "paused", { status_before_pause: row.status });
  return getCampaign(userId, campaignId);
}

export function resumeCampaign(userId: string, campaignId: string) {
  const row = getCampaignRow(userId, campaignId);
  if (row.status !== "paused") throw conflict("Only a paused campaign can be resumed.");
  const target = row.status_before_pause === "scheduled" ? "scheduled" : "queued";
  const sender = row.sender_account_id ? getSenderRow(userId, row.sender_account_id) : null;
  if (!sender || sender.status !== "connected") throw badRequest("The campaign's sender account is not connected. Reconnect it before resuming.");
  transition(userId, campaignId, target, { status_before_pause: null, last_error: null });
  return getCampaign(userId, campaignId);
}

/**
 * Cancel the campaign: every job that has not started yet is cancelled.
 * A job already "processing" cannot be recalled (it may be on its way to the
 * provider); the worker will finish it and then see the cancelled campaign.
 */
export function cancelCampaign(userId: string, campaignId: string) {
  let cancelledJobs = 0;
  tx(() => {
    transition(userId, campaignId, "cancelled");
    cancelledJobs = exec("UPDATE email_jobs SET status = 'cancelled', last_error = 'Campaign cancelled.', updated_at = ? WHERE campaign_id = ? AND user_id = ? AND status IN ('queued','blocked')", [nowIso(), campaignId, userId]);
  });
  audit(userId, "campaign.cancelled", "campaign", campaignId, { cancelledJobs });
  return { campaign: getCampaign(userId, campaignId), cancelledJobs };
}

/** Cancel selected queued messages without cancelling the whole campaign. */
export function cancelJobs(userId: string, campaignId: string, jobIds: string[]) {
  getCampaignRow(userId, campaignId);
  if (jobIds.length === 0) return { cancelled: 0 };
  const cancelled = exec(
    `UPDATE email_jobs SET status = 'cancelled', last_error = 'Cancelled by you.', updated_at = ?
      WHERE campaign_id = ? AND user_id = ? AND status IN ('queued','blocked') AND id IN (${jobIds.map(() => "?").join(",")})`,
    [nowIso(), campaignId, userId, ...jobIds],
  );
  audit(userId, "jobs.cancelled", "campaign", campaignId, { cancelled });
  return { cancelled };
}

/** Requeue jobs whose outcome was unknown or that failed — only on explicit user request. */
export function retryJobs(userId: string, campaignId: string, jobIds: string[]) {
  const c = getCampaignRow(userId, campaignId);
  if (!["queued", "sending", "paused", "completed"].includes(c.status)) throw conflict("Messages can only be retried for an active, paused or completed campaign.");
  const n = exec(
    `UPDATE email_jobs SET status = 'queued', attempts = 0, last_error = NULL, error_kind = NULL, run_at = ?, updated_at = ?
      WHERE campaign_id = ? AND user_id = ? AND status IN ('failed','blocked') AND id IN (${jobIds.map(() => "?").join(",")})`,
    [nowIso(), nowIso(), campaignId, userId, ...jobIds],
  );
  if (n && c.status === "completed") exec("UPDATE campaigns SET status = 'queued', completed_at = NULL, updated_at = ? WHERE id = ?", [nowIso(), campaignId]);
  audit(userId, "jobs.retried", "campaign", campaignId, { count: n });
  return { retried: n };
}

export function listJobs(userId: string, campaignId: string) {
  getCampaignRow(userId, campaignId);
  return many<Record<string, unknown>>(
    `SELECT j.id, j.status, j.step_number AS stepNumber, j.run_at AS runAt, j.attempts, j.max_attempts AS maxAttempts, j.last_error AS lastError,
            j.error_kind AS errorKind, j.provider, j.provider_message_id AS providerMessageId, j.is_simulated AS isSimulated, j.sent_at AS sentAt,
            c.email, c.first_name AS firstName, c.last_name AS lastName, d.subject
       FROM email_jobs j JOIN campaign_recipients r ON r.id = j.recipient_id JOIN contacts c ON c.id = r.contact_id
       JOIN email_drafts d ON d.id = j.draft_id
      WHERE j.campaign_id = ? AND j.user_id = ? ORDER BY j.step_number, j.run_at`,
    [campaignId, userId],
  ).map((j) => ({ ...j, isSimulated: Boolean(j.isSimulated) }));
}

/** The local mock outbox for this campaign (what WOULD have been sent). */
export function mockOutbox(userId: string, campaignId: string) {
  getCampaignRow(userId, campaignId);
  return many<Record<string, unknown>>(
    `SELECT o.id, o.to_email AS toEmail, o.from_email AS fromEmail, o.subject, o.text_body AS textBody, o.html_body AS htmlBody, o.created_at AS createdAt
       FROM mock_outbox o JOIN email_jobs j ON j.provider_message_id = o.id
      WHERE j.campaign_id = ? AND o.user_id = ? ORDER BY o.created_at DESC`,
    [campaignId, userId],
  );
}

export function campaignNeedsNoMoreWork(campaignId: string): boolean {
  const open = one<{ n: number }>("SELECT COUNT(*) AS n FROM email_jobs WHERE campaign_id = ? AND status IN ('queued','processing')", [campaignId])?.n ?? 0;
  return open === 0;
}
