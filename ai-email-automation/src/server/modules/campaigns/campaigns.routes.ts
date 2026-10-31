/**
 * campaigns.routes.ts — Campaign, draft-review, sending and AI-tool endpoints.
 *
 * Note what is NOT here: there is no endpoint that accepts a raw campaign
 * status or a raw approval flag. Each action (generate, approve, send, pause…)
 * is its own endpoint that runs the server-side rules for that action.
 */
import { z } from "zod";
import type { Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import { AppError } from "../../lib/errors";
import { getAIEngine, aiStatus } from "../../ai/ai.service";
import { AIError } from "../../ai/engine";
import { TRANSFORM_OPERATIONS } from "../../ai/schemas";
import { STANDARD_FIELDS } from "../../../shared/merge-fields";
import { TONES } from "../../../shared/personalization";
import { customFieldKeys } from "../contacts/contacts.service";
import { listWorkflows, saveWorkflow, simulateReply, WorkflowSchema, getWorkflowForCampaign } from "../automation/followups.service";
import * as campaigns from "./campaigns.service";
import * as generation from "./generation.service";
import * as review from "./review.service";
import * as sending from "./sending.service";

const Ids = z.object({ ids: z.array(z.string().max(64)).min(1).max(5000) });

/** Convert AI failures into a clear 502 instead of a generic 500. */
async function ai<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AIError) throw new AppError(502, "AI_ERROR", err.message);
    throw err;
  }
}

