/**
 * review.service.ts — Recipient-by-recipient review and approval.
 *
 * APPROVAL RULES (all enforced here on the server):
 *  - Only the CURRENT version of a draft can be approved.
 *  - A draft with blocking quality errors cannot be approved. Quality is
 *    re-checked at approval time (a contact may have unsubscribed meanwhile).
 *  - Editing, regenerating or reverting creates a new version whose approval is
 *    reset to "pending" — a changed message always needs approval again.
 *  - If the campaign was already "approved", any change sends it back to
 *    "awaiting_review" so it cannot be queued with unreviewed content.
 *  - The approval flag is never accepted from the browser; the browser can only
 *    call the approve endpoint, which runs these checks.
 */
import { z } from "zod";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { nowIso } from "../../lib/ids";
import { hasBlocking, type QualityIssue } from "../../../shared/quality";
import { audit } from "../audit/audit.service";
import type { ContactRow } from "../contacts/contacts.service";
import { getCampaign, getCampaignRow, personalizationOf, transition, type CampaignRow } from "./campaigns.service";
import { buildDraft, campaignSteps, evaluate, generationContext, insertDraftVersion, type DraftRow, type StepContent } from "./drafts";

const REVIEWABLE = ["awaiting_review", "approved"];

interface DraftContext {
  draft: DraftRow;
  campaign: CampaignRow;
  contact: ContactRow;
  step: StepContent;
}

/** Load a draft and verify it belongs to the user (via its campaign). */
function loadDraft(userId: string, draftId: string): DraftContext {
  const draft = one<DraftRow>(
    "SELECT d.* FROM email_drafts d JOIN campaigns c ON c.id = d.campaign_id WHERE d.id = ? AND c.user_id = ?",
    [draftId, userId],
  );
  if (!draft) throw notFound("Draft");
  const campaign = getCampaignRow(userId, draft.campaign_id);
  const contact = one<ContactRow>(
    "SELECT c.* FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id WHERE r.id = ?",
    [draft.recipient_id],
  )!;
  const step = campaignSteps(campaign).find((s) => s.stepNumber === draft.step_number) ?? {
    stepNumber: draft.step_number,
    subject: draft.original_subject,
    body: draft.original_body,
  };
  return { draft, campaign, contact, step };
}

function requireReviewable(campaign: CampaignRow) {
  if (!REVIEWABLE.includes(campaign.status)) {
    throw conflict("Drafts can only be changed while the campaign is awaiting review or approved (not after it was queued).");
  }
}

/** Any content change on an approved campaign sends it back to review. */
function reopenReview(userId: string, campaign: CampaignRow) {
  if (campaign.status === "approved") transition(userId, campaign.id, "awaiting_review");
}

function toDto(d: DraftRow & Record<string, unknown>) {
  const versions = one<{ n: number }>("SELECT COUNT(*) AS n FROM email_drafts WHERE recipient_id = ? AND step_number = ?", [d.recipient_id, d.step_number])?.n ?? 1;
  return {
    id: d.id,
    recipientId: d.recipient_id,
    stepNumber: d.step_number,
    version: d.version,
    versionCount: versions,
    subject: d.subject,
    body: d.body,
    originalSubject: d.original_subject,
    originalBody: d.original_body,
    summary: d.personalization_summary,
    fieldsUsed: parseJson<string[]>(d.fields_used, []),
    warnings: parseJson<QualityIssue[]>(d.warnings, []),
    hasBlockingIssues: Boolean(d.has_blocking_issues),
    generatedBy: d.generated_by,
    isSimulatedAi: Boolean(d.is_simulated_ai),
    approvalStatus: d.approval_status,
    approvedAt: d.approved_at,
    createdAt: d.created_at,
    contact: {
      id: d.contact_id as string,
      email: d.contact_email as string,
      firstName: d.contact_first_name as string,
      lastName: d.contact_last_name as string,
      company: d.contact_company as string,
      jobTitle: d.contact_job_title as string,
    },
  };
}
export type DraftDto = ReturnType<typeof toDto>;

const DRAFT_SELECT = `SELECT d.*, c.id AS contact_id, c.email AS contact_email, c.first_name AS contact_first_name, c.last_name AS contact_last_name,
         c.company AS contact_company, c.job_title AS contact_job_title
    FROM email_drafts d JOIN campaign_recipients r ON r.id = d.recipient_id JOIN contacts c ON c.id = r.contact_id`;

