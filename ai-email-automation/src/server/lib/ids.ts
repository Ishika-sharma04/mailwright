/**
 * ids.ts — Small helpers for identifiers and timestamps used across services.
 * Random UUIDs are unguessable, which matters because IDs appear in URLs.
 */
import { randomUUID } from "node:crypto";

export const newId = (): string => randomUUID();

/** Overridable clock so tests can simulate "4 days later" for follow-ups. */
let clockOffsetMs = 0;
export const now = (): Date => new Date(Date.now() + clockOffsetMs);
export const clockIso = (): string => now().toISOString();
export function advanceClockForTests(ms: number): void {
  clockOffsetMs += ms;
}
export function resetClockForTests(): void {
  clockOffsetMs = 0;
}

/** Current time as an ISO-8601 UTC string (the format stored in the database). Respects the test clock. */
export const nowIso = (): string => clockIso();
