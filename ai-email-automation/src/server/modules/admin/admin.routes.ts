/**
 * admin.routes.ts — HTTP endpoints for the admin dashboard.
 *
 * Every route passes `{ admin: true }`: the router checks the signed-in user's
 * role (loaded from the database with the session) and answers 403 for anyone
 * who is not an admin, BEFORE the handler runs. Nothing here trusts a role sent
 * by the browser.
 */
import { z } from "zod";
import type { Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import { aiStatus, AI_DEFAULT_MODELS, saveAISettings } from "../../ai/ai.service";
import { listUsers, overview, OverviewQuery, systemHealth, updateUser, UpdateUserSchema, UsersQuery } from "./admin.service";

export function registerAdminRoutes(r: Router): void {
  r.get("/api/admin/overview", (ctx) => overview(ctx.parseQuery(OverviewQuery)), { admin: true });
  r.get("/api/admin/health", () => systemHealth(), { admin: true });
  r.get("/api/admin/users", (ctx) => listUsers(ctx.parseQuery(UsersQuery)), { admin: true });
  r.patch(
    "/api/admin/users/:id",
    (ctx) => updateUser(ctx.requireUser().id, ctx.params.id, ctx.parse(UpdateUserSchema), ctx.ip),
    { admin: true },
  );

  // AI writing settings. The key is tested before saving and never returned.
  r.get("/api/admin/ai", () => ({ ...aiStatus(), defaultModels: AI_DEFAULT_MODELS }), { admin: true });
  r.put(
    "/api/admin/ai",
    (ctx) =>
      saveAISettings(
        ctx.parse(
          z.object({
            provider: z.enum(["basic", "gemini", "openai", "anthropic"]),
            apiKey: z.string().max(500).optional(),
            model: z.string().trim().max(100).regex(/^[\w.:\/-]*$/, "Model name has unexpected characters.").optional(),
            baseUrl: z.union([z.literal(""), z.string().trim().url().max(300)]).optional(),
          }),
        ),
      ),
    { admin: true, rateLimit: rateLimit("ai-settings", 20, 15 * 60 * 1000) },
  );
}
