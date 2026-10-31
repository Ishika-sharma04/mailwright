/**
 * migrate.ts — `npm run db:migrate`: create/upgrade the database schema.
 * (The server also runs pending migrations automatically at startup.)
 */
import { config } from "../src/server/config";
import { openDatabase } from "../src/server/db/database";

const db = openDatabase(config.DATABASE_PATH);
const rows = db.prepare("SELECT name, applied_at FROM schema_migrations ORDER BY name").all() as { name: string; applied_at: string }[];
console.log(`Database: ${config.DATABASE_PATH}`);
for (const r of rows) console.log(`  ✓ ${r.name} (applied ${r.applied_at})`);
db.close();
