/**
 * backoff.ts — Exponential backoff for temporary send failures.
 * attempt 1 → ~30s, 2 → ~60s, 3 → ~2m, 4 → ~4m … capped at 1 hour, with ±20%
 * jitter so many failed jobs do not all retry at the same instant.
 */
export const BASE_DELAY_MS = 30_000;
export const MAX_DELAY_MS = 60 * 60 * 1000;

export function backoffDelay(attempt: number, random: () => number = Math.random, retryAfterMs?: number): number {
  const exp = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1));
  const jitter = 1 + (random() * 0.4 - 0.2);
  return Math.max(retryAfterMs ?? 0, Math.round(exp * jitter));
}