export function listDrafts(userId: string, campaignId: string, step = 0): DraftDto[] {
  getCampaignRow(userId, campaignId);
  return many<DraftRow & Record<string, unknown>>(
    `${DRAFT_SELECT} WHERE d.campaign_id = ? AND d.is_current = 1 AND d.step_number = ? ORDER BY c.email`,
    [campaignId, step],
  ).map(toDto);
}

export function getDraft(userId: string, draftId: string): DraftDto {
  loadDraft(userId, draftId);
  return toDto(one<DraftRow & Record<string, unknown>>(`${DRAFT_SELECT} WHERE d.id = ?`, [draftId])!);
}

export function draftVersions(userId: string, draftId: string) {
  const { draft } = loadDraft(userId, draftId);
  return many<DraftRow>("SELECT * FROM email_drafts WHERE recipient_id = ? AND step_number = ? ORDER BY version DESC", [draft.recipient_id, draft.step_number]).map((v) => ({
    id: v.id,
    version: v.version,
    isCurrent: Boolean(v.is_current),
    subject: v.subject,
    body: v.body,
    generatedBy: v.generated_by,
    createdAt: v.created_at,
  }));
}

function currentOnly(d: DraftRow) {
  if (!d.is_current) throw conflict("This is an older version. Open the current version to make changes.");
}

export const EditDraftSchema = z.object({
  subject: z.string().trim().max(250),
  body: z.string().trim().max(20000),
});

export function editDraft(userId: string, draftId: string, input: z.infer<typeof EditDraftSchema>): DraftDto {
  const { draft, campaign, contact, step } = loadDraft(userId, draftId);
  requireReviewable(campaign);
  currentOnly(draft);
  const ctx = generationContext(userId, campaign, personalizationOf(campaign));
  const missing = parseJson<QualityIssue[]>(draft.warnings, []).filter((w) => w.code === "missing_data").map((w) => w.message);
  const issues = evaluate(ctx, contact, step, input.subject, input.body, false, missing);
  const id = tx(() => {
    reopenReview(userId, campaign);
    return insertDraftVersion(campaign.id, draft.recipient_id, draft.step_number, {
      subject: input.subject,
      body: input.body,
      originalSubject: draft.original_subject,
      originalBody: draft.original_body,
      summary: "Edited by you.",
      fieldsUsed: parseJson(draft.fields_used, []),
      issues,
      generatedBy: "manual-edit",
      simulated: false,
    });
  });
  audit(userId, "draft.edited", "campaign", campaign.id, { draftId: id });
  return getDraft(userId, id);
}

export async function regenerateDraft(userId: string, draftId: string, instruction = ""): Promise<DraftDto> {
  const { draft, campaign, contact, step } = loadDraft(userId, draftId);
  requireReviewable(campaign);
  currentOnly(draft);
  const ctx = generationContext(userId, campaign, personalizationOf(campaign));
  const built = await buildDraft(ctx, contact, step, instruction.slice(0, 500));
  // Re-check state after the (slow) AI call — the campaign may have moved on.
  requireReviewable(getCampaignRow(userId, campaign.id));
  const id = tx(() => {
    reopenReview(userId, getCampaignRow(userId, campaign.id));
    return insertDraftVersion(campaign.id, draft.recipient_id, draft.step_number, built);
  });
  audit(userId, "draft.regenerated", "campaign", campaign.id, { draftId: id });
  return getDraft(userId, id);
}

