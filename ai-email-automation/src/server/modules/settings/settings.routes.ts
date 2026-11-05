/**
 * settings.routes.ts — Profile/settings, suppression list, analytics,
 * integrations status, audit log and the PUBLIC unsubscribe page.
 */
import { z } from "zod";
import { config } from "../../config";
import { RawResponse, type Router } from "../../http/router";
import { escapeHtml } from "../../../shared/email-html";
import { aiStatus } from "../../ai/ai.service";
import { listAudit } from "../audit/audit.service";
import { AnalyticsQuery, dashboardSummary, getAnalytics } from "../analytics/analytics.service";
import { providerOverview } from "../senders/senders.service";
import { checkGoogleSetup } from "../../email/oauth";
import * as suppression from "../suppression/suppression.service";
import { getSettings, SettingsSchema, updateSettings } from "./settings.service";

export function registerSettingsRoutes(r: Router): void {
  // --- Profile and email footer settings ------------------------------------------
  r.get("/api/settings", (ctx) => getSettings(ctx.requireUser().id));
  r.put("/api/settings", (ctx) => updateSettings(ctx.requireUser().id, ctx.parse(SettingsSchema)));

  // --- Suppression list (addresses that must never be emailed) --------------------
  r.get("/api/suppressions", (ctx) => suppression.listSuppressions(ctx.requireUser().id));
  r.post("/api/suppressions", (ctx) => {
    const b = ctx.parse(z.object({ email: z.string().trim().max(254), note: z.string().trim().max(300).default("") }));
    suppression.addManualSuppression(ctx.requireUser().id, b.email, b.note);
    return { ok: true };
  });
  r.delete("/api/suppressions/:id", (ctx) => {
    suppression.removeSuppression(ctx.requireUser().id, ctx.params.id);
    return { ok: true };
  });

  // --- Read-only reporting ----------------------------------------------------------
  r.get("/api/analytics", (ctx) => getAnalytics(ctx.requireUser().id, ctx.parseQuery(AnalyticsQuery)));
  r.get("/api/dashboard", (ctx) => dashboardSummary(ctx.requireUser().id));
  r.get("/api/audit", (ctx) => listAudit(ctx.requireUser().id, { limit: 200 }));

  // What is configured on this server. Only true/false flags and labels are returned —
  // never keys or secrets.
  r.get("/api/integrations", () => ({
    ai: aiStatus(),
    emailProviders: providerOverview(),
    webhooks: {
      enabled: Boolean(config.WEBHOOK_SECRET),
      endpoint: new URL("/api/webhooks/email/{provider}", config.APP_URL).toString(),
    },
    research: {
      configured: false,
      explanation: "No external research integration is configured. Research-assisted mode uses only the notes you store on each contact.",
    },
    tracking: { opens: false, clicks: false },
  }), { admin: true }); // server setup details are only for the admin

  // Ask Google whether the "Continue with Google" settings work (admin only; secrets never returned).
  r.post("/api/integrations/google-check", () => checkGoogleSetup(), { admin: true });

  // ---- Public unsubscribe page (recipients are not users, so no login) ----
  const page = (title: string, body: string) =>
    RawResponse.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#1d2433;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e3e6ec;border-radius:12px;padding:32px;max-width:420px;text-align:center}button{background:#3b5bdb;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer}</style></head>
<body><main class="card">${body}</main></body></html>`);

  r.get(
    "/u/:token",
    (ctx) => {
      const info = suppression.resolveUnsubscribeToken(ctx.params.token);
      if (!info) return page("Link not valid", "<h1>Link not valid</h1><p>This unsubscribe link is invalid or has expired.</p>");
      const token = escapeHtml(ctx.params.token);
      return page(
        "Unsubscribe",
        `<h1>Unsubscribe</h1><p>Stop receiving emails at <strong>${escapeHtml(info.email)}</strong> from this sender?</p>
         <form method="post" action="/u/${token}"><button type="submit">Unsubscribe</button></form>`,
      );
    },
    { public: true },
  );
  // POST also supports RFC 8058 one-click unsubscribe from mail clients.
  r.post(
    "/u/:token",
    (ctx) =>
      suppression.unsubscribeByToken(ctx.params.token)
        ? page("Unsubscribed", "<h1>You have been unsubscribed</h1><p>You will not receive further emails from this sender.</p>")
        : page("Link not valid", "<h1>Link not valid</h1><p>This unsubscribe link is invalid.</p>"),
    { public: true },
  );
}
