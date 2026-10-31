/**
 * rate-limit.ts — Fixed-window rate limiting for sensitive endpoints
 * (login, registration, AI generation, CSV import).
 *
 * LIMITATION (documented in README): counters live in process memory, which is
 * fine for a single local server. A multi-instance setup would move them to a
 * shared store such as Redis or a database table.
 */
import { tooManyRequests } from "../lib/errors";
import type { RequestContext } from "./router";

const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(name: string, max: number, windowMs: number) {
  return (ctx: RequestContext): void => {
    if (process.env.DISABLE_RATE_LIMIT === "1") return;
    // Key by user when signed in (fairer), otherwise by IP address.
    const key = `${name}:${ctx.user?.id ?? ctx.ip}`;
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    bucket.count++;
    if (bucket.count > max) throw tooManyRequests();
  };
}

export function resetRateLimitsForTests(): void {
  buckets.clear();
}
