/**
 * merge-fields.ts — Template placeholders such as {{first_name}}.
 *
 * Syntax:
 *   {{first_name}}            → replaced with the contact's first name
 *   {{first_name|there}}      → uses "there" when the first name is missing
 *   {{region}}                → custom spreadsheet field "region"
 *   {{unsubscribe_url}}       → special: filled in at SEND time with a signed link
 *
 * Shared by the browser (live preview, validation while typing) and the server
 * (draft generation, approval checks). Keeping one implementation guarantees that
 * what the user previews is exactly what gets sent.
 */

export const STANDARD_FIELDS = [
  "first_name",
  "last_name",
  "full_name",
  "email",
  "company",
  "job_title",
  "industry",
  "website",
] as const;

/** Fields filled by the system rather than from the contact. */
export const SYSTEM_FIELDS = ["sender_name", "unsubscribe_url"] as const;

/**
 * Fields a template can ask for that are not stored on the contact (e.g. the
 * influencer onboarding confirmation). The user fills them in the campaign
 * wizard; they are kept in the campaign's settings (PersonalizationConfig).
 *   CAMPAIGN_FIELDS  — entered once, the same for every recipient.
 *   RECIPIENT_FIELDS — entered separately for each recipient.
 */
export const CAMPAIGN_FIELDS = ["brand", "deliverables", "product"] as const;
export const RECIPIENT_FIELDS = ["commercial"] as const;

/** Which campaign-level and per-recipient fields a subject/body uses. */
export function campaignFieldsIn(text: string): { once: string[]; perRecipient: string[] } {
  const names = new Set(extractPlaceholders(text).map((p) => p.name));
  return {
    once: CAMPAIGN_FIELDS.filter((f) => names.has(f)),
    perRecipient: RECIPIENT_FIELDS.filter((f) => names.has(f)),
  };
}

export const FIELD_LABELS: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  email: "Email",
  company: "Company",
  job_title: "Job title",
  industry: "Industry",
  website: "Website",
  sender_name: "Your name",
  unsubscribe_url: "Unsubscribe link",
  brand: "Brand",
  deliverables: "Deliverables",
  product: "Product",
  commercial: "Commercial",
};

const PLACEHOLDER = /\{\{\s*([^{}|]*?)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g;
const VALID_NAME = /^[a-z][a-z0-9_]{0,40}$/;

export interface Placeholder {
  raw: string;
  name: string;
  fallback: string | null;
}

export function extractPlaceholders(text: string): Placeholder[] {
  const found: Placeholder[] = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    found.push({ raw: m[0], name: m[1].trim().toLowerCase(), fallback: m[2] !== undefined ? m[2] : null });
  }
  return found;
}

/** Problems with the placeholder syntax itself (independent of any contact). */
export function placeholderSyntaxErrors(text: string): string[] {
  const errors: string[] = [];
  const stripped = text.replace(PLACEHOLDER, "");
  if (stripped.includes("{{") || stripped.includes("}}")) {
    errors.push("A placeholder is not closed correctly — use the form {{field_name}}.");
  }
  for (const p of extractPlaceholders(text)) {
    if (!VALID_NAME.test(p.name)) errors.push(`"${p.raw}" is not a valid field name (use lowercase letters, numbers and _).`);
  }
  return [...new Set(errors)];
}

/** Placeholders whose field is neither standard, system, nor one of `customFields`. */
export function unknownPlaceholders(text: string, customFields: string[] = []): string[] {
  const allowed = new Set<string>([...STANDARD_FIELDS, ...SYSTEM_FIELDS, ...CAMPAIGN_FIELDS, ...RECIPIENT_FIELDS, ...customFields.map((f) => f.toLowerCase())]);
  return [...new Set(extractPlaceholders(text).map((p) => p.name).filter((n) => VALID_NAME.test(n) && !allowed.has(n)))];
}

export type MergeData = Record<string, string | undefined>;

export interface RenderResult {
  output: string;
  /** Fields that were used but had no value and no fallback (left as-is in output). */
  missing: string[];
  /** Fields that were filled from data (useful for the personalization summary). */
  used: string[];
}

/**
 * Replace placeholders with values. Missing values without a fallback are LEFT
 * IN PLACE (e.g. "{{company}}") so the quality checker can flag them — we never
 * silently produce "Hi ," style emails.
 * `preserve` lists fields to leave untouched (e.g. unsubscribe_url until send time).
 */
export function renderTemplate(text: string, data: MergeData, preserve: string[] = ["unsubscribe_url"]): RenderResult {
  const missing = new Set<string>();
  const used = new Set<string>();
  const output = text.replace(PLACEHOLDER, (raw, rawName: string, fallback?: string) => {
    const name = rawName.trim().toLowerCase();
    if (preserve.includes(name)) return raw;
    const value = (data[name] ?? "").trim();
    if (value) {
      used.add(name);
      return value;
    }
    if (fallback !== undefined) return fallback;
    missing.add(name);
    return raw;
  });
  return { output, missing: [...missing], used: [...used] };
}

/** Any {{...}} left in a finished draft (excluding fields that are filled at send time). */
export function unfilledPlaceholders(text: string, allowedAtSend: string[] = ["unsubscribe_url"]): string[] {
  return [...new Set(extractPlaceholders(text).map((p) => p.name).filter((n) => !allowedAtSend.includes(n)))];
}

export interface ContactLike {
  first_name?: string;
  last_name?: string;
  email?: string;
  company?: string;
  job_title?: string;
  industry?: string;
  website?: string;
  custom_fields?: Record<string, string>;
}

/** Build the merge-data dictionary for a contact (standard + custom fields). */
export function contactMergeData(contact: ContactLike, senderName = ""): MergeData {
  const data: MergeData = {};
  for (const [k, v] of Object.entries(contact.custom_fields ?? {})) data[k.toLowerCase()] = String(v ?? "");
  Object.assign(data, {
    first_name: contact.first_name ?? "",
    last_name: contact.last_name ?? "",
    full_name: [contact.first_name, contact.last_name].filter(Boolean).join(" "),
    email: contact.email ?? "",
    company: contact.company ?? "",
    job_title: contact.job_title ?? "",
    industry: contact.industry ?? "",
    website: contact.website ?? "",
    sender_name: senderName,
  });
  return data;
}
