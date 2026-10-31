/**
 * database.ts — The database access layer.
 *
 * WHAT: Opens the SQLite database (Node's built-in `node:sqlite`), applies
 * migrations, and exposes small typed helpers (`one`, `many`, `exec`, `tx`).
 *
 * WHY SQLITE: It needs zero installation, stores everything in one file under
 * ./data, supports foreign keys, partial indexes and transactions, and its
 * single-writer model makes our job-queue "claim" operation naturally atomic.
 * All SQL lives in the service modules behind this tiny API, so swapping to
 * PostgreSQL later means changing this file plus a few SQL dialect details
 * (see docs/ARCHITECTURE.md → "Moving to PostgreSQL").
 *
 * HOW IT INTERACTS: Services call `db()` to get the active connection. Tests
 * call `useDatabase(openDatabase(":memory:"))` to get an isolated database.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Row = Record<string, unknown>;
export type Param = SQLInputValue | boolean | undefined;
export type Params = Record<string, Param> | Param[];

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

let active: DatabaseSync | null = null;

/** Open a database file (or ":memory:"), enable safety pragmas and run migrations. */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const database = new DatabaseSync(path);
  // WAL lets the web server and a separate worker process read while one writes.
  database.exec("PRAGMA journal_mode = WAL;");
  // SQLite does NOT enforce foreign keys unless asked to — we always ask.
  database.exec("PRAGMA foreign_keys = ON;");
  // Wait up to 5s instead of failing immediately when another process holds the write lock.
  database.exec("PRAGMA busy_timeout = 5000;");
  runMigrations(database);
  return database;
}

/** Applies every *.sql file in migrations/ exactly once, in filename order. */
export function runMigrations(database: DatabaseSync): string[] {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const applied = new Set(
    (database.prepare("SELECT name FROM schema_migrations").all() as Row[]).map((r) => String(r.name)),
  );
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  const newlyApplied: string[] = [];
  // Some migrations rebuild a table (SQLite cannot change a CHECK constraint in place).
  // SQLite's documented recipe: switch foreign keys off OUTSIDE the transaction, rebuild,
  // run PRAGMA foreign_key_check before committing, then switch them back on.
  database.exec("PRAGMA foreign_keys = OFF;");
  try {
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    database.exec("BEGIN");
    try {
      database.exec(sql);
      const broken = database.prepare("PRAGMA foreign_key_check").all();
      if (broken.length) throw new Error(`foreign key check failed (${broken.length} rows)`);
      database.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(file, new Date().toISOString());
      database.exec("COMMIT");
      newlyApplied.push(file);
    } catch (err) {
      database.exec("ROLLBACK");
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
  }
  } finally {
    database.exec("PRAGMA foreign_keys = ON;");
  }
  return newlyApplied;
}

/** Make `database` the connection every service uses. */
export function useDatabase(database: DatabaseSync): void {
  active = database;
}

export function db(): DatabaseSync {
  if (!active) throw new Error("Database not initialised. Call useDatabase(openDatabase(path)) at startup.");
  return active;
}

/**
 * node:sqlite rejects `undefined` and booleans as parameters. We normalise them
 * here so service code can pass natural JS values.
 */
function normalise(params?: Params): SQLInputValue[] | Record<string, SQLInputValue> {
  if (!params) return [];
  const conv = (v: unknown): SQLInputValue => {
    if (v === undefined) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    return v as SQLInputValue;
  };
  if (Array.isArray(params)) return params.map(conv);
  const out: Record<string, SQLInputValue> = {};
  for (const [k, v] of Object.entries(params)) out[k] = conv(v);
  return out;
}

function run(method: "get" | "all" | "run", sql: string, params?: Params): unknown {
  const stmt = db().prepare(sql);
  const p = normalise(params);
  return Array.isArray(p) ? (stmt[method] as (...a: SQLInputValue[]) => unknown)(...p) : (stmt[method] as (a: Record<string, SQLInputValue>) => unknown)(p);
}

/** Return the first row or undefined. */
export function one<T = Row>(sql: string, params?: Params): T | undefined {
  return (run("get", sql, params) as T | undefined) ?? undefined;
}

/** Return all rows. */
export function many<T = Row>(sql: string, params?: Params): T[] {
  return run("all", sql, params) as T[];
}

/** Execute an INSERT/UPDATE/DELETE. Returns the number of changed rows. */
export function exec(sql: string, params?: Params): number {
  const result = run("run", sql, params) as { changes: number | bigint };
  return Number(result.changes);
}

let txDepth = 0;
/**
 * Run `fn` inside a transaction. BEGIN IMMEDIATE takes the write lock up-front,
 * which is what makes "check then update" sequences (like claiming a queue job)
 * safe even with a second worker process. Nested calls join the outer transaction.
 */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  db().exec("BEGIN IMMEDIATE");
  txDepth++;
  try {
    const result = fn();
    db().exec("COMMIT");
    return result;
  } catch (err) {
    db().exec("ROLLBACK");
    throw err;
  } finally {
    txDepth--;
  }
}

/** Helpers for JSON columns. Parsing failures return the fallback instead of crashing a page. */
export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
