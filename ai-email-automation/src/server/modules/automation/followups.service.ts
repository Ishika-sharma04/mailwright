/**
 * followups.service.ts — Follow-up workflows ("if no reply after N days, send
 * the next approved follow-up").
 *
 * HOW IT WORKS:
 *  1. The user defines steps (delay + message) while the campaign is a draft.
 *     Generation creates a personalised, reviewable draft for each step.
 *  2. After the worker sends step N to a recipient, scheduleNextFollowUp()
 *     creates ONE job for step N+1 at sent_at + delay — but only if that
 *     follow-up draft was approved.
 *  3. Just before a follow-up is sent, checkStopConditions() runs. Follow-ups
 *     stop when: a reply is detected, the recipient unsubscribed / is
 *     suppressed, an earlier message permanently failed (bounce), the
 *     recipient was stopped/skipped, or the campaign was cancelled.
 *
 * REPLY DETECTION HONESTY: we never assume "no reply" without checking the
 * mailbox. If the sender's provider cannot read replies, or the check fails,
 * the follow-up is BLOCKED (not sent) with an explanation — unless the user
 * explicitly turned off "stop on reply" for that workflow.
 */
import { z } from "zod";
import { exec, many, one, tx } from "../../db/database";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { newId, now, nowIso } from "../../lib/ids";
import { placeholderSyntaxErrors } from "../../../shared/merge-fields";
import { getProvider } from "../../email/providers";
import { audit } from "../audit/audit.service";
import { getSenderRecord } from "../senders/senders.service";

export const WorkflowSchema = z.object({
  enabled: z.boolean().default(true),
  stopOnReply: z.boolean().default(true),
  steps: z
    .array(
      z.object({
        delayDays: z.number().int().min(1, "Wait at least 1 day.").max(60),
        subject: z.string().trim().min(1, "Follow-up subject is required.").max(250),
        body: z.string().trim().min(1, "Follow-up body is required.").max(20000),
      }),
    )
    .max(5, "At most 5 follow-ups."),
});

export function getWorkflowForCampaign(campaignId: string) {
  const wf = one<{ id: string; enabled: number; stop_on_reply: number; updated_at: string }>("SELECT * FROM automation_workflows WHERE campaign_id = ?", [campaignId]);
  if (!wf) return null;
  const steps = many<{ step_number: number; delay_days: number; subject: string; body: string }>(
    "SELECT step_number, delay_days, subject, body FROM automation_steps WHERE workflow_id = ? ORDER BY step_number",
    [wf.id],
  );
  return {
    id: wf.id,
    enabled: Boolean(wf.enabled),
    stopOnReply: Boolean(wf.stop_on_reply),
    steps: steps.map((s) => ({ stepNumber: s.step_number, delayDays: s.delay_days, subject: s.subject, body: s.body })),
    updatedAt: wf.updated_at,
  };
}