export function registerCampaignRoutes(r: Router): void {
  const aiLimit = rateLimit("ai", 300, 60 * 60 * 1000);
  const uid = (ctx: { requireUser(): { id: string } }) => ctx.requireUser().id;

  // --- Campaign records ----------------------------------------------------------
  r.get("/api/campaigns", (ctx) => campaigns.listCampaigns(uid(ctx), ctx.parseQuery(campaigns.ListCampaignsQuery)));
  r.post("/api/campaigns", (ctx) =>
    campaigns.createCampaign(uid(ctx), ctx.parse(z.object({ name: z.string().trim().min(1).max(150), templateId: z.string().max(64).nullable().optional() }))),
  );
  r.get("/api/campaigns/:id", (ctx) => campaigns.getCampaign(uid(ctx), ctx.params.id));
  r.patch("/api/campaigns/:id", (ctx) => campaigns.updateCampaign(uid(ctx), ctx.params.id, ctx.parse(campaigns.CampaignUpdateSchema)));
  r.delete("/api/campaigns/:id", (ctx) => {
    campaigns.deleteCampaign(uid(ctx), ctx.params.id);
    return { ok: true };
  });
  r.get("/api/campaigns/:id/recipients", (ctx) => campaigns.listRecipients(uid(ctx), ctx.params.id));
  r.put("/api/campaigns/:id/recipients", (ctx) =>
    campaigns.setRecipients(uid(ctx), ctx.params.id, ctx.parse(z.object({ contactIds: z.array(z.string().max(64)).max(5000) })).contactIds),
  );

  // Natural-language brief → structured config. Returns a PROPOSAL; nothing is saved
  // until the user reviews it and PATCHes the campaign.
  r.post(
    "/api/campaigns/:id/interpret",
    (ctx) =>
      ai(async () => {
        const userId = uid(ctx);
        const row = campaigns.getCampaignRow(userId, ctx.params.id);
        const { instructions } = ctx.parse(z.object({ instructions: z.string().trim().min(3).max(3000) }));
        const engine = getAIEngine();
        const result = await engine.interpretCampaign({
          instructions,
          availableFields: [...STANDARD_FIELDS, ...customFieldKeys(userId)],
          current: campaigns.personalizationOf(row),
        });
        return { ...result, simulated: engine.simulated, engine: engine.label };
      }),
    { rateLimit: aiLimit },
  );

  // Starts generation in the background and returns immediately with status "generating";
  // the browser polls GET /api/campaigns/:id for progress.
  r.post("/api/campaigns/:id/generate", (ctx) => {
    generation.startGeneration(uid(ctx), ctx.params.id);
    return campaigns.getCampaign(uid(ctx), ctx.params.id);
  }, { rateLimit: aiLimit });
  r.post("/api/campaigns/:id/back-to-edit", (ctx) => campaigns.backToEditing(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/reset", (ctx) => generation.resetFailedCampaign(uid(ctx), ctx.params.id));

  // ---- Review ----
  r.get("/api/campaigns/:id/drafts", (ctx) => {
    const { step } = ctx.parseQuery(z.object({ step: z.coerce.number().int().min(0).max(5).default(0) }));
    return review.listDrafts(uid(ctx), ctx.params.id, step);
  });
  r.get("/api/campaigns/:id/review-summary", (ctx) => review.reviewSummary(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/drafts/bulk-approve", (ctx) => {
    const { step } = ctx.parse(z.object({ step: z.union([z.number().int().min(0).max(5), z.literal("all")]).default(0) }));
    return review.bulkApprove(uid(ctx), ctx.params.id, step);
  });
  r.post("/api/campaigns/:id/approve", (ctx) => review.approveCampaign(uid(ctx), ctx.params.id));

  // Single-draft actions. Each one loads the draft through its campaign and checks the
  // campaign belongs to the user, so draft ids from other accounts return 404.
  r.get("/api/drafts/:id", (ctx) => review.getDraft(uid(ctx), ctx.params.id));
  r.get("/api/drafts/:id/versions", (ctx) => review.draftVersions(uid(ctx), ctx.params.id));
  r.put("/api/drafts/:id", (ctx) => review.editDraft(uid(ctx), ctx.params.id, ctx.parse(review.EditDraftSchema)));
  r.post("/api/drafts/:id/approve", (ctx) => review.approveDraft(uid(ctx), ctx.params.id));
  r.post("/api/drafts/:id/unapprove", (ctx) => review.unapproveDraft(uid(ctx), ctx.params.id));
  r.post("/api/drafts/:id/skip", (ctx) => review.skipDraft(uid(ctx), ctx.params.id));
  r.post("/api/drafts/:id/unskip", (ctx) => review.unskipDraft(uid(ctx), ctx.params.id));
  r.post("/api/drafts/:id/revert", (ctx) => review.revertDraft(uid(ctx), ctx.params.id));
  r.post(
    "/api/drafts/:id/regenerate",
    (ctx) => review.regenerateDraft(uid(ctx), ctx.params.id, ctx.parse(z.object({ instruction: z.string().max(500).default("") })).instruction),
    { rateLimit: aiLimit },
  );

  // ---- Sending ----
  // --- Sending: the only way emails enter the queue --------------------------------
  // /send requires an APPROVED campaign and `confirm: true`; see sending.service.ts.
  r.post("/api/campaigns/:id/send", (ctx) => sending.queueCampaign(uid(ctx), ctx.params.id, ctx.parse(sending.SendSchema), ctx.ip));
  r.post("/api/campaigns/:id/pause", (ctx) => sending.pauseCampaign(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/resume", (ctx) => sending.resumeCampaign(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/cancel", (ctx) => sending.cancelCampaign(uid(ctx), ctx.params.id));
  r.get("/api/campaigns/:id/jobs", (ctx) => sending.listJobs(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/jobs/cancel", (ctx) => sending.cancelJobs(uid(ctx), ctx.params.id, ctx.parse(Ids).ids));
  r.post("/api/campaigns/:id/jobs/retry", (ctx) => sending.retryJobs(uid(ctx), ctx.params.id, ctx.parse(Ids).ids));
  r.get("/api/campaigns/:id/outbox", (ctx) => sending.mockOutbox(uid(ctx), ctx.params.id));
  r.get("/api/campaigns/:id/activity", (ctx) => campaigns.campaignActivity(uid(ctx), ctx.params.id));

  // --- Copies --------------------------------------------------------------------
  r.post("/api/campaigns/:id/duplicate", (ctx) => campaigns.duplicateCampaign(uid(ctx), ctx.params.id));
  r.post("/api/campaigns/:id/save-as-template", (ctx) => campaigns.saveCampaignAsTemplate(uid(ctx), ctx.params.id, ctx.parse(campaigns.SaveAsTemplateSchema)));

  // ---- Follow-up automation ----
  // --- Follow-up automation -------------------------------------------------------
  r.get("/api/campaigns/:id/workflow", (ctx) => {
    campaigns.getCampaignRow(uid(ctx), ctx.params.id);
    return getWorkflowForCampaign(ctx.params.id);
  });
  r.put("/api/campaigns/:id/workflow", (ctx) => saveWorkflow(uid(ctx), ctx.params.id, ctx.parse(WorkflowSchema)));
  r.post("/api/campaigns/:id/simulate-reply", (ctx) => {
    simulateReply(uid(ctx), ctx.params.id, ctx.parse(z.object({ contactId: z.string().max(64) })).contactId);
    return { ok: true, note: "Simulated reply stored in the mock mailbox. The worker will detect it within ~15 seconds." };
  });
  r.get("/api/automations", (ctx) => listWorkflows(uid(ctx)));

  // ---- AI composer tools ----
  // --- AI tools used by the composer ---------------------------------------------
  // Every response includes `simulated` so the UI can label rule-based (mock) output.
  r.get("/api/ai/status", () => aiStatus());
  r.post(
    "/api/ai/transform",
    (ctx) =>
      ai(async () => {
        const body = ctx.parse(z.object({ operation: z.enum(TRANSFORM_OPERATIONS), text: z.string().trim().min(1).max(20000), tone: z.enum(TONES).optional(), kind: z.enum(["subject", "body"]).default("body") }));
        const engine = getAIEngine();
        return { ...(await engine.transform(body)), simulated: engine.simulated };
      }),
    { rateLimit: aiLimit },
  );
  r.post(
    "/api/ai/subjects",
    (ctx) =>
      ai(async () => {
        const body = ctx.parse(z.object({ body: z.string().max(20000).default(""), currentSubject: z.string().max(250).default(""), objective: z.string().max(500).default("") }));
        const engine = getAIEngine();
        return { ...(await engine.suggestSubjects(body)), simulated: engine.simulated };
      }),
    { rateLimit: aiLimit },
  );
}
