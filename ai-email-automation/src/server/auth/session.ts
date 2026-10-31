/**
 * session.ts — Server-side sessions stored in the database.
 *
 * FLOW: login → createSession() generates 32 random bytes, stores SHA-256(token)
 * in `sessions`, and sets the raw token in an HttpOnly cookie. On each request
 * resolveSessionUser() hashes the cookie value and looks it up. Logging out
 * deletes the row, which immediately invalidates the cookie everywhere.
 *
 * COOKIE SETTINGS: HttpOnly (JavaScript cannot read it → XSS cannot steal it),
 * SameSite=Lax (not sent on cross-site POSTs → CSRF protection, together with the
 * X-Requested-With check in server/index.ts), Secure when APP_URL is https.
 */
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { config, isAdminEmail } from "../config";
import { exec, one } from "../db/database";
import { nowIso } from "../lib/ids";

export const SESSION_COOKIE = "aea_session";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  timezone: string;
  /** "admin" only for the ADMIN_EMAIL account; checked on the server for every admin route. */
  role: "user" | "admin";
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createSession(userId: string, userAgent?: string): { token: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + config.SESSION_DAYS * 24 * 3600 * 1000);
  exec("INSERT INTO sessions (id, user_id, expires_at, user_agent, created_at) VALUES (?, ?, ?, ?, ?)", [
    hashToken(token),
    userId,
    expiresAt.toISOString(),
    (userAgent ?? "").slice(0, 200),
    nowIso(),
  ]);
  return { token, expiresAt };
}

export function destroySession(token: string): void {
  exec("DELETE FROM sessions WHERE id = ?", [hashToken(token)]);
}

export function destroyAllSessionsForUser(userId: string, exceptToken?: string): void {
  if (exceptToken) exec("DELETE FROM sessions WHERE user_id = ? AND id != ?", [userId, hashToken(exceptToken)]);
  else exec("DELETE FROM sessions WHERE user_id = ?", [userId]);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k) out[k] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function sessionTokenFrom(req: IncomingMessage): string | null {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? null;
}

export function resolveSessionUser(req: IncomingMessage): AuthUser | null {
  const token = sessionTokenFrom(req);
  if (!token || token.length > 100) return null;
  const row = one<Omit<AuthUser, "role"> & { expires_at: string }>(
    `SELECT u.id, u.email, u.name, u.timezone, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND u.disabled_at IS NULL`, // a disabled account's sessions stop working at once
    [hashToken(token)],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    destroySession(token);
    return null;
  }
  // Role is decided here, on every request, from ADMIN_EMAIL alone.
  return { id: row.id, email: row.email, name: row.name, timezone: row.timezone, role: isAdminEmail(row.email) ? "admin" : "user" };
}

export function sessionCookie(token: string, expiresAt: Date): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Expires=${expiresAt.toUTCString()}`,
    config.isSecureCookie ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}
