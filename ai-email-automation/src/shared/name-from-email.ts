/**
 * name-from-email.ts — Guess a contact's name from their email address when
 * none was given, so "Hi {{first_name}}" greets them by name:
 *
 *   rahul.sharma@acme.com  → Rahul / Sharma
 *   priya_k99@gmail.com    → Priya / K
 *   anurag@startup.io      → Anurag
 *   info@company.com       → (nothing — a role address, not a person)
 *
 * Only letters are used (digits and "+tags" are dropped). When no sensible
 * name can be found, both parts stay empty and the template's fallback
 * ("there") or a neutral greeting is used instead.
 */

/** Shared mailboxes that belong to a team, not a person. */
const ROLE_NAMES = new Set([
  "admin", "accounts", "billing", "careers", "contact", "contactus", "enquiries", "enquiry", "hello", "help", "hi", "hr", "info",
  "jobs", "mail", "marketing", "media", "news", "newsletter", "noreply", "office", "orders", "press", "recruitment", "sales",
  "support", "team", "webmaster", "postmaster", "hiring", "talent",
]);

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

export function nameFromEmail(email: string): { firstName: string; lastName: string } {
  const local = email.trim().split("@")[0]?.split("+")[0] ?? "";
  const parts = local
    .split(/[._-]+/)
    .map((p) => p.replace(/[^a-z]/gi, ""))
    .filter(Boolean);
  const first = parts[0] ?? "";
  if (first.length < 2 || first.length > 30 || ROLE_NAMES.has(first.toLowerCase()) || ROLE_NAMES.has(local.replace(/[^a-z]/gi, "").toLowerCase())) {
    return { firstName: "", lastName: "" };
  }
  const last = parts[1] ?? "";
  return { firstName: capitalise(first), lastName: last.length <= 30 ? capitalise(last) : "" };
}
