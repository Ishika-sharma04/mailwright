/**
 * generation.service.ts — Generates personalised drafts for a whole campaign.
 *
 * FLOW: POST /api/campaigns/:id/generate → validate inputs → status
 * draft → generating → (background) one draft per recipient per step →
 * status → awaiting_review. The browser polls the campaign for progress.
 *
 * Generation NEVER queues or sends anything. The only way out of
 * "awaiting_review" toward sending is explicit approval by the user.
 *
 * RELIABILITY: generation runs inside the web server process. If the server
 * stops mid-way, `recoverInterruptedGenerations()` (called at startup) marks
 * those campaigns "failed" with an explanation so the user can retry — nothing
 * is left silently stuck in "generating".
 */
import { exec, many, one } from "../../db/database";
import { badRequest, conflict } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { placeholderSyntaxErrors } from "../../../shared/merge-fields";
import { audit } from "../audit/audit.service";
import type { ContactRow } from "../contacts/contacts.service";
import { getCampaign, getCampaignRow, personalizationOf, systemTransition, transition } from "./campaigns.service";
import { buildDraft, campaignSteps, generationContext, insertDraftVersion } from "./drafts";

const CONCURRENCY = 4;

export function startGeneration(userId: string, campaignId: string): { done: Promise<void> } {
  const row = getCampaignRow(userId, campaignId);
  if (row.status !== "draft") throw conflict("Drafts can only be generated for a campaign in Draft status.");
  if (!row.subject_template.trim()) throw badRequest("Add a subject line before generating.");
  if (!row.body_template.trim()) throw badRequest("Write or choose a message before generating.");
  const syntax = [...placeholderSyntaxErrors(row.subject_template), ...placeholderSyntaxErrors(row.body_template)];
  if (syntax.length) throw badRequest(syntax[0]);
  const recipients = one<{ n: number }>("SELECT COUNT(*) AS n FROM campaign_recipients WHERE campaign_id = ? AND status = 'active'", [campaignId])?.n ?? 0;
  if (recipients === 0) throw badRequest("Add at least one recipient before generating.");

  const steps = campaignSteps(row);
  exec("DELETE FROM email_drafts WHERE campaign_id = ?", [campaignId]);
  transition(userId, campaignId, "generating", { generation_total: recipients * steps.length, generation_progress: 0, last_error: null });
  audit(userId, "campaign.generation_started", "campaign", campaignId, { recipients, steps: steps.length });
  const done = runGeneration(userId, campaignId).catch((err) => {
    logger.error("Generation failed", { campaignId, error: (err as Error).message });
    systemTransition(campaignId, ["generating"], "failed", { last_error: "Generation stopped unexpectedly. Please try again." });
  });
  return { done };
}

async function runGeneration(userId: string, campaignId: string): Promise<void> {
  const campaign = getCampaignRow(userId, campaignId);
  const ctx = generationContext(userId, campaign, personalizationOf(campaign));
  const steps = campaignSteps(campaign);
  const recipients = many<ContactRow & { recipient_id: string }>(
    `SELECT c.*, r.id AS recipient_id FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ? AND r.status = 'active' ORDER BY c.email`,
    [campaignId],
  );
  const tasks = recipients.flatMap((contact) => steps.map((step) => ({ contact, step })));
  let failures = 0;
  let index = 0;

  const worker = async () => {
    while (index < tasks.length) {
      const { contact, step } = tasks[index++];
      // Stop early if the user cancelled while we were generating.
      if (one<{ status: string }>("SELECT status FROM campaigns WHERE id = ?", [campaignId])?.status !== "generating") return;
      const draft = await buildDraft(ctx, contact, step);
      if (draft.generatedBy === "merge-only") failures++;
      insertDraftVersion(campaignId, contact.recipient_id, step.stepNumber, draft);
      exec("UPDATE campaigns SET generation_progress = generation_progress + 1 WHERE id = ?", [campaignId]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));

  if (failures === tasks.length && tasks.length > 0) {
    systemTransition(campaignId, ["generating"], "awaiting_review", {
      last_error: "AI personalization failed for every recipient; drafts show your template with merge fields filled. Check the AI configuration or regenerate.",
    });
  } else {
    systemTransition(campaignId, ["generating"], "awaiting_review", {
      last_error: failures ? `AI personalization failed for ${failures} draft(s); those show the template version.` : null,
    });
  }
  audit(userId, "campaign.generation_finished", "campaign", campaignId, { drafts: tasks.length, failures });
}

/** Called at server start: campaigns left in "generating" by a crash become "failed". */
export function recoverInterruptedGenerations(): number {
  const stuck = many<{ id: string }>("SELECT id FROM campaigns WHERE status = 'generating'");
  for (const c of stuck) {
    systemTransition(c.id, ["generating"], "failed", { last_error: "Draft generation was interrupted (the server stopped). Return to draft and generate again." });
  }
  return stuck.length;
}

/** Retry after failure: failed → draft. */
export function resetFailedCampaign(userId: string, campaignId: string) {
  transition(userId, campaignId, "draft", { last_error: null });
  return getCampaign(userId, campaignId);
}
