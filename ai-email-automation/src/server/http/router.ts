/**
 * router.ts — A small, explicit HTTP router for the JSON API.
 *
 * WHAT: Matches "METHOD /path/:param" patterns, parses JSON bodies with a size
 * limit, resolves the signed-in user, enforces authentication per route and turns
 * thrown errors into the standard error format.
 *
 * WHY HAND-WRITTEN: The environment this project was built in had no package
 * registry access, so frameworks like Express/Next.js route handlers were not
 * available. The router is ~150 lines and every security decision is visible.
 *
 * RESPONSE FORMAT (consistent across the API):
 *   success → { "data": <payload> }
 *   failure → { "error": { "code": "...", "message": "...", "details"?: ... } }
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError, type ZodType, type ZodTypeDef } from "zod";
import { AppError, badRequest, forbidden, unauthorized, validationError } from "../lib/errors";
import { logger } from "../lib/logger";
import { config } from "../config";
import type { AuthUser } from "../auth/session";

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  /** Raw parsed JSON body (unknown!) — always validate with `ctx.parse(schema)`. */
  body: unknown;
  ip: string;
  user: AuthUser | null;
  /** Validate the JSON body against a Zod schema; throws a 422 with field errors. */
  parse<T>(schema: ZodType<T, ZodTypeDef, unknown>): T;
  /** Validate query parameters. */
  parseQuery<T>(schema: ZodType<T, ZodTypeDef, unknown>): T;
  /** The authenticated user. Throws 401 if absent (only reachable on public routes). */
  requireUser(): AuthUser;
}

/** Return this from a handler to send a non-JSON response (CSV download, redirect, HTML). */
export class RawResponse {
  constructor(
    public readonly status: number,
    public readonly body: string,
    public readonly headers: Record<string, string>,
  ) {}
  static redirect(location: string) {
    return new RawResponse(302, "", { Location: location });
  }
  static html(html: string, status = 200) {
    return new RawResponse(status, html, { "Content-Type": "text/html; charset=utf-8" });
  }
}

type Handler = (ctx: RequestContext) => unknown | Promise<unknown>;
interface RouteOptions {
  /** Public routes skip the authentication check (login, register, unsubscribe, webhooks). */
  public?: boolean;
  /** Admin-only routes: signed-in users without role "admin" get 403. */
  admin?: boolean;
  /** Max JSON body size in bytes (default 256 KB; CSV import routes raise it). */
  maxBodyBytes?: number;
  /** Optional rate-limit hook executed before the handler. */
  rateLimit?: (ctx: RequestContext) => void;
}
interface Route {
  method: string;
  segments: string[];
  handler: Handler;
  options: RouteOptions;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, handler: Handler, options: RouteOptions = {}): this {
    this.routes.push({ method, segments: path.split("/").filter(Boolean), handler, options });
    return this;
  }
  get = (p: string, h: Handler, o?: RouteOptions) => this.add("GET", p, h, o);
  post = (p: string, h: Handler, o?: RouteOptions) => this.add("POST", p, h, o);
  patch = (p: string, h: Handler, o?: RouteOptions) => this.add("PATCH", p, h, o);
  put = (p: string, h: Handler, o?: RouteOptions) => this.add("PUT", p, h, o);
  delete = (p: string, h: Handler, o?: RouteOptions) => this.add("DELETE", p, h, o);

  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
    const parts = pathname.split("/").filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method || route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const seg = route.segments[i];
        if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(parts[i]);
        else if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { route, params };
    }
    return null;
  }

  /**
   * Handle a request. Returns false if no route matched (so the caller can fall
   * through to static files).
   */
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    resolveUser: (req: IncomingMessage) => AuthUser | null,
  ): Promise<boolean> {
    const method = req.method ?? "GET";
    const found = this.match(method, url.pathname);
    if (!found) return false;
    const { route, params } = found;

    try {
      const body = ["POST", "PATCH", "PUT", "DELETE"].includes(method)
        ? await readJsonBody(req, route.options.maxBodyBytes ?? 256 * 1024)
        : undefined;
      const user = resolveUser(req);
      const ctx: RequestContext = {
        req,
        res,
        params,
        query: url.searchParams,
        body,
        ip: clientIp(req),
        user,
        parse: (schema) => validate(schema, body ?? {}),
        parseQuery: (schema) => validate(schema, Object.fromEntries(url.searchParams)),
        requireUser: () => {
          if (!user) throw unauthorized();
          return user;
        },
      };
      // AUTHORIZATION GATE: every non-public route requires a valid session.
      // Per-resource ownership is then enforced inside each service by filtering
      // on ctx.user.id — never on an id supplied by the client.
      if (!route.options.public && !user) throw unauthorized();
      // ADMIN GATE: the role comes from the database via the session, never from the request.
      if (route.options.admin && user?.role !== "admin") throw forbidden("Only administrators can do this.");
      route.options.rateLimit?.(ctx);

      const result = await route.handler(ctx);
      if (result instanceof RawResponse) {
        res.writeHead(result.status, result.headers);
        res.end(result.body);
      } else {
        sendJson(res, 200, { data: result ?? null });
      }
    } catch (err) {
      sendError(res, err);
    }
    return true;
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof AppError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  // Unknown errors: log full detail server-side, return a generic message.
  logger.error("Unhandled API error", { message: (err as Error)?.message, stack: (err as Error)?.stack });
  sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: "Something went wrong on our side. Please try again." } });
}

function validate<T>(schema: ZodType<T, ZodTypeDef, unknown>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (err) {
    if (err instanceof ZodError) {
      const fields = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      throw validationError(fields[0] ? `${fields[0].path || "input"}: ${fields[0].message}` : "Invalid input.", { fields });
    }
    throw err;
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new AppError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${Math.round(maxBytes / 1024)} KB.`);
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  const type = req.headers["content-type"] ?? "";
  if (!type.includes("application/json")) throw badRequest("Expected a JSON request body (Content-Type: application/json).");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw badRequest("Request body is not valid JSON.");
  }
}

function clientIp(req: IncomingMessage): string {
  // By default we ignore X-Forwarded-For: anyone can send that header, so trusting it
  // would let clients dodge rate limits. When the app runs behind YOUR reverse proxy
  // (Nginx, Caddy…), every request arrives from the proxy's address, so set
  // TRUST_PROXY=true to use the client address the proxy adds instead.
  if (config.TRUST_PROXY) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}
