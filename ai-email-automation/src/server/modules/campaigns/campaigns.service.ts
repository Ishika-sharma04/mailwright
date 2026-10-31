/**
 * campaigns.service.ts — Campaign records, recipients and the status machine.
 *
 * DATA MODEL:
 *   campaigns ─< campaign_recipients >─ contacts
 *   campaign_recipients ─< email_drafts (versions per step) ─< email_jobs
 *   campaigns ─ automation_workflows ─< automation_steps (follow-ups)
 *
 * STATE CHANGES go through `transition()`, which (1) checks the transition is
 * allowed by shared/campaign-status.ts and (2) uses a conditional UPDATE
 * (`WHERE status = <expected>`) so two concurrent requests cannot both succeed.
 * There is deliberately no endpoint that sets an arbitrary status.
 */
import { z } from "zod";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import {
  ACTIVE_SENDING_STATUSES,
  canTransition,
  STATUS_LABELS,
  type CampaignStatus,
} from "../../../shared/campaign-status";
import { DEFAULT_PERSONALIZATION, PersonalizationConfigSchema, type PersonalizationConfig } from "../../../shared/personalization";
import { TEMPLATE_CATEGORIES } from "../../../shared/constants";
import { audit } from "../audit/audit.service";
import { getContactRow } from "../contacts/contacts.service";
import { getTemplate, createTemplate } from "../templates/templates.service";
import { getDefaultSenderId, getSenderRow } from "../senders/senders.service";
import { getWorkflowForCampaign } from "../automation/followups.service";

