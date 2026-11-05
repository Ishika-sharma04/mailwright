/**
 * drafts.ts — Building and storing one personalised draft.
 *
 * Used by both bulk generation (generation.service.ts) and single-draft
 * actions (review.service.ts: regenerate / edit / revert). Each change creates
 * a NEW version row and flips `is_current`, so history is never lost.
 *
 * PIPELINE for one recipient + step:
 *   template ──renderTemplate()──▶ "original" (merge fields filled)
 *            ──AI engine──────────▶ personalised subject/body
 *            ──renderTemplate()───▶ fill any placeholders the AI kept
 *            ──checkDraft()───────▶ warnings / blocking errors
 *            ──insertDraftVersion()
 */
import { exec, many, one, parseJson, tx } from "../../db/database";
import { newId, nowIso } from "../../lib/ids";
import { logger } from "../../lib/logger";
import { contactMergeData, renderTemplate } from "../../../shared/merge-fields";
import { hasBlocking, type QualityIssue } from "../../../shared/quality";
import type { PersonalizationConfig } from "../../../shared/personalization";
import { getAIEngine } from "../../ai/ai.service";
import { AIError } from "../../ai/engine";
import type { ContactRow } from "../contacts/contacts.service";
import { checkDraft } from "./quality";
import type { CampaignRow } from "./campaigns.service";

export interface DraftRow {
  id: string;
  campaign_id: string;
  recipient_id: string;
  step_number: number;
  version: number;
  is_current: number;
  subject: string;
  body: string;
  original_subject: string;
  original_body: string;
  personalization_summary: string;
  fields_used: string;
  warnings: string;
  has_blocking_issues: number;
  generated_by: string;
  is_simulated_ai: number;
  approval_status: "pending" | "approved" | "skipped";
  approved_at: string | null;
  created_at: string;
}

export interface StepContent {
  stepNumber: number;
  subject: string;
  body: string;
}

export interface GenerationContext {
  userId: string;
  campaign: CampaignRow;
  config: PersonalizationConfig;
  senderName: string;
  hasPostalAddress: boolean;
}

export function generationContext(userId: string, campaign: CampaignRow, config: PersonalizationConfig): GenerationContext {
  const sender = campaign.sender_account_id
    ? one<{ display_name: string }>("SELECT display_name FROM sender_accounts WHERE id = ? AND user_id = ?", [campaign.sender_account_id, userId])
    : undefined;
  const user = one<{ name: string }>("SELECT name FROM users WHERE id = ?", [userId]);
  const settings = one<{ postal_address: string }>("SELECT postal_address FROM user_settings WHERE user_id = ?", [userId]);
  return {
    userId,
    campaign,
    config,
    // The name the user signed up with; the sender account's display name is only a fallback.
    senderName: user?.name || sender?.display_name || "",
    hasPostalAddress: Boolean(settings?.postal_address.trim()),
  };
}

const customFields = (c: ContactRow) => parseJson<Record<string, string>>(c.custom_fields, {});

