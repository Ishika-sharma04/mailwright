/**
 * bootstrap.ts — One-time startup work shared by the web server and the
 * standalone worker: open the database (running migrations), install built-in
 * templates and recover anything a previous crash left half-done.
 */
import { config } from "./config";
import { exec, many, one, openDatabase, useDatabase } from "./db/database";
import { hashPassword, verifyPassword } from "./auth/password";
import { decryptSecret } from "./crypto/encryption";
import { logger } from "./lib/logger";
import { seedSystemTemplates } from "./modules/templates/templates.service";
import { recoverInterruptedGenerations } from "./modules/campaigns/generation.service";
import { registerUser } from "./modules/auth/auth.service";
import { AppsScriptConnectSchema, connectAppsScript } from "./modules/senders/senders.service";

export function bootstrap(databasePath = config.DATABASE_PATH): void {
  useDatabase(openDatabase(databasePath));
  seedSystemTemplates();
  const recovered = recoverInterruptedGenerations();
  if (recovered) logger.warn(`Marked ${recovered} interrupted generation(s) as failed.`);
}

/** One account to (re)create at startup: the admin from ADMIN_*, or a TEAM_MEMBERS entry. */
interface ConfiguredAccount { email: string; password: string; name: string; scriptUrl: string; scriptKey: string }

/**
 * Parse TEAM_MEMBERS: "email | password | name | script URL | script key", one person per
 * line or ";"-separated. A line break that does NOT start a new "email |" entry is treated
 * as part of the same entry, so a long value that wrapped onto two lines still works.
 */
export function parseTeamMembers(raw: string): ConfiguredAccount[] {
  return raw
    .split(/;|\r?\n(?=\s*[^\s|@]+@[^\s|]+\s*\|)/)
    .map((entry) => entry.replace(/\s*\r?\n\s*/g, " ").split("|").map((p) => p.trim()))
    .filter(([email, password]) => email && password)
    .map(([email, password, name = "", scriptUrl = "", scriptKey = ""]) => ({ email: email.toLowerCase(), password, name, scriptUrl, scriptKey }));
}

async function ensureAccount(a: ConfiguredAccount, label: string): Promise<void> {
  let user = one<{ id: string }>("SELECT id FROM users WHERE email = ?", [a.email]);
  if (!user) {
    try {
      user = await registerUser({ name: a.name || a.email.split("@")[0], email: a.email, password: a.password });
      logger.info(`Created the ${label} account ${a.email}.`);
    } catch (err) {
      logger.warn(`Could not create the ${label} account ${a.email}`, { message: (err as Error).message });
      return;
    }
  } else {
    // The password in the server settings always works: an account that already existed
    // (e.g. the person signed up themselves earlier) is updated to it.
    const auth = one<{ password_hash: string }>("SELECT password_hash FROM auth_accounts WHERE user_id = ? AND provider = 'credentials'", [user.id]);
    if (auth && !(await verifyPassword(a.password, auth.password_hash))) {
      if (a.password.length < 8) {
        logger.warn(`The ${label} password for ${a.email} is shorter than 8 characters, so it was not applied.`);
      } else {
        exec("UPDATE auth_accounts SET password_hash = ? WHERE user_id = ? AND provider = 'credentials'", [await hashPassword(a.password), user.id]);
        logger.info(`Updated the ${label} password for ${a.email} to the one in the server settings.`);
      }
    }
  }
  if (!a.scriptUrl || !a.scriptKey) return;
  // Already connected with this same link and key: nothing to do. Different or broken: connect again.
  const current = many<{ access_token_enc: string | null }>("SELECT access_token_enc FROM sender_accounts WHERE user_id = ? AND provider = 'apps_script' AND status = 'connected'", [user.id]);
  const same = current.some((s) => {
    try {
      const cred = JSON.parse(decryptSecret(s.access_token_enc ?? "")) as { url: string; key: string };
      return cred.url === a.scriptUrl && cred.key === a.scriptKey;
    } catch {
      return false;
    }
  });
  if (same) return;
  try {
    const sender = await connectAppsScript(user.id, AppsScriptConnectSchema.parse({ url: a.scriptUrl, key: a.scriptKey, displayName: a.name }));
    logger.info(`Connected ${sender.email} (Apps Script) for ${a.email}.`);
  } catch (err) {
    logger.warn(`Could not connect the Apps Script sender for ${a.email}`, { message: (err as Error).message });
  }
}

/**
 * Optional startup setup from .env, for hosts whose database is wiped on every
 * restart (Render's free plan): (re)create the admin account (ADMIN_EMAIL +
 * ADMIN_PASSWORD, sender from APPS_SCRIPT_URL + APPS_SCRIPT_KEY) and every
 * TEAM_MEMBERS entry with its own Apps Script sender. Existing accounts and
 * senders are left untouched. Failures are logged, never fatal.
 */
export async function ensureConfiguredAccount(): Promise<void> {
  if (config.adminEmail && config.ADMIN_PASSWORD) {
    await ensureAccount({ email: config.adminEmail, password: config.ADMIN_PASSWORD, name: config.ADMIN_NAME, scriptUrl: config.APPS_SCRIPT_URL, scriptKey: config.APPS_SCRIPT_KEY }, "admin");
  }
  for (const member of parseTeamMembers(config.TEAM_MEMBERS)) {
    if (member.email === config.adminEmail) continue; // the admin is configured above
    await ensureAccount(member, "team member");
  }
}
