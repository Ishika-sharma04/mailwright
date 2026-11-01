/**
 * worker.ts — The durable background sender.
 *
 * WHY A DATABASE QUEUE: Jobs are rows in `email_jobs`, so they survive browser
 * closes and server restarts. The worker polls for due rows. It can run inside
 * the web server (EMBEDDED_WORKER=true, default for local dev) or as its own
 * process (`npm run worker`) — or both: claiming is atomic, so two workers can
 * never take the same job.
 *
 * ONE TICK:
 *   1. recoverStaleLocks()   — jobs stuck in "processing" (crash) are handled
 *                              WITHOUT risking a duplicate send.
 *   2. promoteScheduled()    — scheduled campaigns whose time has come → queued.
 *   3. claimNextJob()        — atomically pick one due job, after applying the
 *                              sending window, per-campaign daily cap, delay
 *                              between messages and the sender's daily limit.
 *   4. processJob()          — re-check everything (approval, suppression,
 *                              campaign state, follow-up stop rules), send via
 *                              the provider, record the outcome.
 *   5. completeFinishedCampaigns().
 *
 * DUPLICATE-SEND PREVENTION (defence in depth):
 *   - email_jobs.idempotency_key is UNIQUE ("draft:<id>") → a draft is queued once.
 *   - claim uses `UPDATE … WHERE status='queued'` inside BEGIN IMMEDIATE → one owner.
 *   - the provider receives the idempotency key (mock + Resend honour it).
 *   - a crash after sending but before recording leaves the job "processing";
 *     for non-idempotent providers we mark it "unknown" instead of retrying.
 *   - the result is written with `WHERE status='processing' AND locked_by=me`.
 */
import { recordWorkerHeartbeat } from "../admin/admin.service";
import { hostname } from "node:os";
import { config } from "../../config";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { newId, now, nowIso } from "../../lib/ids";
import { logger } from "../../lib/logger";
import { getProvider } from "../../email/providers";
import { ProviderError, type OutgoingEmail } from "../../email/provider";
import { textToSafeHtml } from "../../../shared/email-html";
import { getSenderRecord, markSenderError, sentInLast24h } from "../senders/senders.service";
import { isSuppressed, suppress, unsubscribeUrl } from "../suppression/suppression.service";
import { checkStopConditions, scanForReplies, scheduleNextFollowUp } from "../automation/followups.service";
import { systemTransition } from "../campaigns/campaigns.service";
import { backoffDelay } from "./backoff";
import { nextAllowedTime, type SendWindow } from "./send-window";

export interface JobRow {
  id: string;
  user_id: string;
  campaign_id: string;
  recipient_id: string;
  draft_id: string;
  sender_account_id: string | null;
  step_number: number;
  status: string;
  run_at: string;
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  locked_by: string | null;
}

interface CampaignForWorker {
  id: string;
  status: string;
  timezone: string;
  send_days: string;
  window_start: string;
  window_end: string;
  delay_seconds: number;
  max_per_day: number;
  scheduled_at: string | null;
}

export const workerId = `${hostname()}:${process.pid}:${newId().slice(0, 8)}`;

// ---------------------------------------------------------- 1. stale locks ---
export function recoverStaleLocks(): number {
  const cutoff = new Date(now().getTime() - config.WORKER_STALE_LOCK_MS).toISOString();
  const stale = many<JobRow & { provider: string | null }>("SELECT * FROM email_jobs WHERE status = 'processing' AND locked_at < ?", [cutoff]);
  for (const job of stale) {
    const provider = job.provider ? getProvider(job.provider as never) : null;
    if (provider?.idempotentSends) {
      // Safe: re-sending with the same idempotency key cannot create a duplicate.
      exec("UPDATE email_jobs SET status = 'queued', locked_at = NULL, locked_by = NULL, updated_at = ? WHERE id = ? AND status = 'processing'", [nowIso(), job.id]);
    } else {
      // We cannot know whether the provider accepted it. Do NOT resend automatically.
      exec(
        "UPDATE email_jobs SET status = 'unknown', error_kind = NULL, last_error = ?, locked_at = NULL, locked_by = NULL, updated_at = ? WHERE id = ? AND status = 'processing'",
        ["The worker stopped while sending; delivery outcome is unknown. Check your Sent folder before retrying.", nowIso(), job.id],
      );
    }
  }
  return stale.length;
}

// ------------------------------------------------- 2. scheduled → queued ---
export function promoteScheduled(): number {
  const due = many<{ id: string }>("SELECT id FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= ?", [nowIso()]);
  for (const c of due) systemTransition(c.id, ["scheduled"], "queued");
  return due.length;
}

// --------------------------------------------------------- 3. claim a job ---
/**
 * Returns the next job this worker owns, or null. Jobs that are due but not
 * allowed yet (outside the window, over a limit) get run_at pushed forward —
 * persisted, so the decision survives restarts.
 */