/** "Return to the previous version": copies the previous version as a new, unapproved version. */
export function revertDraft(userId: string, draftId: string): DraftDto {
  const { draft, campaign, contact, step } = loadDraft(userId, draftId);
  requireReviewable(campaign);
  currentOnly(draft);
  const previous = one<DraftRow>(
    "SELECT * FROM email_drafts WHERE recipient_id = ? AND step_number = ? AND version < ? ORDER BY version DESC LIMIT 1",
    [draft.recipient_id, draft.step_number, draft.version],
  );
  if (!previous) throw badRequest("There is no previous version of this draft.");
  const ctx = generationContext(userId, campaign, personalizationOf(campaign));
  const missing = parseJson<QualityIssue[]>(previous.warnings, []).filter((w) => w.code === "missing_data").map((w) => w.message);
  const issues = evaluate(ctx, contact, step, previous.subject, previous.body, previous.generated_by !== "manual-edit", missing);
  const id = tx(() => {
    reopenReview(userId, campaign);
    return insertDraftVersion(campaign.id, draft.recipient_id, draft.step_number, {
      subject: previous.subject,
      body: previous.body,
      originalSubject: previous.original_subject,
      originalBody: previous.original_body,
      summary: `Restored version ${previous.version}. ${previous.personalization_summary}`.trim(),
      fieldsUsed: parseJson(previous.fields_used, []),
      issues,
      generatedBy: previous.generated_by,
      simulated: Boolean(previous.is_simulated_ai),
    });
  });
  audit(userId, "draft.reverted", "campaign", campaign.id, { draftId: id, toVersion: previous.version });
  return getDraft(userId, id);
}

/** Re-check quality now and persist the result. Returns the fresh issues. */
function recheck(userId: string, c: DraftContext): QualityIssue[] {
  const ctx = generationContext(userId, c.campaign, personalizationOf(c.campaign));
  const missing = parseJson<QualityIssue[]>(c.draft.warnings, []).filter((w) => w.code === "missing_data" || w.code === "ai_failed");
  const issues = [
    ...missing.filter((m) => m.code === "ai_failed"),
    ...evaluate(ctx, c.contact, c.step, c.draft.subject, c.draft.body, !["manual-edit", "merge-only"].includes(c.draft.generated_by), missing.filter((m) => m.code === "missing_data").map((m) => m.message)),
  ];
  exec("UPDATE email_drafts SET warnings = ?, has_blocking_issues = ? WHERE id = ?", [JSON.stringify(issues), hasBlocking(issues), c.draft.id]);
  return issues;
}

export function approveDraft(userId: string, draftId: string): DraftDto {
  const c = loadDraft(userId, draftId);
  requireReviewable(c.campaign);
  currentOnly(c.draft);
  const issues = recheck(userId, c);
  if (hasBlocking(issues)) {
    throw conflict("This draft has problems that must be fixed before it can be approved.", { issues: issues.filter((i) => i.severity === "error") });
  }
  exec("UPDATE email_drafts SET approval_status = 'approved', approved_at = ? WHERE id = ? AND is_current = 1", [nowIso(), draftId]);
  if (c.draft.step_number === 0) exec("UPDATE campaign_recipients SET status = 'active' WHERE id = ? AND status = 'skipped'", [c.draft.recipient_id]);
  audit(userId, "draft.approved", "campaign", c.campaign.id, { draftId });
  return getDraft(userId, draftId);
}

/** Withdraw approval (back to pending). */
export function unapproveDraft(userId: string, draftId: string): DraftDto {
  const c = loadDraft(userId, draftId);
  requireReviewable(c.campaign);
  currentOnly(c.draft);
  tx(() => {
    exec("UPDATE email_drafts SET approval_status = 'pending', approved_at = NULL WHERE id = ?", [draftId]);
    reopenReview(userId, c.campaign);
  });
  return getDraft(userId, draftId);
}

/** Skip a recipient: their emails will not be queued. Skipping step 0 skips the whole recipient. */
export function skipDraft(userId: string, draftId: string): DraftDto {
  const c = loadDraft(userId, draftId);
  requireReviewable(c.campaign);
  currentOnly(c.draft);
  tx(() => {
    exec("UPDATE email_drafts SET approval_status = 'skipped', approved_at = NULL WHERE id = ?", [draftId]);
    if (c.draft.step_number === 0) {
      exec("UPDATE campaign_recipients SET status = 'skipped' WHERE id = ?", [c.draft.recipient_id]);
      exec("UPDATE email_drafts SET approval_status = 'skipped', approved_at = NULL WHERE recipient_id = ? AND is_current = 1", [c.draft.recipient_id]);
    }
  });
  audit(userId, "draft.skipped", "campaign", c.campaign.id, { draftId });
  return getDraft(userId, draftId);
}