// Exactly one row of the `campaigns` table.
export interface CampaignRow {
  id: string;
  user_id: string;
  name: string;
  status: CampaignStatus;
  template_id: string | null;
  subject_template: string;
  body_template: string;
  instructions: string;
  personalization: string;
  sender_account_id: string | null;
  scheduled_at: string | null;
  timezone: string;
  send_days: string;
  window_start: string;
  window_end: string;
  delay_seconds: number;
  max_per_day: number;
  status_before_pause: CampaignStatus | null;
  last_error: string | null;
  generation_progress: number;
  generation_total: number;
  duplicated_from: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

// Load a campaign owned by this user, or 404. Every campaign operation starts here.
export function getCampaignRow(userId: string, id: string): CampaignRow {
  const row = one<CampaignRow>("SELECT * FROM campaigns WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw notFound("Campaign");
  return row;
}

// The personalisation settings are stored as JSON. Parse and validate them; if the stored
// value is somehow invalid, fall back to defaults instead of crashing the page.
export const personalizationOf = (row: CampaignRow): PersonalizationConfig => {
  const parsed = PersonalizationConfigSchema.safeParse(parseJson(row.personalization, {}));
  return parsed.success ? parsed.data : DEFAULT_PERSONALIZATION;
};

/**
 * Move a campaign to a new status. Throws 409 if the transition is not allowed
 * or if another request changed the status first.
 */
export function transition(userId: string, id: string, to: CampaignStatus, extra: Record<string, string | number | null> = {}): void {
  const row = getCampaignRow(userId, id);
  if (!canTransition(row.status, to)) {
    throw conflict(`A campaign that is "${STATUS_LABELS[row.status]}" cannot become "${STATUS_LABELS[to]}".`, { from: row.status, to });
  }
  const sets = ["status = ?", "updated_at = ?", ...Object.keys(extra).map((k) => `${k} = ?`)];
  const changed = exec(`UPDATE campaigns SET ${sets.join(", ")} WHERE id = ? AND user_id = ? AND status = ?`, [
    to,
    nowIso(),
    ...Object.values(extra),
    id,
    userId,
    row.status,
  ]);
  if (changed === 0) throw conflict("The campaign was changed by another action. Refresh and try again.");
  audit(userId, "campaign.status_changed", "campaign", id, { from: row.status, to });
}

/** Same as transition() but used by background code that already knows the owner. */
export function systemTransition(id: string, from: CampaignStatus[], to: CampaignStatus, extra: Record<string, string | number | null> = {}): boolean {
  const row = one<CampaignRow>("SELECT * FROM campaigns WHERE id = ?", [id]);
  if (!row || !from.includes(row.status) || !canTransition(row.status, to)) return false;
  const sets = ["status = ?", "updated_at = ?", ...Object.keys(extra).map((k) => `${k} = ?`)];
  const changed = exec(`UPDATE campaigns SET ${sets.join(", ")} WHERE id = ? AND status = ?`, [to, nowIso(), ...Object.values(extra), id, row.status]);
  if (changed) audit(row.user_id, "campaign.status_changed", "campaign", id, { from: row.status, to, by: "system" });
  return changed > 0;
}

// --------------------------------------------------------------- Queries ----
// All the numbers shown for a campaign, computed from the drafts, jobs, recipients and
// replies tables. Simulated (mock) sends are counted separately from real ones.
function counts(campaignId: string) {
  const drafts = one<Record<string, number>>(
    `SELECT
        SUM(CASE WHEN approval_status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN approval_status = 'approved' THEN 1 ELSE 0 END) AS approved,
        SUM(CASE WHEN approval_status = 'skipped' THEN 1 ELSE 0 END) AS skipped,
        SUM(CASE WHEN has_blocking_issues = 1 AND approval_status != 'skipped' THEN 1 ELSE 0 END) AS invalid,
        COUNT(*) AS total
       FROM email_drafts WHERE campaign_id = ? AND is_current = 1 AND step_number = 0`,
    [campaignId],
  ) ?? {};
  const followUps = one<Record<string, number>>(
    `SELECT SUM(CASE WHEN approval_status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN approval_status = 'approved' THEN 1 ELSE 0 END) AS approved, COUNT(*) AS total
       FROM email_drafts WHERE campaign_id = ? AND is_current = 1 AND step_number > 0`,
    [campaignId],
  ) ?? {};
  const jobRows = many<{ status: string; n: number; sim: number }>(
    "SELECT status, COUNT(*) AS n, SUM(is_simulated) AS sim FROM email_jobs WHERE campaign_id = ? GROUP BY status",
    [campaignId],
  );
  const jobs: Record<string, number> = { queued: 0, processing: 0, sent: 0, failed: 0, cancelled: 0, unknown: 0, blocked: 0 };
  let simulatedSent = 0;
  for (const j of jobRows) {
    jobs[j.status] = j.n;
    if (j.status === "sent") simulatedSent = j.sim ?? 0;
  }
  const recipients = one<{ n: number; stopped: number }>(
    "SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'stopped' THEN 1 ELSE 0 END) AS stopped FROM campaign_recipients WHERE campaign_id = ? AND status != 'skipped'",
    [campaignId],
  );
  const replies = one<{ n: number }>("SELECT COUNT(*) AS n FROM reply_events WHERE campaign_id = ?", [campaignId])?.n ?? 0;
  return {
    recipients: recipients?.n ?? 0,
    stoppedRecipients: recipients?.stopped ?? 0,
    drafts: { pending: drafts.pending ?? 0, approved: drafts.approved ?? 0, skipped: drafts.skipped ?? 0, invalid: drafts.invalid ?? 0, total: drafts.total ?? 0 },
    followUpDrafts: { pending: followUps.pending ?? 0, approved: followUps.approved ?? 0, total: followUps.total ?? 0 },
    jobs,
    simulatedSent,
    realSent: jobs.sent - simulatedSent,
    replies,
  };
}

/** Which buttons the UI may show — computed on the server from the real state. */
// Which buttons the UI may show, based on the CURRENT status. The real enforcement is in
// transition() and each service function — this list just keeps the UI honest.
function allowedActions(row: CampaignRow, c: ReturnType<typeof counts>): string[] {
  const a: string[] = ["duplicate"];
  const s = row.status;
  if (s === "draft" || s === "failed") a.push("edit");
  if (s === "draft" && c.recipients > 0) a.push("generate");
  if (s === "awaiting_review" || s === "approved") a.push("review");
  if (s === "awaiting_review") a.push("back_to_edit");
  if (s === "awaiting_review" && c.drafts.approved > 0) a.push("approve");
  if (s === "approved") a.push("send");
  if (ACTIVE_SENDING_STATUSES.includes(s)) a.push("pause");
  if (s === "paused") a.push("resume");
  if (canTransition(s, "cancelled")) a.push("cancel");
  if (["draft", "cancelled", "completed", "failed"].includes(s)) a.push("delete");
  if (row.body_template.trim()) a.push("save_as_template");
  return a;
}

// Convert a campaign row into the API shape the browser uses (with counts and allowed actions).
export function toCampaignDto(row: CampaignRow) {
  const c = counts(row.id);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status],
    templateId: row.template_id,
    subjectTemplate: row.subject_template,
    bodyTemplate: row.body_template,
    instructions: row.instructions,
    personalization: personalizationOf(row),
    senderAccountId: row.sender_account_id,
    schedule: {
      scheduledAt: row.scheduled_at,
      timezone: row.timezone,
      sendDays: parseJson<number[]>(row.send_days, [1, 2, 3, 4, 5]),
      windowStart: row.window_start,
      windowEnd: row.window_end,
      delaySeconds: row.delay_seconds,
      maxPerDay: row.max_per_day,
    },
    lastError: row.last_error,
    generation: { progress: row.generation_progress, total: row.generation_total },
    counts: c,
    allowedActions: allowedActions(row, c),
    workflow: getWorkflowForCampaign(row.id),
    duplicatedFrom: row.duplicated_from,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}
export type CampaignDto = ReturnType<typeof toCampaignDto>;

export function getCampaign(userId: string, id: string): CampaignDto {
  return toCampaignDto(getCampaignRow(userId, id));
}

export const ListCampaignsQuery = z.object({
  status: z.string().max(30).optional(),
  search: z.string().max(200).optional(),
});

// Campaign history with optional status/name filters, most recently updated first.
export function listCampaigns(userId: string, q: z.infer<typeof ListCampaignsQuery> = {}) {
  const params: string[] = [userId];
  let where = "user_id = ?";
  if (q.status) {
    where += " AND status = ?";
    params.push(q.status);
  }
  if (q.search) {
    where += " AND name LIKE ?";
    params.push(`%${q.search}%`);
  }
  return many<CampaignRow>(`SELECT * FROM campaigns WHERE ${where} ORDER BY updated_at DESC LIMIT 200`, params).map(toCampaignDto);
}

// --------------------------------------------------------------- Commands ---
// Fields the browser may change. Note what is NOT here: status, user_id, approval flags.
// Those can only change through dedicated actions (generate, approve, send…).
export const CampaignUpdateSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  templateId: z.string().max(64).nullable().optional(),
  subjectTemplate: z.string().max(250).optional(),
  bodyTemplate: z.string().max(20000).optional(),
  instructions: z.string().max(3000).optional(),
  personalization: PersonalizationConfigSchema.optional(),
  senderAccountId: z.string().max(64).nullable().optional(),
});