export function saveWorkflow(userId: string, campaignId: string, input: z.infer<typeof WorkflowSchema>) {
  const c = one<{ status: string }>("SELECT status FROM campaigns WHERE id = ? AND user_id = ?", [campaignId, userId]);
  if (!c) throw notFound("Campaign");
  if (!["draft", "failed"].includes(c.status)) {
    // Enabling/disabling (without changing steps) is allowed later; content changes are not.
    const existing = getWorkflowForCampaign(campaignId);
    const sameSteps = existing && JSON.stringify(existing.steps.map(({ delayDays, subject, body }) => ({ delayDays, subject, body }))) === JSON.stringify(input.steps);
    if (!sameSteps) throw conflict("Follow-up steps can only be changed while the campaign is a draft.");
  }
  for (const s of input.steps) {
    const err = [...placeholderSyntaxErrors(s.subject), ...placeholderSyntaxErrors(s.body)][0];
    if (err) throw badRequest(err);
  }
  const ts = nowIso();
  tx(() => {
    let wf = one<{ id: string }>("SELECT id FROM automation_workflows WHERE campaign_id = ?", [campaignId]);
    if (!wf) {
      wf = { id: newId() };
      exec("INSERT INTO automation_workflows (id, user_id, campaign_id, enabled, stop_on_reply, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [wf.id, userId, campaignId, input.enabled, input.stopOnReply, ts, ts]);
    } else {
      exec("UPDATE automation_workflows SET enabled = ?, stop_on_reply = ?, updated_at = ? WHERE id = ?", [input.enabled, input.stopOnReply, ts, wf.id]);
    }
    if (["draft", "failed"].includes(c.status)) {
      exec("DELETE FROM automation_steps WHERE workflow_id = ?", [wf.id]);
      input.steps.forEach((s, i) =>
        exec("INSERT INTO automation_steps (id, workflow_id, step_number, delay_days, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [newId(), wf!.id, i + 1, s.delayDays, s.subject, s.body, ts]),
      );
    }
    if (!input.enabled) {
      // Disabling stops any follow-up jobs that are waiting.
      exec("UPDATE email_jobs SET status = 'cancelled', last_error = 'Follow-ups disabled.', updated_at = ? WHERE campaign_id = ? AND step_number > 0 AND status IN ('queued','blocked')", [ts, campaignId]);
    }
  });
  audit(userId, "workflow.saved", "campaign", campaignId, { steps: input.steps.length, enabled: input.enabled, stopOnReply: input.stopOnReply });
  return getWorkflowForCampaign(campaignId);
}

export function listWorkflows(userId: string) {
  return many<{ campaign_id: string; name: string; status: string; sender_account_id: string | null }>(
    `SELECT w.campaign_id, c.name, c.status, c.sender_account_id FROM automation_workflows w JOIN campaigns c ON c.id = w.campaign_id
      WHERE w.user_id = ? ORDER BY w.updated_at DESC`,
    [userId],
  ).map((r) => {
    const sender = r.sender_account_id ? getSenderRecord(r.sender_account_id) : null;
    const provider = sender ? getProvider(sender.provider) : null;
    const jobs = one<Record<string, number>>(
      `SELECT SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN status='blocked' THEN 1 ELSE 0 END) AS blocked, SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS stopped
         FROM email_jobs WHERE campaign_id = ? AND step_number > 0`,
      [r.campaign_id],
    );
    return {
      campaignId: r.campaign_id,
      campaignName: r.name,
      campaignStatus: r.status,
      workflow: getWorkflowForCampaign(r.campaign_id),
      replyDetection: provider ? (provider.supportsReplyDetection ? (provider.simulated ? "simulated" : "available") : "unavailable") : "no_sender",
      followUpJobs: { waiting: jobs?.waiting ?? 0, sent: jobs?.sent ?? 0, blocked: jobs?.blocked ?? 0, stopped: jobs?.stopped ?? 0 },
      replies: one<{ n: number }>("SELECT COUNT(*) AS n FROM reply_events WHERE campaign_id = ?", [r.campaign_id])?.n ?? 0,
    };
  });
}

/** After step N is sent, queue step N+1 (if defined, enabled and approved). */
export function scheduleNextFollowUp(job: { user_id: string; campaign_id: string; recipient_id: string; step_number: number; sender_account_id: string | null }, sentAt: Date): string | null {
  const wf = one<{ id: string; enabled: number }>("SELECT id, enabled FROM automation_workflows WHERE campaign_id = ?", [job.campaign_id]);
  if (!wf || !wf.enabled) return null;
  const next = one<{ step_number: number; delay_days: number }>("SELECT step_number, delay_days FROM automation_steps WHERE workflow_id = ? AND step_number = ?", [wf.id, job.step_number + 1]);
  if (!next) return null;
  const draft = one<{ id: string }>(
    "SELECT id FROM email_drafts WHERE recipient_id = ? AND step_number = ? AND is_current = 1 AND approval_status = 'approved' AND has_blocking_issues = 0",
    [job.recipient_id, next.step_number],
  );
  if (!draft) return null; // Unapproved follow-ups are never sent.
  const runAt = new Date(sentAt.getTime() + next.delay_days * 24 * 3600 * 1000).toISOString();
  const id = newId();
  const ts = nowIso();
  const provider = job.sender_account_id ? getSenderRecord(job.sender_account_id)?.provider ?? null : null;
  const inserted = exec(
    `INSERT OR IGNORE INTO email_jobs (id, user_id, campaign_id, recipient_id, draft_id, sender_account_id, step_number, status, run_at, idempotency_key, provider, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
    [id, job.user_id, job.campaign_id, job.recipient_id, draft.id, job.sender_account_id, next.step_number, runAt, `draft:${draft.id}`, provider, ts, ts],
  );
  return inserted ? id : null;
}

export type StopDecision = { action: "send" } | { action: "stop"; reason: string } | { action: "block"; reason: string } | { action: "retry_later"; reason: string };

/**
 * Decide whether a follow-up job may be sent right now.
 * Runs in the worker immediately before sending any step > 0.
 */
export async function checkStopConditions(job: { user_id: string; campaign_id: string; recipient_id: string; sender_account_id: string | null; attempts: number }): Promise<StopDecision> {
  const recipient = one<{ status: string; contact_id: string; email: string; contact_status: string }>(
    `SELECT r.status, r.contact_id, c.email, c.status AS contact_status FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id WHERE r.id = ?`,
    [job.recipient_id],
  );
  if (!recipient) return { action: "stop", reason: "Recipient no longer exists." };
  if (recipient.status !== "active") return { action: "stop", reason: `Recipient stopped (${recipient.status}).` };
  if (recipient.contact_status !== "active") return { action: "stop", reason: `Contact is ${recipient.contact_status}.` };
  const failed = one("SELECT 1 FROM email_jobs WHERE recipient_id = ? AND status = 'failed' AND error_kind = 'permanent'", [job.recipient_id]);
  if (failed) return { action: "stop", reason: "An earlier email to this recipient failed permanently." };
  const existingReply = one("SELECT 1 FROM reply_events WHERE campaign_id = ? AND contact_id = ?", [job.campaign_id, recipient.contact_id]);
  if (existingReply) return { action: "stop", reason: "Recipient already replied." };

  const wf = one<{ stop_on_reply: number }>("SELECT stop_on_reply FROM automation_workflows WHERE campaign_id = ?", [job.campaign_id]);
  if (!wf || !wf.stop_on_reply) return { action: "send" }; // user explicitly chose not to stop on replies

  const sender = job.sender_account_id ? getSenderRecord(job.sender_account_id) : null;
  if (!sender) return { action: "block", reason: "No sender account — cannot check for replies." };
  const provider = getProvider(sender.provider);
  if (!provider.supportsReplyDetection || !provider.checkReply) {
    return { action: "block", reason: `Reply detection is not available for ${provider.label}. Follow-up not sent, because we cannot confirm the recipient has not replied.` };
  }
  const firstSent = one<{ sent_at: string }>("SELECT MIN(sent_at) AS sent_at FROM email_jobs WHERE recipient_id = ? AND status = 'sent'", [job.recipient_id]);
  const result = await provider.checkReply(sender, { from: recipient.email, since: firstSent?.sent_at ?? nowIso() });
  exec(
    "INSERT INTO reply_checks (campaign_id, contact_id, checked_at) VALUES (?, ?, ?) ON CONFLICT(campaign_id, contact_id) DO UPDATE SET checked_at = excluded.checked_at",
    [job.campaign_id, recipient.contact_id, nowIso()],
  );
  if (!result.checked) {
    return job.attempts >= 3
      ? { action: "block", reason: "The mailbox could not be checked for replies after several attempts. Follow-up not sent." }
      : { action: "retry_later", reason: "Could not check the mailbox for replies; will try again." };
  }
  if (result.replied) {
    recordReply(job.user_id, job.campaign_id, recipient.contact_id, sender.provider, result.messageId ?? `reply-${newId()}`, result.receivedAt ?? nowIso(), provider.simulated);
    return { action: "stop", reason: "Reply detected — follow-ups stopped." };
  }
  return { action: "send" };
}

export function recordReply(userId: string, campaignId: string, contactId: string, provider: string, messageId: string, receivedAt: string, simulated: boolean): void {
  tx(() => {
    exec(
      "INSERT OR IGNORE INTO reply_events (id, user_id, campaign_id, contact_id, provider, provider_message_id, is_simulated, received_at, detected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [newId(), userId, campaignId, contactId, provider, messageId, simulated, receivedAt, nowIso()],
    );
    exec("UPDATE campaign_recipients SET status = 'stopped', stop_reason = 'replied' WHERE campaign_id = ? AND contact_id = ? AND status = 'active'", [campaignId, contactId]);
    exec(
      `UPDATE email_jobs SET status = 'cancelled', last_error = 'Recipient replied.', updated_at = ?
        WHERE campaign_id = ? AND status IN ('queued','blocked') AND step_number > 0
          AND recipient_id IN (SELECT id FROM campaign_recipients WHERE campaign_id = ? AND contact_id = ?)`,
      [nowIso(), campaignId, campaignId, contactId],
    );
  });
}

/**
 * Periodic scan (worker): check mailboxes for replies from recipients who were
 * emailed and still have follow-ups pending. Keeps analytics' "Replies" honest.
 */
export async function scanForReplies(limit = 50): Promise<number> {
  const candidates = many<{ user_id: string; campaign_id: string; contact_id: string; email: string; sender_account_id: string; since: string }>(
    `SELECT j.user_id, j.campaign_id, r.contact_id, c.email, j.sender_account_id, MIN(j.sent_at) AS since
       FROM email_jobs j JOIN campaign_recipients r ON r.id = j.recipient_id JOIN contacts c ON c.id = r.contact_id
       LEFT JOIN reply_checks rc ON rc.campaign_id = j.campaign_id AND rc.contact_id = r.contact_id
      WHERE j.status = 'sent' AND r.status = 'active' AND j.sender_account_id IS NOT NULL
        AND (rc.checked_at IS NULL OR rc.checked_at < ?)
        AND NOT EXISTS (SELECT 1 FROM reply_events re WHERE re.campaign_id = j.campaign_id AND re.contact_id = r.contact_id)
      GROUP BY j.campaign_id, r.contact_id LIMIT ?`,
    [new Date(now().getTime() - 5 * 60 * 1000).toISOString(), limit],
  );
  let found = 0;
  for (const c of candidates) {
    const sender = getSenderRecord(c.sender_account_id);
    if (!sender || sender.status !== "connected") continue;
    const provider = getProvider(sender.provider);
    if (!provider.supportsReplyDetection || !provider.checkReply) continue;
    const result = await provider.checkReply(sender, { from: c.email, since: c.since });
    if (!result.checked) continue;
    exec(
      "INSERT INTO reply_checks (campaign_id, contact_id, checked_at) VALUES (?, ?, ?) ON CONFLICT(campaign_id, contact_id) DO UPDATE SET checked_at = excluded.checked_at",
      [c.campaign_id, c.contact_id, nowIso()],
    );
    if (result.replied) {
      recordReply(c.user_id, c.campaign_id, c.contact_id, sender.provider, result.messageId ?? `reply-${newId()}`, result.receivedAt ?? nowIso(), provider.simulated);
      found++;
    }
  }
  return found;
}

/**
 * Development helper: create a SIMULATED inbound reply in the mock mailbox.
 * Only allowed for campaigns that send through the mock provider.
 */
export function simulateReply(userId: string, campaignId: string, contactId: string): void {
  const row = one<{ provider: string; email: string }>(
    `SELECT s.provider, c.email FROM campaigns cp JOIN sender_accounts s ON s.id = cp.sender_account_id
       JOIN campaign_recipients r ON r.campaign_id = cp.id JOIN contacts c ON c.id = r.contact_id
      WHERE cp.id = ? AND cp.user_id = ? AND c.id = ?`,
    [campaignId, userId, contactId],
  );
  if (!row) throw notFound("Recipient");
  if (row.provider !== "mock") throw badRequest("Simulated replies are only available for campaigns using the simulated sender.");
  exec("INSERT INTO mock_inbox (id, user_id, from_email, subject, received_at) VALUES (?, ?, ?, 'Simulated reply', ?)", [newId(), userId, row.email, nowIso()]);
  // Make the next reply scan check this recipient straight away.
  exec("DELETE FROM reply_checks WHERE campaign_id = ? AND contact_id = ?", [campaignId, contactId]);
  audit(userId, "reply.simulated", "campaign", campaignId, { contactId });
}