export function unskipDraft(userId: string, draftId: string): DraftDto {
  const c = loadDraft(userId, draftId);
  requireReviewable(c.campaign);
  tx(() => {
    exec("UPDATE email_drafts SET approval_status = 'pending' WHERE id = ?", [draftId]);
    if (c.draft.step_number === 0) {
      exec("UPDATE campaign_recipients SET status = 'active' WHERE id = ?", [c.draft.recipient_id]);
      exec("UPDATE email_drafts SET approval_status = 'pending' WHERE recipient_id = ? AND is_current = 1 AND approval_status = 'skipped'", [c.draft.recipient_id]);
    }
  });
  return getDraft(userId, draftId);
}

/**
 * Bulk approval: approves every pending current draft (optionally one step)
 * that passes the quality check. Drafts with errors stay pending and are listed.
 */
export function bulkApprove(userId: string, campaignId: string, step: number | "all") {
  const campaign = getCampaignRow(userId, campaignId);
  requireReviewable(campaign);
  const drafts = many<DraftRow>(
    `SELECT d.* FROM email_drafts d WHERE d.campaign_id = ? AND d.is_current = 1 AND d.approval_status = 'pending' ${step === "all" ? "" : "AND d.step_number = ?"}`,
    step === "all" ? [campaignId] : [campaignId, step],
  );
  let approved = 0;
  const blocked: { draftId: string; email: string; issues: QualityIssue[] }[] = [];
  for (const d of drafts) {
    const c = loadDraft(userId, d.id);
    const issues = recheck(userId, c);
    if (hasBlocking(issues)) {
      blocked.push({ draftId: d.id, email: c.contact.email, issues: issues.filter((i) => i.severity === "error") });
      continue;
    }
    exec("UPDATE email_drafts SET approval_status = 'approved', approved_at = ? WHERE id = ?", [nowIso(), d.id]);
    approved++;
  }
  audit(userId, "drafts.bulk_approved", "campaign", campaignId, { approved, blocked: blocked.length, step });
  return { approved, blocked };
}

/**
 * Approve the campaign as a whole. Requires at least one approved initial
 * email; every approved draft is re-validated. Unapproved drafts simply stay
 * out of the queue.
 */
export function approveCampaign(userId: string, campaignId: string) {
  const campaign = getCampaignRow(userId, campaignId);
  if (campaign.status !== "awaiting_review") throw conflict("Only a campaign that is awaiting review can be approved.");
  const approved = many<DraftRow>("SELECT * FROM email_drafts WHERE campaign_id = ? AND is_current = 1 AND approval_status = 'approved'", [campaignId]);
  if (!approved.some((d) => d.step_number === 0)) throw badRequest("Approve at least one recipient's email first.");
  const problems: string[] = [];
  for (const d of approved) {
    const c = loadDraft(userId, d.id);
    if (hasBlocking(recheck(userId, c))) {
      exec("UPDATE email_drafts SET approval_status = 'pending', approved_at = NULL WHERE id = ?", [d.id]);
      problems.push(c.contact.email);
    }
  }
  if (problems.length) {
    throw conflict(`Some approved drafts no longer pass the quality check and were returned to review: ${problems.slice(0, 5).join(", ")}${problems.length > 5 ? "…" : ""}`);
  }
  transition(userId, campaignId, "approved");
  return getCampaign(userId, campaignId);
}

/** Navigator summary for the review screen. */
export function reviewSummary(userId: string, campaignId: string) {
  getCampaignRow(userId, campaignId);
  const rows = many<{ step_number: number; approval_status: string; has_blocking_issues: number; n: number }>(
    `SELECT step_number, approval_status, has_blocking_issues, COUNT(*) AS n FROM email_drafts
      WHERE campaign_id = ? AND is_current = 1 GROUP BY step_number, approval_status, has_blocking_issues`,
    [campaignId],
  );
  const steps = [...new Set(rows.map((r) => r.step_number))].sort((a, b) => a - b);
  return steps.map((step) => {
    const sr = rows.filter((r) => r.step_number === step);
    const sum = (f: (r: (typeof rows)[number]) => boolean) => sr.filter(f).reduce((a, r) => a + r.n, 0);
    return {
      step,
      total: sum(() => true),
      approved: sum((r) => r.approval_status === "approved"),
      pending: sum((r) => r.approval_status === "pending"),
      skipped: sum((r) => r.approval_status === "skipped"),
      invalid: sum((r) => r.has_blocking_issues === 1 && r.approval_status !== "skipped"),
    };
  });
}