// Create a draft campaign. If a template is given, its subject/body are COPIED in, so later
// template edits don't affect this campaign. The user's default sender and tone are pre-filled.
export function createCampaign(userId: string, input: { name: string; templateId?: string | null }): CampaignDto {
  const id = newId();
  const ts = nowIso();
  let subject = "";
  let body = "";
  if (input.templateId) {
    const t = getTemplate(userId, input.templateId);
    subject = t.subject;
    body = t.body;
  }
  const tz = one<{ timezone: string }>("SELECT timezone FROM users WHERE id = ?", [userId])?.timezone ?? "UTC";
  const defaultTone = one<{ default_tone: string }>("SELECT default_tone FROM user_settings WHERE user_id = ?", [userId])?.default_tone;
  const personalization = PersonalizationConfigSchema.parse({ ...DEFAULT_PERSONALIZATION, tone: defaultTone ?? "professional" });
  exec(
    `INSERT INTO campaigns (id, user_id, name, status, template_id, subject_template, body_template, personalization, sender_account_id, timezone, created_at, updated_at)
     VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, input.name, input.templateId ?? null, subject, body, JSON.stringify(personalization), getDefaultSenderId(userId), tz, ts, ts],
  );
  audit(userId, "campaign.created", "campaign", id);
  return getCampaign(userId, id);
}

// Save wizard changes. Message content can only change while the campaign is a draft (or
// failed); a sender can only be one the user owns and that is connected.
export function updateCampaign(userId: string, id: string, patch: z.infer<typeof CampaignUpdateSchema>): CampaignDto {
  const row = getCampaignRow(userId, id);
  const contentFields = ["templateId", "subjectTemplate", "bodyTemplate", "instructions", "personalization"] as const;
  const touchesContent = contentFields.some((f) => patch[f] !== undefined);
  if (touchesContent && !["draft", "failed"].includes(row.status)) {
    throw conflict("The message can only be changed while the campaign is a draft. Use “Back to editing” first.");
  }
  if (patch.senderAccountId) {
    const sender = getSenderRow(userId, patch.senderAccountId); // ownership check
    if (sender.status !== "connected") throw badRequest("That sender account is not connected.");
  }
  if (patch.senderAccountId !== undefined && ACTIVE_SENDING_STATUSES.includes(row.status)) {
    throw conflict("Pause the campaign before changing its sender account.");
  }
  if (patch.templateId) getTemplate(userId, patch.templateId);
  const map: Record<string, string | null | undefined> = {
    name: patch.name,
    template_id: patch.templateId,
    subject_template: patch.subjectTemplate,
    body_template: patch.bodyTemplate,
    instructions: patch.instructions,
    personalization: patch.personalization ? JSON.stringify(patch.personalization) : undefined,
    sender_account_id: patch.senderAccountId,
  };
  const entries = Object.entries(map).filter(([, v]) => v !== undefined);
  if (entries.length) {
    exec(`UPDATE campaigns SET ${entries.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`, [
      ...entries.map(([, v]) => v ?? null),
      nowIso(),
      id,
      userId,
    ]);
  }
  return getCampaign(userId, id);
}

/**
 * Replace the recipient set. Ownership of every contact is checked. Suppressed
 * or unsubscribed contacts are EXCLUDED and reported back (not silently dropped).
 */
export function setRecipients(userId: string, id: string, contactIds: string[]) {
  const row = getCampaignRow(userId, id);
  if (row.status !== "draft") throw conflict("Recipients can only be changed while the campaign is a draft.");
  const unique = [...new Set(contactIds)];
  if (unique.length > 5000) throw badRequest("A campaign can have at most 5,000 recipients.");
  const excluded: { contactId: string; email: string; reason: string }[] = [];
  tx(() => {
    exec("DELETE FROM campaign_recipients WHERE campaign_id = ?", [id]);
    for (const contactId of unique) {
      const c = getContactRow(userId, contactId);
      const suppressed = one("SELECT 1 FROM suppressions WHERE user_id = ? AND email_normalized = ?", [userId, c.email_normalized]);
      if (suppressed || c.status !== "active") {
        excluded.push({ contactId, email: c.email, reason: suppressed ? "On suppression list" : c.status === "unsubscribed" ? "Unsubscribed" : "Previously bounced" });
        continue;
      }
      exec("INSERT INTO campaign_recipients (id, campaign_id, contact_id, status, created_at) VALUES (?, ?, ?, 'active', ?)", [newId(), id, contactId, nowIso()]);
    }
    exec("UPDATE campaigns SET updated_at = ? WHERE id = ?", [nowIso(), id]);
  });
  return { added: unique.length - excluded.length, excluded };
}

// Recipients of a campaign with their contact details and stop reason (if follow-ups were stopped).
export function listRecipients(userId: string, id: string) {
  getCampaignRow(userId, id);
  return many<Record<string, unknown>>(
    `SELECT r.id, r.status, r.stop_reason AS stopReason, c.id AS contactId, c.email, c.first_name AS firstName, c.last_name AS lastName, c.company
       FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ? ORDER BY c.email`,
    [id],
  );
}

/** Return from review to editing: drafts are discarded because they no longer match the message. */
export function backToEditing(userId: string, id: string): CampaignDto {
  tx(() => {
    transition(userId, id, "draft");
    exec("DELETE FROM email_drafts WHERE campaign_id = ?", [id]);
  });
  return getCampaign(userId, id);
}

// Copy a campaign as a new draft: same message, settings and follow-up steps, and the
// recipients that are still eligible. Drafts and send history are NOT copied.
export function duplicateCampaign(userId: string, id: string): CampaignDto {
  const src = getCampaignRow(userId, id);
  const newIdValue = newId();
  const ts = nowIso();
  tx(() => {
    exec(
      `INSERT INTO campaigns (id, user_id, name, status, template_id, subject_template, body_template, instructions, personalization, sender_account_id,
                              timezone, send_days, window_start, window_end, delay_seconds, max_per_day, duplicated_from, created_at, updated_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newIdValue, userId, `${src.name} (copy)`.slice(0, 150), src.template_id, src.subject_template, src.body_template, src.instructions, src.personalization,
        src.sender_account_id, src.timezone, src.send_days, src.window_start, src.window_end, src.delay_seconds, src.max_per_day, src.id, ts, ts],
    );
    // Copy recipients that are still eligible.
    exec(
      `INSERT INTO campaign_recipients (id, campaign_id, contact_id, status, created_at)
       SELECT lower(hex(randomblob(16))), ?, r.contact_id, 'active', ?
         FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
        WHERE r.campaign_id = ? AND r.status != 'skipped' AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.user_id = c.user_id AND s.email_normalized = c.email_normalized)`,
      [newIdValue, ts, id],
    );
    const wf = one<{ id: string; enabled: number; stop_on_reply: number }>("SELECT * FROM automation_workflows WHERE campaign_id = ?", [id]);
    if (wf) {
      const wfId = newId();
      exec("INSERT INTO automation_workflows (id, user_id, campaign_id, enabled, stop_on_reply, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [wfId, userId, newIdValue, wf.enabled, wf.stop_on_reply, ts, ts]);
      exec(
        `INSERT INTO automation_steps (id, workflow_id, step_number, delay_days, subject, body, created_at)
         SELECT lower(hex(randomblob(16))), ?, step_number, delay_days, subject, body, ? FROM automation_steps WHERE workflow_id = ?`,
        [wfId, ts, wf.id],
      );
    }
  });
  audit(userId, "campaign.duplicated", "campaign", newIdValue, { from: id });
  return getCampaign(userId, newIdValue);
}

