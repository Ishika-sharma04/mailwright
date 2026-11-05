/**
 * config.ts — Central, validated application configuration.
 *
 * WHY: Every secret and tunable value comes from environment variables so that
 * no credentials ever live in source code. We validate them once at startup with
 * Zod; a typo in .env fails loudly here instead of causing a confusing bug later.
 *
 * HOW IT INTERACTS: Every server module imports `config` instead of reading
 * `process.env` directly. Tests override values by setting env vars before import
 * or by calling `loadConfig()` with explicit overrides.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";

// Load a local .env file if present (Node 22 built-in; no dotenv dependency needed).
const envPath = resolve(process.cwd(), ".env");
if (existsSync(envPath) && !process.env.SKIP_DOTENV) {
  process.loadEnvFile(envPath);
}

const boolish = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const ConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  /** Public base URL used to build OAuth callback and unsubscribe links. */
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_PATH: z.string().default("./data/app.db"),

  /**
   * 32+ character secret used to (a) encrypt OAuth tokens at rest and
   * (b) sign unsubscribe links. In development we generate an ephemeral one if
   * missing, but then encrypted tokens will not survive a restart — set it in .env.
   */
  APP_SECRET: z.string().min(32).optional(),

  // ----- AI provider selection -----
  AI_PROVIDER: z.enum(["mock", "gemini", "anthropic", "openai"]).default("mock"),
  AI_MODEL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  /** Google Gemini key from aistudio.google.com (the admin can also paste it in Admin → System health). */
  GEMINI_API_KEY: z.string().optional(),
  /** Optional: any OpenAI-compatible server (Groq, OpenRouter, a local Ollama at http://localhost:11434/v1). */
  OPENAI_BASE_URL: z.string().url().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),

  // ----- Email provider OAuth apps (optional) -----
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_TENANT: z.string().default("common"),
  RESEND_API_KEY: z.string().optional(),
  /** Shared secret used to verify incoming delivery webhooks (HMAC-SHA256). */
  WEBHOOK_SECRET: z.string().optional(),

  // ----- Background worker -----
  /** When true, the web server also runs the queue worker loop (one-command local dev). */
  EMBEDDED_WORKER: boolish.default("true"),
  /**
   * The ONE email address that gets the admin dashboard (e.g. "you@company.com").
   * Nobody else can ever become admin. Empty = no admin dashboard at all.
   */
  ADMIN_EMAIL: z
    .string()
    .trim()
    .default("")
    .refine((v) => v === "" || v.split(",").every((e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e.trim())), "ADMIN_EMAIL must be one email address, or several separated by commas"),
  /**
   * Optional: create the ADMIN_EMAIL account at startup with this password if it
   * does not exist yet (never changes an existing password). Useful on hosts whose
   * disk is wiped on restart, such as Render's free plan.
   */
  ADMIN_PASSWORD: z.union([z.literal(""), z.string().min(8, "ADMIN_PASSWORD must be at least 8 characters")]).default(""),
  ADMIN_NAME: z.string().trim().max(100).default(""),
  /** Optional: connect this Apps Script sender to the admin account at startup (see README → Gmail via Apps Script). */
  APPS_SCRIPT_URL: z.string().trim().default(""),
  APPS_SCRIPT_KEY: z.string().trim().default(""),
  /**
   * Optional: team members recreated at startup like the admin (for hosts whose
   * database is wiped on restart). One person per line (or separated by ";"):
   *   email | password | name | Apps Script URL | Apps Script key
   * The last two are optional. Existing accounts and senders are never changed.
   */
  TEAM_MEMBERS: z.string().default(""),
  /** Set to true only when running behind your own reverse proxy (see README → Making it live). */
  TRUST_PROXY: boolish.default("false"),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
  /** A job stuck in "processing" longer than this is considered stale. */
  WORKER_STALE_LOCK_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),

  // ----- Limits -----
  CSV_MAX_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024),
  CSV_MAX_ROWS: z.coerce.number().int().positive().default(5000),
  SESSION_DAYS: z.coerce.number().int().positive().default(14),
});

export type AppConfig = z.infer<typeof ConfigSchema> & {
  APP_SECRET: string;
  isSecureCookie: boolean;
  /** The main admin: the first ADMIN_EMAIL address (recreated from ADMIN_PASSWORD at startup). */
  adminEmail: string | null;
  /** Further admins: any other ADMIN_EMAIL addresses, comma-separated. */
  extraAdminEmails: string[];
};

export function loadConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  // Treat "KEY=" (empty) in .env the same as not set, so optional values fall back to defaults.
  const env = Object.fromEntries(Object.entries({ ...process.env, ...overrides }).filter(([, v]) => v !== ""));
  // Forgive the easy typo "TEAM_MEMBER" (no S).
  if (!env.TEAM_MEMBERS && env.TEAM_MEMBER) env.TEAM_MEMBERS = env.TEAM_MEMBER;
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration in environment variables:\n${issues}`);
  }
  const cfg = parsed.data;
  let secret = cfg.APP_SECRET;
  if (!secret) {
    if (cfg.NODE_ENV === "production") throw new Error("APP_SECRET is required in production.");
    // Development fallback: random per-process secret. Logged once so the developer knows.
    secret = randomBytes(32).toString("hex");
    if (cfg.NODE_ENV === "development") {
      console.warn("[config] APP_SECRET not set — using an ephemeral secret. Set APP_SECRET in .env to keep sessions/tokens across restarts.");
    }
  }
  return {
    ...cfg,
    APP_SECRET: secret,
    isSecureCookie: cfg.APP_URL.startsWith("https://"),
    ...splitAdmins(cfg.ADMIN_EMAIL),
  };
}

function splitAdmins(raw: string): { adminEmail: string | null; extraAdminEmails: string[] } {
  const list = [...new Set(raw.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean))];
  return { adminEmail: list[0] ?? null, extraAdminEmails: list.slice(1) };
}

export const config: AppConfig = loadConfig();

/** Every admin address (main admin first). */
export const adminEmails = (): string[] => [config.adminEmail, ...config.extraAdminEmails].filter((e): e is string => Boolean(e));

/**
 * Is this an administrator? The answer comes ONLY from ADMIN_EMAIL in the
 * server's environment (one address, or several separated by commas) — never
 * from the database or the browser — so admins cannot be changed from inside
 * the app, and nobody can promote themselves.
 */
export const isAdminEmail = (email: string): boolean => adminEmails().includes(email.trim().toLowerCase());