export function claimNextJob(): JobRow | null {
  return tx(() => {
    const at = now();
    const candidates = many<JobRow & CampaignForWorker & { campaign_status: string }>(
      `SELECT j.*, c.status AS campaign_status, c.timezone, c.send_days, c.window_start, c.window_end, c.delay_seconds, c.max_per_day
         FROM email_jobs j JOIN campaigns c ON c.id = j.campaign_id
        WHERE j.status = 'queued' AND j.run_at <= ? AND c.status IN ('queued','sending','completed')
        ORDER BY j.run_at LIMIT 25`,
      [at.toISOString()],
    );
    for (const job of candidates) {
      const deferTo = constraintsDeferral(job, job, at);
      if (deferTo) {
        exec("UPDATE email_jobs SET run_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'", [deferTo.toISOString(), nowIso(), job.id]);
        continue;
      }
      const claimed = exec(
        "UPDATE email_jobs SET status = 'processing', attempts = attempts + 1, locked_at = ?, locked_by = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
        [at.toISOString(), workerId, nowIso(), job.id],
      );
      if (!claimed) continue;
      // A follow-up after completion re-opens the campaign as "sending".
      if (job.campaign_status === "completed") exec("UPDATE campaigns SET status = 'sending', completed_at = NULL WHERE id = ?", [job.campaign_id]);
      else systemTransition(job.campaign_id, ["queued"], "sending");
      return one<JobRow>("SELECT * FROM email_jobs WHERE id = ?", [job.id]) ?? null;
    }
    return null;
  });
}

/** If the job may not be sent right now, return when it may. */
function constraintsDeferral(job: JobRow, c: CampaignForWorker, at: Date): Date | null {
  // a) Sending window (days + hours in the campaign's time zone)
  const window: SendWindow = { timezone: c.timezone, sendDays: parseJson(c.send_days, [1, 2, 3, 4, 5]), windowStart: c.window_start, windowEnd: c.window_end };
  try {
    const allowed = nextAllowedTime(at, window);
    if (allowed.getTime() > at.getTime()) return allowed;
  } catch {
    return new Date(at.getTime() + 3600_000);
  }
  // b) Minimum delay between two messages of the same campaign
  const last = one<{ t: string | null }>("SELECT MAX(COALESCE(sent_at, locked_at)) AS t FROM email_jobs WHERE campaign_id = ? AND status IN ('sent','processing')", [job.campaign_id])?.t;
  if (last && c.delay_seconds > 0) {
    const earliest = new Date(new Date(last).getTime() + c.delay_seconds * 1000);
    if (earliest > at) return earliest;
  }
  // c) Per-campaign cap per rolling 24h
  const dayAgo = new Date(at.getTime() - 24 * 3600 * 1000).toISOString();
  const sentToday = many<{ sent_at: string }>("SELECT sent_at FROM email_jobs WHERE campaign_id = ? AND status = 'sent' AND sent_at >= ? ORDER BY sent_at", [job.campaign_id, dayAgo]);
  if (sentToday.length >= c.max_per_day) return new Date(new Date(sentToday[0].sent_at).getTime() + 24 * 3600 * 1000 + 1000);
  // d) Provider-aware limit: the sender account's daily limit across ALL campaigns
  if (job.sender_account_id) {
    const sender = getSenderRecord(job.sender_account_id);
    if (sender && sentInLast24h(sender.id, at) >= sender.dailyLimit) return new Date(at.getTime() + 3600_000);
  }
  return null;
}

// ------------------------------------------------------- 4. process a job ---
function finish(jobId: string, sets: Record<string, string | number | null>): boolean {
  const keys = Object.keys(sets);
  return (
    exec(
      `UPDATE email_jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, locked_at = NULL, locked_by = NULL, updated_at = ? WHERE id = ? AND status = 'processing' AND locked_by = ?`,
      [...Object.values(sets), nowIso(), jobId, workerId],
    ) > 0
  );
}

function deliveryEvent(job: JobRow, contactId: string, type: string, provider: string, simulated: boolean, detail: string) {
  exec(
    "INSERT INTO delivery_events (id, user_id, job_id, campaign_id, contact_id, type, provider, is_simulated, detail, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [newId(), job.user_id, job.id, job.campaign_id, contactId, type, provider, simulated, detail.slice(0, 500), nowIso(), nowIso()],
  );
}

