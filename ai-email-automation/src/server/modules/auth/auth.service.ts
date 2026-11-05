/**
 * auth.service.ts — Registration, login and password changes.
 *
 * Security notes:
 *  - Passwords are hashed with scrypt (auth/password.ts) and stored in
 *    auth_accounts, never in plain text and never logged.
 *  - Login returns the same error for "no such user" and "wrong password" so
 *    attackers cannot discover which emails have accounts.
 *  - A new account automatically gets a clearly-labelled SIMULATED sender
 *    account so the full workflow can be tried without connecting a mailbox.
 */
import { z } from "zod";
import { exec, one, tx } from "../../db/database";
import { AppError, conflict } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { hashPassword, verifyPassword } from "../../auth/password";
import type { AuthUser } from "../../auth/session";
import { normalizeEmail } from "../../../shared/email-validation";
import { audit } from "../audit/audit.service";
import { createMockSender } from "../senders/senders.service";
import { isAdminEmail } from "../../config";

export const RegisterSchema = z.object({
  name: z.string().trim().min(1, "Please enter your name.").max(100),
  email: z.string().trim().email("Please enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
  /** The browser's time zone (e.g. "Asia/Kolkata"); ignored if the server doesn't know it. */
  timezone: z.string().max(64).optional(),
});

const validZone = (tz?: string) => {
  try {
    return tz ? (new Intl.DateTimeFormat("en", { timeZone: tz }), tz) : "UTC";
  } catch {
    return "UTC";
  }
};
export const LoginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

export async function registerUser(input: z.infer<typeof RegisterSchema>, ip?: string): Promise<AuthUser> {
  const email = normalizeEmail(input.email);
  if (one("SELECT id FROM users WHERE email = ?", [email])) {
    throw conflict("An account with this email already exists. Try signing in instead.");
  }
  const passwordHash = await hashPassword(input.password);
  const id = newId();
  const ts = nowIso();
  // Admin = exactly the ADMIN_EMAIL address (see config.ts). Stored for reference only;
  // the live check happens on every request in session.ts.
  const role: "user" | "admin" = isAdminEmail(email) ? "admin" : "user";
  const timezone = validZone(input.timezone);
  tx(() => {
    exec(
      "INSERT INTO users (id, email, name, timezone, role, last_login_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, email, input.name, timezone, role, ts, ts, ts],
    );
    exec(
      "INSERT INTO auth_accounts (id, user_id, provider, provider_account_id, password_hash, created_at) VALUES (?, ?, 'credentials', ?, ?, ?)",
      [newId(), id, email, passwordHash, ts],
    );
    exec("INSERT INTO user_settings (user_id, company_name, updated_at) VALUES (?, '', ?)", [id, ts]);
    createMockSender(id, email, input.name);
    audit(id, "user.registered", "user", id, { role }, ip);
  });
  return { id, email, name: input.name, timezone, role };
}

export async function authenticate(input: z.infer<typeof LoginSchema>, ip?: string): Promise<AuthUser> {
  const email = normalizeEmail(input.email);
  const row = one<{ id: string; email: string; name: string; timezone: string; role: "user" | "admin"; disabled_at: string | null; password_hash: string }>(
    `SELECT u.id, u.email, u.name, u.timezone, u.role, u.disabled_at, a.password_hash
       FROM users u JOIN auth_accounts a ON a.user_id = u.id AND a.provider = 'credentials'
      WHERE u.email = ?`,
    [email],
  );
  // Always run a hash comparison (even for unknown users) to keep timing similar.
  const ok = row ? await verifyPassword(input.password, row.password_hash) : await verifyPassword(input.password, DUMMY_HASH);
  if (!row || !ok) throw new AppError(401, "INVALID_CREDENTIALS", "That email and password don't match an account. Check for typos, or create an account if you haven't signed up yet.");
  // Checked only AFTER the password is correct, so this message can't be used to discover accounts.
  if (row.disabled_at) throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled. Contact the administrator.");
  const role: "user" | "admin" = isAdminEmail(row.email) ? "admin" : "user";
  exec("UPDATE users SET last_login_at = ?, role = ? WHERE id = ?", [nowIso(), role, row.id]);
  audit(row.id, "user.login", "user", row.id, {}, ip);
  return { id: row.id, email: row.email, name: row.name, timezone: row.timezone, role };
}

const DUMMY_HASH = "scrypt$16384$00000000000000000000000000000000$" + "0".repeat(128);

export async function changePassword(userId: string, current: string, next: string): Promise<void> {
  const row = one<{ password_hash: string }>("SELECT password_hash FROM auth_accounts WHERE user_id = ? AND provider = 'credentials'", [userId]);
  if (!row || !(await verifyPassword(current, row.password_hash))) {
    throw new AppError(400, "INVALID_CREDENTIALS", "Your current password is incorrect.");
  }
  exec("UPDATE auth_accounts SET password_hash = ? WHERE user_id = ? AND provider = 'credentials'", [await hashPassword(next), userId]);
  audit(userId, "user.password_changed", "user", userId);
}
