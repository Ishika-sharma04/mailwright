/**
 * auth.routes.ts — HTTP endpoints for sign-up, sign-in, sign-out and "who am I".
 * Login and registration are rate limited to slow down password guessing.
 */
import { z } from "zod";
import type { Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import {
  clearSessionCookie,
  createSession,
  destroyAllSessionsForUser,
  destroySession,
  sessionCookie,
  sessionTokenFrom,
} from "../../auth/session";
import { LoginSchema, RegisterSchema, authenticate, changePassword, registerUser } from "./auth.service";

export function registerAuthRoutes(r: Router): void {
  const authLimit = rateLimit("auth", 20, 15 * 60 * 1000);

  r.post(
    "/api/auth/register",
    async (ctx) => {
      const user = await registerUser(ctx.parse(RegisterSchema), ctx.ip);
      const { token, expiresAt } = createSession(user.id, ctx.req.headers["user-agent"]);
      ctx.res.setHeader("Set-Cookie", sessionCookie(token, expiresAt));
      return { user };
    },
    { public: true, rateLimit: authLimit },
  );

  r.post(
    "/api/auth/login",
    async (ctx) => {
      const user = await authenticate(ctx.parse(LoginSchema), ctx.ip);
      const { token, expiresAt } = createSession(user.id, ctx.req.headers["user-agent"]);
      ctx.res.setHeader("Set-Cookie", sessionCookie(token, expiresAt));
      return { user };
    },
    { public: true, rateLimit: authLimit },
  );

  r.post(
    "/api/auth/logout",
    (ctx) => {
      const token = sessionTokenFrom(ctx.req);
      if (token) destroySession(token);
      ctx.res.setHeader("Set-Cookie", clearSessionCookie());
      return { ok: true };
    },
    { public: true },
  );

  // Returns null (not 401) when signed out so the SPA can decide what to show.
  r.get("/api/auth/me", (ctx) => ({ user: ctx.user }), { public: true });

  r.post(
    "/api/auth/change-password",
    async (ctx) => {
      const user = ctx.requireUser();
      const body = ctx.parse(
        z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8, "New password must be at least 8 characters.").max(200) }),
      );
      await changePassword(user.id, body.currentPassword, body.newPassword);
      // Sign out every other device after a password change.
      destroyAllSessionsForUser(user.id, sessionTokenFrom(ctx.req) ?? undefined);
      return { ok: true };
    },
    { rateLimit: authLimit },
  );
}