export async function processJob(job: JobRow): Promise<string> {
  const ctx = one<{
    campaign_status: string;
    draft_current: number;
    draft_approval: string;
    draft_blocking: number;
    subject: string;
    body: string;
    recipient_status: string;
    contact_id: string;
    email: string;
    contact_status: string;
  }>(
    `SELECT c.status AS campaign_status, d.is_current AS draft_current, d.approval_status AS draft_approval, d.has_blocking_issues AS draft_blocking,
            d.subject, d.body, r.status AS recipient_status, ct.id AS contact_id, ct.email, ct.status AS contact_status
       FROM email_jobs j JOIN campaigns c ON c.id = j.campaign_id JOIN email_drafts d ON d.id = j.draft_id
       JOIN campaign_recipients r ON r.id = j.recipient_id JOIN contacts ct ON ct.id = r.contact_id
      WHERE j.id = ?`,
    [job.id],
  );
  if (!ctx) {
    finish(job.id, { status: "cancelled", last_error: "Campaign or draft no longer exists." });
    return "cancelled";
  }

  // Campaign paused/cancelled after we claimed: put the job back untouched.
  if (ctx.campaign_status === "paused") {
    finish(job.id, { status: "queued", attempts: Math.max(0, job.attempts - 1) });
    return "released";
  }
  if (ctx.campaign_status === "cancelled") {
    finish(job.id, { status: "cancelled", last_error: "Campaign cancelled." });
    return "cancelled";
  }
  // ONLY APPROVED, CURRENT drafts may be sent. If a draft changed after queueing, block.
  if (!ctx.draft_current || ctx.draft_approval !== "approved" || ctx.draft_blocking) {
    finish(job.id, { status: "blocked", error_kind: "policy", last_error: "The draft is no longer the approved version. Review and re-approve it." });
    return "blocked";
  }
  if (ctx.recipient_status === "skipped") {
    finish(job.id, { status: "cancelled", last_error: "Recipient was skipped." });
    return "cancelled";
  }
  // Suppression and unsubscribe are re-checked at the last possible moment.
  if (isSuppressed(job.user_id, ctx.email) || ctx.contact_status !== "active") {
    finish(job.id, { status: "cancelled", error_kind: "policy", last_error: "Recipient is suppressed or unsubscribed." });
    return "cancelled";
  }
  const sender = job.sender_account_id ? getSenderRecord(job.sender_account_id) : null;
  if (!sender || sender.status !== "connected") {
    finish(job.id, { status: "blocked", error_kind: "policy", last_error: "Sender account is not connected." });
    return "blocked";
  }
  if (job.step_number > 0) {
    const decision = await checkStopConditions(job);
    if (decision.action === "stop") {
      finish(job.id, { status: "cancelled", last_error: decision.reason });
      return "stopped";
    }
    if (decision.action === "block") {
      finish(job.id, { status: "blocked", error_kind: "policy", last_error: decision.reason });
      return "blocked";
    }
    if (decision.action === "retry_later") {
      finish(job.id, { status: "queued", run_at: new Date(now().getTime() + 15 * 60_000).toISOString(), last_error: decision.reason });
      return "deferred";
    }
  }

  const provider = getProvider(sender.provider);
  const email = buildOutgoing(job, ctx.contact_id, ctx.email, ctx.subject, ctx.body);
  // Recipients see the name the user signed up with, the same name that signs the email ({{sender_name}}).
  const userName = one<{ name: string }>("SELECT name FROM users WHERE id = ?", [job.user_id])?.name.trim();
  try {
    const result = await provider.send(userName ? { ...sender, displayName: userName } : sender, email);
    const sentAt = now();
    const recorded = tx(() => {
      const ok = finish(job.id, {
        status: "sent",
        sent_at: sentAt.toISOString(),
        provider: provider.id,
        provider_message_id: result.providerMessageId,
        provider_thread_id: result.threadId ?? null,
        is_simulated: result.simulated ? 1 : 0,
        last_error: null,
        error_kind: null,
      });
      if (ok) {
        // A simulated send is recorded as simulated — it is never counted as real delivery.
        deliveryEvent(job, ctx.contact_id, "sent", provider.id, result.simulated, result.simulated ? "Recorded in the local mock outbox (not delivered)." : "Accepted by provider.");
        scheduleNextFollowUp(job, sentAt);
      }
      return ok;
    });
    if (!recorded) logger.warn("Job state changed during send", { jobId: job.id });
    return "sent";
  } catch (err) {
    return handleSendError(job, ctx.contact_id, ctx.email, provider.id, provider.simulated, err);
  }
}

