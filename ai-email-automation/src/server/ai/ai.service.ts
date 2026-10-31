/**
 * ai.service.ts — Chooses the active AI engine and reports its status.
 *
 * WHERE THE AI SETTINGS COME FROM (first match wins):
 *   1. Admin dashboard → System health → AI writing (saved encrypted in the
 *      database, so no server restart or .env editing is needed);
 *   2. .env: AI_PROVIDER=gemini|anthropic|openai with the matching key;
 *   3. otherwise "Basic AI": the built-in offline rules (mock-engine.ts).
 *
 * Keys are only used on the server. They are stored encrypted with APP_SECRET and
 * are never sent to the browser — the dashboard only learns "a key is saved".
 */
import { config } from "../config";
import { decryptSecret, encryptSecret } from "../crypto/encryption";
import { exec, one } from "../db/database";
import { badRequest } from "../lib/errors";
import { nowIso } from "../lib/ids";
import { logger } from "../lib/logger";
import type { AIEngine } from "./engine";
import { createLLMEngine, DEFAULT_MODELS, type LLMProvider, type LLMSettings } from "./llm-engine";
import { mockEngine } from "./mock-engine";

let override: AIEngine | null = null;
let cache: { raw: string; engine: AIEngine } | null = null;

interface StoredSettings { provider: LLMProvider; keyEnc: string; model?: string; baseUrl?: string }

function storedSettings(): StoredSettings | null {
  try {
    const row = one<{ value: string }>("SELECT value FROM system_kv WHERE key = 'ai_settings'");
    return row ? (JSON.parse(row.value) as StoredSettings) : null;
  } catch {
    return null; // e.g. before migrations ran
  }
}

function envSettings(): LLMSettings | null {
  const p = config.AI_PROVIDER;
  if (p === "gemini" && config.GEMINI_API_KEY) return { provider: p, apiKey: config.GEMINI_API_KEY, model: config.AI_MODEL };
  if (p === "anthropic" && config.ANTHROPIC_API_KEY) return { provider: p, apiKey: config.ANTHROPIC_API_KEY, model: config.AI_MODEL };
  if (p === "openai" && config.OPENAI_API_KEY) return { provider: p, apiKey: config.OPENAI_API_KEY, model: config.AI_MODEL, baseUrl: config.OPENAI_BASE_URL };
  return null;
}

function activeSettings(): { settings: LLMSettings | null; source: "dashboard" | "env" | "none" } {
  const stored = storedSettings();
  if (stored) {
    try {
      return { settings: { provider: stored.provider, apiKey: decryptSecret(stored.keyEnc), model: stored.model, baseUrl: stored.baseUrl }, source: "dashboard" };
    } catch {
      logger.warn("Saved AI key could not be decrypted (was APP_SECRET changed?). Falling back.");
    }
  }
  const env = envSettings();
  return env ? { settings: env, source: "env" } : { settings: null, source: "none" };
}

export function getAIEngine(): AIEngine {
  if (override) return override;
  const { settings } = activeSettings();
  if (!settings) return mockEngine;
  const raw = JSON.stringify(settings);
  if (cache?.raw !== raw) cache = { raw, engine: createLLMEngine(settings) };
  return cache.engine;
}

export function aiStatus() {
  const engine = getAIEngine();
  const { settings, source } = activeSettings();
  const requested = config.AI_PROVIDER;
  return {
    engine: engine.id,
    label: engine.label,
    simulated: engine.simulated,
    requestedProvider: requested,
    source,
    problem:
      source === "none" && requested !== "mock"
        ? `AI_PROVIDER is "${requested}" but its API key is missing, so Basic AI is being used.`
        : null,
    // For the admin form (never the key itself).
    provider: settings?.provider ?? "basic",
    model: settings?.model ?? "",
    baseUrl: settings?.baseUrl ?? "",
  };
}

/**
 * Save AI settings from the admin dashboard. The key is tested with a tiny real
 * request first, so a typo is caught immediately instead of during a campaign.
 * An empty key keeps the previously saved key (lets the admin change only the model).
 */
export async function saveAISettings(input: { provider: LLMProvider | "basic"; apiKey?: string; model?: string; baseUrl?: string }): Promise<ReturnType<typeof aiStatus>> {
  if (input.provider === "basic") {
    exec("DELETE FROM system_kv WHERE key = 'ai_settings'");
    cache = null;
    return aiStatus();
  }
  const previous = storedSettings();
  const apiKey = input.apiKey?.trim() || (previous?.provider === input.provider ? decryptSecret(previous.keyEnc) : "");
  if (!apiKey) throw badRequest("Paste the API key.");
  const settings: LLMSettings = { provider: input.provider, apiKey, model: input.model?.trim() || undefined, baseUrl: input.baseUrl?.trim() || undefined };
  try {
    const result = await createLLMEngine(settings).transform({ operation: "grammar", text: "hello there, this is a test", kind: "body" });
    if (!result.text) throw new Error("empty answer");
  } catch (err) {
    throw badRequest(`The key did not work: ${(err as Error).message}`);
  }
  const value: StoredSettings = { provider: settings.provider, keyEnc: encryptSecret(apiKey), model: settings.model, baseUrl: settings.baseUrl };
  exec(
    "INSERT INTO system_kv (key, value, updated_at) VALUES ('ai_settings', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [JSON.stringify(value), nowIso()],
  );
  cache = null;
  return aiStatus();
}

export const AI_DEFAULT_MODELS = DEFAULT_MODELS;

/** Tests can inject a fake engine (e.g. one that returns malicious or invalid output). */
export function setAIEngineForTests(engine: AIEngine | null): void {
  override = engine;
}
