/**
 * try-draft.ts — The campaign a visitor builds on the public "Try it" page
 * before having an account. It is kept in this browser tab only
 * (sessionStorage) and handed to the campaign wizard right after sign-in or
 * sign-up, so nothing they wrote is lost. It never reaches the server until
 * they are signed in.
 */
import type { PersonalizationConfig } from "../../shared/personalization";

export interface TryDraft {
  name: string;
  recipients: { email: string; firstName: string }[];
  message: { subject: string; body: string };
  style: Pick<PersonalizationConfig, "tone" | "maxWords" | "extraInstructions">;
}

const KEY = "mailwright.tryDraft";
let memory: TryDraft | null = null; // fallback when storage is blocked

export function saveTryDraft(d: TryDraft): void {
  memory = d;
  try { sessionStorage.setItem(KEY, JSON.stringify(d)); } catch { /* memory copy is enough for this tab */ }
}

export function loadTryDraft(): TryDraft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as TryDraft;
  } catch { /* fall back to the in-memory copy */ }
  return memory;
}

export function clearTryDraft(): void {
  memory = null;
  try { sessionStorage.removeItem(KEY); } catch { /* nothing stored */ }
}

/** Where to go after signing in: back to the visitor's campaign if they started one. */
export const afterSignInPath = (fallback: string) => (loadTryDraft() ? "/app/campaigns/new?from=try" : fallback);
