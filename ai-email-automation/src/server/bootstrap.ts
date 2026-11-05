/**
 * bootstrap.ts — One-time startup work shared by the web server and the
 * standalone worker: open the database (running migrations), install built-in
 * templates and recover anything a previous crash left half-done.
 */
import { config } from "./config";
import { one, openDatabase, useDatabase } from "./db/database";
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

/** Parse TEAM_MEMBERS: "email | password | name | script URL | script key", one per line or ";"-separated. */
export function parseTeamMembers(raw: string): ConfiguredAccount[] {
  return raw
    .split(/[\n;]+/)
    .map((line) => line.split("|").map((p) => p.trim()))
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
  }
  if (!a.scriptUrl || !a.scriptKey) return;
  if (one("SELECT 1 FROM sender_accounts WHERE user_id = ? AND provider = 'apps_script' AND status = 'connected'", [user.id])) return;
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
