/**
 * bootstrap.ts — One-time startup work shared by the web server and the
 * standalone worker: open the database (running migrations), install built-in
 * templates and recover anything a previous crash left half-done.
 */
import { config } from "./config";
import { openDatabase, useDatabase } from "./db/database";
import { logger } from "./lib/logger";
import { seedSystemTemplates } from "./modules/templates/templates.service";
import { recoverInterruptedGenerations } from "./modules/campaigns/generation.service";

export function bootstrap(databasePath = config.DATABASE_PATH): void {
  useDatabase(openDatabase(databasePath));
  seedSystemTemplates();
  const recovered = recoverInterruptedGenerations();
  if (recovered) logger.warn(`Marked ${recovered} interrupted generation(s) as failed.`);
}
