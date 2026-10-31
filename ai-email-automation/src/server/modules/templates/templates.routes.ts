/** templates.routes.ts — Template library endpoints (CRUD, duplicate, AI generation). */
import { z } from "zod";
import type { Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import { TEMPLATE_CATEGORIES } from "../../../shared/constants";
import { TONES } from "../../../shared/personalization";
import { getAIEngine } from "../../ai/ai.service";
import { AIError } from "../../ai/engine";
import { AppError } from "../../lib/errors";
import * as templates from "./templates.service";

export function registerTemplateRoutes(r: Router): void {
  const aiLimit = rateLimit("ai", 120, 60 * 60 * 1000);
  // List built-in + own templates (optional search and category filters).
  r.get("/api/templates", (ctx) => {
    const q = ctx.parseQuery(z.object({ search: z.string().max(200).optional(), category: z.string().max(60).optional() }));
    return templates.listTemplates(ctx.requireUser().id, q);
  });
  r.post("/api/templates", (ctx) => templates.createTemplate(ctx.requireUser().id, ctx.parse(templates.TemplateInputSchema)));
  r.post(
    "/api/templates/generate",
    async (ctx) => {
      const body = ctx.parse(z.object({ description: z.string().trim().min(5).max(1000), category: z.enum(TEMPLATE_CATEGORIES), tone: z.enum(TONES).default("professional") }));
      const engine = getAIEngine();
      try {
        const t = await engine.generateTemplate(body);
        return { ...t, category: body.category, simulated: engine.simulated, engine: engine.label };
      } catch (err) {
        if (err instanceof AIError) throw new AppError(502, "AI_ERROR", err.message);
        throw err;
      }
    },
    { rateLimit: aiLimit },
  );
  // Read/update/duplicate/delete. Built-in templates can be read and duplicated, but
  // updating or deleting them returns 403 (they are shared by every user).
  r.get("/api/templates/:id", (ctx) => templates.getTemplate(ctx.requireUser().id, ctx.params.id));
  r.put("/api/templates/:id", (ctx) => templates.updateTemplate(ctx.requireUser().id, ctx.params.id, ctx.parse(templates.TemplateInputSchema)));
  r.post("/api/templates/:id/duplicate", (ctx) => templates.duplicateTemplate(ctx.requireUser().id, ctx.params.id));
  r.delete("/api/templates/:id", (ctx) => {
    templates.deleteTemplate(ctx.requireUser().id, ctx.params.id);
    return { ok: true };
  });
}