function handleSendError(job: JobRow, contactId: string, email: string, providerId: string, simulated: boolean, err: unknown): string {
  const pe = err instanceof ProviderError ? err : new ProviderError("unknown", (err as Error)?.message ?? "Unknown error");
  logger.warn("Send failed", { jobId: job.id, kind: pe.kind, message: pe.message });
  if (pe.kind === "temporary" && job.attempts < job.max_attempts) {
    const runAt = new Date(now().getTime() + backoffDelay(job.attempts, Math.random, pe.retryAfterMs)).toISOString();
    finish(job.id, { status: "queued", run_at: runAt, last_error: pe.message, error_kind: "temporary" });
    deliveryEvent(job, contactId, "deferred", providerId, simulated, `Attempt ${job.attempts} failed temporarily: ${pe.message}`);
    return "retry";
  }
  if (pe.kind === "auth") {
    // Credentials broken: pause the campaign rather than burning attempts.
    finish(job.id, { status: "queued", attempts: Math.max(0, job.attempts - 1), last_error: pe.message, error_kind: "temporary" });
    if (job.sender_account_id) markSenderError(job.sender_account_id, pe.message);
    systemTransition(job.campaign_id, ["queued", "sending", "scheduled"], "paused", { last_error: `Paused: ${pe.message}` });
    return "paused";
  }
  if (pe.kind === "unknown") {
    finish(job.id, { status: "unknown", last_error: `${pe.message} The email may or may not have been delivered; it will not be retried automatically.` });
    return "unknown";
  }
  // permanent, or temporary with no attempts left
  finish(job.id, { status: "failed", last_error: pe.message, error_kind: pe.kind === "temporary" ? "temporary" : "permanent" });
  deliveryEvent(job, contactId, pe.bounce ? "bounced" : "failed", providerId, simulated, pe.message);
  if (pe.bounce) suppress(job.user_id, email, "bounced", pe.message);
  return "failed";
}

/** Final email: approved body + unsubscribe footer + compliance headers. */
export function buildOutgoing(job: JobRow, contactId: string, to: string, subject: string, body: string): OutgoingEmail {
  const settings = one<{ unsubscribe_text: string; postal_address: string; company_name: string }>("SELECT * FROM user_settings WHERE user_id = ?", [job.user_id]);
  const unsub = unsubscribeUrl(contactId);
  let text = body.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, unsub);
  if (!body.includes("{{unsubscribe_url}}")) {
    const footer = [
      "--",
      settings?.company_name,
      settings?.postal_address,
      (settings?.unsubscribe_text ?? "Unsubscribe: {{unsubscribe_url}}").replace(/\{\{\s*unsubscribe_url\s*\}\}/g, unsub),
    ].filter(Boolean);
    text = `${text}\n\n${footer.join("\n")}`;
  }
  return {
    to,
    subject,
    text,
    html: textToSafeHtml(text),
    headers: {
      "List-Unsubscribe": `<${unsub}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      "X-Campaign-Ref": job.campaign_id,
    },
    idempotencyKey: job.idempotency_key,
  };
}

// --------------------------------------------------- 5. complete campaigns ---
export function completeFinishedCampaigns(): number {
  const active = many<{ id: string }>("SELECT id FROM campaigns WHERE status IN ('queued','sending')");
  let n = 0;
  for (const c of active) {
    const open = one<{ n: number }>("SELECT COUNT(*) AS n FROM email_jobs WHERE campaign_id = ? AND status IN ('queued','processing')", [c.id])?.n ?? 0;
    if (open === 0 && systemTransition(c.id, ["queued", "sending"], "completed", { completed_at: nowIso() })) n++;
  }
  return n;
}

// ----------------------------------------------------------------- loop ---
let lastReplyScan = 0;

/** Process up to `maxJobs` due jobs. Returns a short report (used by tests). */
export async function runWorkerOnce(maxJobs = 20): Promise<{ processed: number; outcomes: string[] }> {
  // Heartbeat: lets the admin dashboard tell "worker running" from "worker stopped".
  recordWorkerHeartbeat();
  recoverStaleLocks();
  promoteScheduled();
  const outcomes: string[] = [];
  for (let i = 0; i < maxJobs; i++) {
    const job = claimNextJob();
    if (!job) break;
    try {
      outcomes.push(await processJob(job));
    } catch (err) {
      logger.error("Worker crashed while processing job", { jobId: job.id, error: (err as Error).message });
      finish(job.id, { status: "unknown", last_error: "Internal error while sending; outcome unknown. Not retried automatically." });
      outcomes.push("error");
    }
  }
  if (Date.now() - lastReplyScan > 15_000) {
    lastReplyScan = Date.now();
    await scanForReplies().catch((e) => logger.warn("Reply scan failed", { error: (e as Error).message }));
  }
  completeFinishedCampaigns();
  return { processed: outcomes.length, outcomes };
}

export function resetReplyScanTimerForTests(): void {
  lastReplyScan = 0;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startWorkerLoop(): void {
  if (timer) return;
  logger.info(`Queue worker started (${workerId}), polling every ${config.WORKER_POLL_MS} ms`);
  timer = setInterval(async () => {
    if (running) return; // never overlap ticks
    running = true;
    try {
      await runWorkerOnce();
    } catch (err) {
      logger.error("Worker tick failed", { error: (err as Error).message });
    } finally {
      running = false;
    }
  }, config.WORKER_POLL_MS);
}

export function stopWorkerLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
