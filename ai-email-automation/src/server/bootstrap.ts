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

/**
 * Optional startup setup from .env, for hosts whose database is wiped on every
 * restart (Render's free plan): create the admin account from ADMIN_EMAIL +
 * ADMIN_PASSWORD, and connect APPS_SCRIPT_URL + APPS_SCRIPT_KEY as its sender.
 * Existing accounts and senders are left untouched. Failures are logged, never fatal.
 */
export async function ensureConfiguredAccount(): Promise<void> {
  const email = config.adminEmail;
  if (!email || !config.ADMIN_PASSWORD) return;
  let user = one<{ id: string }>("SELECT id FROM users WHERE email = ?", [email]);
  if (!user) {
    try {
      user = await registerUser({ name: config.ADMIN_NAME || email.split("@")[0], email, password: config.ADMIN_PASSWORD });
      logger.info(`Created the admin account ${email} from ADMIN_PASSWORD.`);
    } catch (err) {
      logger.warn("Could not create the admin account", { message: (err as Error).message });
      return;
    }
  }
  if (!config.APPS_SCRIPT_URL || !config.APPS_SCRIPT_KEY) return;
  if (one("SELECT 1 FROM sender_accounts WHERE user_id = ? AND provider = 'apps_script' AND status = 'connected'", [user.id])) return;
  try {
    const input = AppsScriptConnectSchema.parse({ url: config.APPS_SCRIPT_URL, key: config.APPS_SCRIPT_KEY, displayName: config.ADMIN_NAME });
    const sender = await connectAppsScript(user.id, input);
    logger.info(`Connected ${sender.email} (Apps Script) from APPS_SCRIPT_URL.`);
  } catch (err) {
    logger.warn("Could not connect the Apps Script sender from APPS_SCRIPT_URL", { message: (err as Error).message });
  }
}
