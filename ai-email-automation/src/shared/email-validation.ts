/**
 * email-validation.ts — Email address syntax checks shared by browser and server.
 *
 * This checks FORMAT only. It cannot prove a mailbox exists (that needs a real
 * send or a verification service), and the UI says so. The rules are a
 * pragmatic subset of RFC 5321/5322 that rejects the mistakes people actually
 * make in spreadsheets: missing @, spaces, trailing dots, missing TLD, etc.
 */
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Returns null if valid, otherwise a human-readable reason. */
export function emailFormatError(raw: string): string | null {
  const email = raw.trim();
  if (!email) return "Email address is empty.";
  if (email.length > 254) return "Email address is too long.";
  if (/\s/.test(email)) return "Email address contains spaces.";
  const at = email.lastIndexOf("@");
  if (at < 1) return "Email address is missing the '@' or the part before it.";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64) return "The part before '@' is too long.";
  if (!LOCAL.test(local)) return "The part before '@' contains invalid characters or dots.";
  if (!domain) return "Email address is missing a domain after '@'.";
  const labels = domain.split(".");
  if (labels.length < 2) return "Domain is missing a top-level domain (e.g. .com).";
  if (labels.some((l) => !LABEL.test(l))) return "Domain contains invalid characters.";
  if (!/^[A-Za-z]{2,}$/.test(labels[labels.length - 1])) return "Top-level domain looks invalid.";
  return null;
}

export const isValidEmail = (email: string): boolean => emailFormatError(email) === null;

/**
 * Extract addresses from free text pasted by the user ("a@x.com, b@y.com; Name <c@z.com>").
 * Returns each token so invalid ones can be shown rather than silently dropped.
 */
export function splitPastedEmails(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const angle = t.match(/<([^>]+)>/);
      return angle ? angle[1].trim() : t;
    });
}