/** Re-run the quality checker for a (possibly edited) draft against CURRENT contact state. */
export function evaluate(
  ctx: GenerationContext,
  contact: ContactRow,
  step: StepContent,
  subject: string,
  body: string,
  aiGenerated: boolean,
  missingInfo: string[],
): QualityIssue[] {
  const suppressed = Boolean(one("SELECT 1 FROM suppressions WHERE user_id = ? AND email_normalized = ?", [ctx.userId, contact.email_normalized]));
  const dupCount = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ? AND c.email_normalized = ? AND r.status != 'skipped'`,
    [ctx.campaign.id, contact.email_normalized],
  )?.n ?? 0;
  const sourceText = [
    step.subject,
    step.body,
    ctx.campaign.instructions,
    ctx.config.callToAction,
    ctx.config.extraInstructions,
    contact.first_name, contact.last_name, contact.company, contact.job_title, contact.industry, contact.website, contact.notes,
    ...Object.values(customFields(contact)),
    ...Object.values(ctx.config.fixedValues),
    ...Object.values(ctx.config.recipientValues[contact.id] ?? {}),
  ].join("\n");
  return checkDraft({
    subject,
    body,
    stepNumber: step.stepNumber,
    recipientEmail: contact.email,
    contactStatus: contact.status,
    suppressed,
    duplicateInCampaign: dupCount > 1,
    config: ctx.config,
    sourceText,
    aiGenerated,
    missingInfo,
    hasPostalAddress: ctx.hasPostalAddress,
  });
}

export interface BuiltDraft {
  subject: string;
  body: string;
  originalSubject: string;
  originalBody: string;
  summary: string;
  fieldsUsed: string[];
  issues: QualityIssue[];
  generatedBy: string;
  simulated: boolean;
}

/** Produce a personalised draft for one contact. Never throws for AI failures. */
export async function buildDraft(ctx: GenerationContext, contact: ContactRow, step: StepContent, extraInstruction = ""): Promise<BuiltDraft> {
  // Contact fields, then values typed into the wizard: once for the campaign, then per recipient.
  const data = {
    ...contactMergeData({ ...contact, custom_fields: customFields(contact) }, ctx.senderName),
    ...ctx.config.fixedValues,
    ...ctx.config.recipientValues[contact.id],
  };
  const original = {
    subject: renderTemplate(step.subject, data),
    body: renderTemplate(step.body, data),
  };

  // Exact templates (terms, amounts): fill the fields and stop — no AI rewriting.
  if (ctx.config.exact) {
    const missingInfo = [...original.subject.missing, ...original.body.missing].map((f) => `No value for {{${f}}}.`);
    return {
      subject: original.subject.output,
      body: original.body.output,
      originalSubject: original.subject.output,
      originalBody: original.body.output,
      summary: "Sent exactly as written, with the details you entered filled in.",
      fieldsUsed: [...new Set([...original.subject.used, ...original.body.used])],
      issues: evaluate(ctx, contact, step, original.subject.output, original.body.output, false, missingInfo),
      generatedBy: "template",
      simulated: false,
    };
  }

  // PRIVACY: send only fields the user allowed; never the email address.
  const recipient: Record<string, string> = {};
  for (const field of new Set(["first_name", ...ctx.config.fields])) {
    if (field === "email" || field === "notes") continue;
    const v = data[field];
    if (v) recipient[field] = v;
  }

  const engine = getAIEngine();
  const config = extraInstruction
    ? { ...ctx.config, extraInstructions: `${ctx.config.extraInstructions}\n${extraInstruction}`.trim() }
    : ctx.config;
  try {
    const result = await engine.personalize({
      baseSubject: original.subject.output,
      baseBody: original.body.output,
      recipient,
      researchNotes: ctx.config.mode === "research" ? contact.notes : "",
      config,
      senderName: ctx.senderName,
      stepNumber: step.stepNumber,
    });
    // If the model kept placeholders such as {{first_name}}, fill them now.
    const subject = renderTemplate(result.subject, data).output;
    const body = renderTemplate(result.body, data).output;
    const missingInfo = [...new Set([...result.missingInfo, ...[...original.subject.missing, ...original.body.missing].map((f) => `No value for {{${f}}}.`)])];
    return {
      subject,
      body,
      originalSubject: original.subject.output,
      originalBody: original.body.output,
      summary: result.summary,
      fieldsUsed: result.fieldsUsed,
      issues: evaluate(ctx, contact, step, subject, body, ctx.config.mode !== "basic", missingInfo),
      generatedBy: engine.id,
      simulated: engine.simulated,
    };
  } catch (err) {
    // Fall back to the merge-only version and say so clearly; nothing is hidden.
    const message = err instanceof AIError ? err.message : "Unexpected error while generating.";
    if (!(err instanceof AIError)) logger.error("Draft generation crashed", { error: (err as Error).message });
    const issues = evaluate(ctx, contact, step, original.subject.output, original.body.output, false, []);
    issues.unshift({ severity: "warning", code: "ai_failed", message: `AI personalization failed (${message}). Showing your template with merge fields filled — regenerate or edit.` });
    return {
      subject: original.subject.output,
      body: original.body.output,
      originalSubject: original.subject.output,
      originalBody: original.body.output,
      summary: "AI generation failed; template with merge fields filled.",
      fieldsUsed: original.body.used,
      issues,
      generatedBy: "merge-only",
      simulated: false,
    };
  }
}

/** Store a new version and make it current (previous versions are kept). */
export function insertDraftVersion(campaignId: string, recipientId: string, stepNumber: number, d: BuiltDraft): string {
  return tx(() => {
    const prev = one<{ v: number }>("SELECT MAX(version) AS v FROM email_drafts WHERE recipient_id = ? AND step_number = ?", [recipientId, stepNumber])?.v ?? 0;
    exec("UPDATE email_drafts SET is_current = 0 WHERE recipient_id = ? AND step_number = ? AND is_current = 1", [recipientId, stepNumber]);
    const id = newId();
    exec(
      `INSERT INTO email_drafts (id, campaign_id, recipient_id, step_number, version, is_current, subject, body, original_subject, original_body,
                                 personalization_summary, fields_used, warnings, has_blocking_issues, generated_by, is_simulated_ai, approval_status, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [id, campaignId, recipientId, stepNumber, prev + 1, d.subject, d.body, d.originalSubject, d.originalBody, d.summary,
        JSON.stringify(d.fieldsUsed), JSON.stringify(d.issues), hasBlocking(d.issues), d.generatedBy, d.simulated, nowIso()],
    );
    return id;
  });
}

/** Steps for a campaign: initial email + enabled follow-up steps. */
export function campaignSteps(campaign: CampaignRow): StepContent[] {
  const steps: StepContent[] = [{ stepNumber: 0, subject: campaign.subject_template, body: campaign.body_template }];
  const followUps = many<{ step_number: number; subject: string; body: string }>(
    `SELECT s.step_number, s.subject, s.body FROM automation_steps s JOIN automation_workflows w ON w.id = s.workflow_id
      WHERE w.campaign_id = ? AND w.enabled = 1 ORDER BY s.step_number`,
    [campaign.id],
  );
  for (const f of followUps) steps.push({ stepNumber: f.step_number, subject: f.subject, body: f.body });
  return steps;
}
