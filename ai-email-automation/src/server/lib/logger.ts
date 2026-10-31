/**
 * logger.ts — Minimal structured logger with secret redaction.
 *
 * WHY: "Safe logging" — tokens, passwords and API keys must never be written to
 * logs. Any key that looks sensitive is replaced with "[redacted]" before output.
 */
const SENSITIVE = /(pass(word)?|secret|token|authorization|api[_-]?key|cookie|code_verifier)/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

type Level = "debug" | "info" | "warn" | "error";
const quiet = process.env.NODE_ENV === "test" && !process.env.DEBUG_LOGS;

function log(level: Level, message: string, meta?: Record<string, unknown>): void {
  if (quiet && level !== "error") return;
  const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}${meta ? " " + JSON.stringify(redact(meta)) : ""}`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

export const logger = {
  debug: (m: string, meta?: Record<string, unknown>) => process.env.DEBUG_LOGS && log("debug", m, meta),
  info: (m: string, meta?: Record<string, unknown>) => log("info", m, meta),
  warn: (m: string, meta?: Record<string, unknown>) => log("warn", m, meta),
  error: (m: string, meta?: Record<string, unknown>) => log("error", m, meta),
};