// Only campaigns that are not in progress may be deleted. Drafts/jobs are removed by cascade.
export function deleteCampaign(userId: string, id: string): void {
  const row = getCampaignRow(userId, id);
  if (!["draft", "cancelled", "completed", "failed"].includes(row.status)) {
    throw conflict("Only draft, failed, cancelled or completed campaigns can be deleted. Cancel it first.");
  }
  exec("DELETE FROM campaigns WHERE id = ? AND user_id = ?", [id, userId]);
  audit(userId, "campaign.deleted", "campaign", id);
}

export const SaveAsTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(TEMPLATE_CATEGORIES).default("General"),
});

// Save this campaign's subject and body as a new reusable template.
export function saveCampaignAsTemplate(userId: string, id: string, input: z.infer<typeof SaveAsTemplateSchema>) {
  const row = getCampaignRow(userId, id);
  if (!row.subject_template.trim() || !row.body_template.trim()) throw badRequest("The campaign has no message to save yet.");
  return createTemplate(userId, { name: input.name, category: input.category, subject: row.subject_template, body: row.body_template, description: `Saved from campaign “${row.name}”` });
}

/** Campaign-level timeline from the audit log + job events. */
// Timeline for the campaign page, read from the audit log.
export function campaignActivity(userId: string, id: string) {
  getCampaignRow(userId, id);
  return many<Record<string, unknown>>(
    "SELECT action, metadata, created_at AS createdAt FROM audit_logs WHERE user_id = ? AND entity_type = 'campaign' AND entity_id = ? ORDER BY created_at DESC LIMIT 100",
    [userId, id],
  ).map((r) => ({ ...r, metadata: parseJson(r.metadata, {}) }));
}
