/**
 * app.ts — Builds the HTTP server: security headers → CSRF check → webhooks →
 * JSON API router → static React app. Exported separately from index.ts so
 * integration tests can start a server on a random port.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { config } from "./config";
import { Router, sendError } from "./http/router";
import { serveStatic } from "./http/static";
import { AppError } from "./lib/errors";
import { resolveSessionUser } from "./auth/session";
import { registerAuthRoutes } from "./modules/auth/auth.routes";
import { registerContactRoutes } from "./modules/contacts/contacts.routes";
import { registerTemplateRoutes } from "./modules/templates/templates.routes";
import { registerCampaignRoutes } from "./modules/campaigns/campaigns.routes";
import { registerSenderRoutes } from "./modules/senders/senders.routes";
import { registerSettingsRoutes } from "./modules/settings/settings.routes";
import { registerAdminRoutes } from "./modules/admin/admin.routes";
import { processDeliveryWebhook } from "./modules/webhooks/webhooks.service";
import { sendJson } from "./http/router";

export function buildRouter(): Router {
  const r = new Router();
  registerAuthRoutes(r);
  registerContactRoutes(r);
  registerTemplateRoutes(r);
  registerCampaignRoutes(r);
  registerSenderRoutes(r);
  registerSettingsRoutes(r);
  registerAdminRoutes(r);
  r.get("/api/health", () => ({ ok: true, time: new Date().toISOString() }), { public: true });
  return r;
}

const SECURITY_HEADERS: Record<string, string> = {
  // Only our own scripts may run; inline styles are allowed for React style props.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com https://login.microsoftonline.com; base-uri 'self'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * CSRF protection for the JSON API: state-changing requests must carry the
 * custom header `X-Requested-With: fetch`. Browsers do not let other websites
 * add custom headers to cross-origin requests without a CORS preflight, which
 * this server never approves. Combined with SameSite=Lax cookies this blocks CSRF.
 */
function csrfOk(req: IncomingMessage, pathname: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET")) return true;
  if (!pathname.startsWith("/api/") || pathname.startsWith("/api/webhooks/")) return true;
  return req.headers["x-requested-with"] === "fetch";
}

async function readRaw(req: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new AppError(413, "PAYLOAD_TOO_LARGE", "Payload too large.");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createApp(): Server {
  const router = buildRouter();
  return createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url ?? "/", config.APP_URL);
    try {
      if (!csrfOk(req, url.pathname)) {
        throw new AppError(403, "CSRF_REJECTED", "Request blocked: missing X-Requested-With header.");
      }
      // Webhooks need the RAW body to verify the HMAC signature, so they bypass the JSON router.
      const webhook = url.pathname.match(/^\/api\/webhooks\/email\/([a-z]+)$/);
      if (webhook && req.method === "POST") {
        const raw = await readRaw(req, 1024 * 1024);
        const sig = req.headers["x-webhook-signature"];
        sendJson(res, 200, { data: processDeliveryWebhook(webhook[1], raw, Array.isArray(sig) ? sig[0] : sig) });
        return;
      }
      if (await router.handle(req, res, url, resolveSessionUser)) return;
      if (url.pathname.startsWith("/api/")) throw new AppError(404, "NOT_FOUND", "API endpoint not found.");
      if (req.method !== "GET" && req.method !== "HEAD") throw new AppError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
      serveStatic(req, res, url.pathname);
    } catch (err) {
      sendError(res, err);
    }
  });
}
