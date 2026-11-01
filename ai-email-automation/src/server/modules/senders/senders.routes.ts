/**
 * senders.routes.ts — Sender account management and OAuth callbacks.
 * The OAuth callback is the only GET that changes data; it is protected by the
 * single-use `state` value created for the signed-in user.
 */
import { z } from "zod";
import { RawResponse, type Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import { logger } from "../../lib/logger";
import { completeOAuth, startOAuth } from "../../email/oauth";
import * as senders from "./senders.service";

export function registerSenderRoutes(r: Router): void {
  // The user's sender accounts (tokens are never included) plus which providers this server has configured.
  r.get("/api/senders", (ctx) => ({ accounts: senders.listSenders(ctx.requireUser().id), providers: senders.providerOverview() }));
  // Add an extra simulated sender (useful to test per-sender daily limits).
  r.post("/api/senders/mock", (ctx) => {
    const user = ctx.requireUser();
    const b = ctx.parse(z.object({ email: z.string().trim().email().max(254), displayName: z.string().trim().max(100).default("") }));
    return senders.addMockSender(user.id, b.email, b.displayName || user.name);
  });
  r.post("/api/senders/resend", async (ctx) => {
    const b = ctx.parse(z.object({ email: z.string().trim().email().max(254), displayName: z.string().trim().max(100).default("") }));
    await senders.connectResend(ctx.requireUser().id, b.email, b.displayName);
    return { ok: true };
  });
  // Connect a mailbox with an app password (e.g. Gmail's 16-letter code). Verified by logging in first.
  // Rate-limited per user so the endpoint can't be used to guess passwords.
  r.post("/api/senders/smtp", (ctx) => senders.connectSmtp(ctx.requireUser().id, ctx.parse(senders.SmtpConnectSchema)), {
    rateLimit: rateLimit("smtp-connect", 10, 15 * 60 * 1000),
  });
  // Connect Gmail through the user's own Apps Script web app. Verified by calling the script first.
  r.post("/api/senders/apps-script", (ctx) => senders.connectAppsScript(ctx.requireUser().id, ctx.parse(senders.AppsScriptConnectSchema)), {
    rateLimit: rateLimit("apps-script-connect", 10, 15 * 60 * 1000),
  });
  // Begin OAuth: returns the provider's consent URL; the browser navigates there.
  r.post("/api/senders/oauth/:provider/start", (ctx) => {
    const provider = z.enum(["gmail", "microsoft"]).parse(ctx.params.provider);
    return { url: startOAuth(ctx.requireUser().id, provider) };
  });
  r.get(
    "/api/senders/oauth/:provider/callback",
    async (ctx) => {
      const provider = z.enum(["gmail", "microsoft"]).safeParse(ctx.params.provider);
      const code = ctx.query.get("code");
      const state = ctx.query.get("state");
      if (!provider.success || !code || !state) return RawResponse.redirect("/app/senders?error=" + encodeURIComponent(ctx.query.get("error") ?? "missing_code"));
      try {
        const result = await completeOAuth(provider.data, code, state);
        // The state row proves which user started this flow; it must match the session user.
        if (ctx.user && ctx.user.id !== result.userId) return RawResponse.redirect("/app/senders?error=session_mismatch");
        senders.saveOAuthSender(provider.data, result);
        return RawResponse.redirect("/app/senders?connected=" + provider.data);
      } catch (err) {
        logger.warn("OAuth callback failed", { message: (err as Error).message });
        return RawResponse.redirect("/app/senders?error=" + encodeURIComponent((err as Error).message.slice(0, 120)));
      }
    },
    { public: true },
  );
  r.patch("/api/senders/:id", (ctx) =>
    senders.updateSender(
      ctx.requireUser().id,
      ctx.params.id,
      ctx.parse(z.object({ dailyLimit: z.number().int().min(1).max(10000).optional(), displayName: z.string().trim().max(100).optional(), isDefault: z.boolean().optional() })),
    ),
  );
  r.delete("/api/senders/:id", (ctx) => {
    senders.disconnectSender(ctx.requireUser().id, ctx.params.id);
    return { ok: true };
  });
}
