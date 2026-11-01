/**
 * contacts.service.ts — Contacts, tags and lists.
 *
 * DATA MODEL (see migrations/001):
 *   contacts ─< contact_tags >─ tags          (many-to-many)
 *   contacts ─< contact_list_members >─ contact_lists
 *   All three parent tables carry user_id; every query below filters on it.
 *
 * AUTHORIZATION: functions take the authenticated `userId` from the route and
 * include it in every WHERE clause. Ids that belong to someone else simply
 * "don't exist" (404), so a user cannot read, edit or delete another user's data.
 */
import { z } from "zod";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { conflict, notFound, validationError } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { emailFormatError, normalizeEmail } from "../../../shared/email-validation";
import { toCsv } from "../../../shared/csv";
import { nameFromEmail } from "../../../shared/name-from-email";
import { audit } from "../audit/audit.service";

// Helper for optional text fields: trimmed, length-limited, empty string when missing.
const text = (max: number) => z.string().trim().max(max).default("");
// Custom field names become merge fields ({{region}}), so they must be valid placeholder
// names: lowercase letter first, then letters, digits or underscores.
export const CUSTOM_FIELD_KEY = /^[a-z][a-z0-9_]{0,40}$/;

// Shape of a contact coming FROM the browser (create/update). Zod rejects anything
// else, so unexpected properties such as user_id or status can never be smuggled in.
export const ContactInputSchema = z.object({
  email: z.string().trim().min(1, "Email is required.").max(254),
  first_name: text(100),
  last_name: text(100),
  company: text(200),
  job_title: text(200),
  industry: text(100),
  website: text(300),
  notes: text(5000),
  custom_fields: z
    .record(z.string().max(500))
    .default({})
    .refine((obj) => Object.keys(obj).every((k) => CUSTOM_FIELD_KEY.test(k)), "Custom field names must use lowercase letters, numbers and _.")
    .refine((obj) => Object.keys(obj).length <= 30, "At most 30 custom fields."),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});
export type ContactInput = z.infer<typeof ContactInputSchema>;

// Exactly one row of the `contacts` table (snake_case, as stored).
export interface ContactRow {
  id: string;
  user_id: string;
  email: string;
  email_normalized: string;
  first_name: string;
  last_name: string;
  company: string;
  job_title: string;
  industry: string;
  website: string;
  notes: string;
  custom_fields: string;
  status: "active" | "unsubscribed" | "bounced";
  source: string;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

// What the API returns to the browser (camelCase, plus derived values like `suppressed`,
// `tags`, `lists` and `missingFields` that come from other tables).
export interface ContactDto {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  company: string;
  jobTitle: string;
  industry: string;
  website: string;
  notes: string;
  customFields: Record<string, string>;
  status: ContactRow["status"];
  source: string;
  isDemo: boolean;
  suppressed: boolean;
  tags: string[];
  lists: { id: string; name: string }[];
  missingFields: string[];
  createdAt: string;
  updatedAt: string;
}

// Fields flagged as "missing details" in the UI — personalisation is weaker without them.
const RECOMMENDED_FIELDS: (keyof ContactRow)[] = ["first_name", "company"];

// Convert a database row into the API shape.
export function toDto(r: ContactRow, extras: { tags?: string[]; lists?: { id: string; name: string }[]; suppressed?: boolean } = {}): ContactDto {
  return {
    id: r.id,
    email: r.email,
    firstName: r.first_name,
    lastName: r.last_name,
    company: r.company,
    jobTitle: r.job_title,
    industry: r.industry,
    website: r.website,
    notes: r.notes,
    customFields: parseJson(r.custom_fields, {}),
    status: r.status,
    source: r.source,
    isDemo: Boolean(r.is_demo),
    suppressed: extras.suppressed ?? false,
    tags: extras.tags ?? [],
    lists: extras.lists ?? [],
    missingFields: RECOMMENDED_FIELDS.filter((f) => !String(r[f] ?? "").trim()) as string[],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const ListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  tag: z.string().max(40).optional(),
  listId: z.string().max(64).optional(),
  status: z.enum(["active", "unsubscribed", "bounced", "suppressed"]).optional(),
  missing: z.enum(["first_name", "company", "any"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
});

/** Build WHERE clause + params for the contact filters (shared by list + export + "select all"). */
// Build the SQL WHERE clause for the contact filters. Values are always passed as
// parameters (the `?` placeholders), never pasted into the SQL string — that is what
// prevents SQL injection. `user_id = ?` is ALWAYS the first condition.
function filterSql(userId: string, q: Partial<z.infer<typeof ListQuerySchema>>) {
  const where = ["c.user_id = ?"];
  const params: (string | number)[] = [userId];
  if (q.search) {
    where.push("(c.email LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.company LIKE ? OR c.job_title LIKE ? OR c.industry LIKE ?)");
    const like = `%${q.search.replace(/[%_]/g, (m) => "\\" + m)}%`;
    params.push(like, like, like, like, like, like);
    where[where.length - 1] = where[where.length - 1].replace(/LIKE \?/g, "LIKE ? ESCAPE '\\'");
  }
  if (q.tag) {
    where.push("EXISTS (SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id AND t.name = ? AND t.user_id = c.user_id)");
    params.push(q.tag);
  }
  if (q.listId) {
    where.push("EXISTS (SELECT 1 FROM contact_list_members m JOIN contact_lists l ON l.id = m.list_id WHERE m.contact_id = c.id AND l.id = ? AND l.user_id = c.user_id)");
    params.push(q.listId);
  }
  if (q.status === "suppressed") {
    where.push("EXISTS (SELECT 1 FROM suppressions s WHERE s.user_id = c.user_id AND s.email_normalized = c.email_normalized)");
  } else if (q.status) {
    where.push("c.status = ?");
    params.push(q.status);
  }
  if (q.missing === "first_name") where.push("TRIM(c.first_name) = ''");
  if (q.missing === "company") where.push("TRIM(c.company) = ''");
  if (q.missing === "any") where.push("(TRIM(c.first_name) = '' OR TRIM(c.company) = '')");
  return { sql: where.join(" AND "), params };
}

// Add tags, lists and suppression status to a page of contacts using three queries in total
// (instead of three queries per contact — the classic "N+1 queries" problem).
function decorate(userId: string, rows: ContactRow[]): ContactDto[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  const tagRows = many<{ contact_id: string; name: string }>(
    `SELECT ct.contact_id, t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id IN (${placeholders}) ORDER BY t.name`,
    ids,
  );
  const listRows = many<{ contact_id: string; id: string; name: string }>(
    `SELECT m.contact_id, l.id, l.name FROM contact_list_members m JOIN contact_lists l ON l.id = m.list_id WHERE m.contact_id IN (${placeholders})`,
    ids,
  );
  const suppressed = new Set(
    many<{ email_normalized: string }>(
      `SELECT email_normalized FROM suppressions WHERE user_id = ? AND email_normalized IN (${placeholders})`,
      [userId, ...rows.map((r) => r.email_normalized)],
    ).map((r) => r.email_normalized),
  );
  return rows.map((r) =>
    toDto(r, {
      tags: tagRows.filter((t) => t.contact_id === r.id).map((t) => t.name),
      lists: listRows.filter((l) => l.contact_id === r.id).map((l) => ({ id: l.id, name: l.name })),
      suppressed: suppressed.has(r.email_normalized),
    }),
  );
}

// One page of contacts plus the total count (for pagination).
export function listContacts(userId: string, q: z.infer<typeof ListQuerySchema>) {
  const { sql, params } = filterSql(userId, q);
  const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM contacts c WHERE ${sql}`, params)?.n ?? 0;
  const rows = many<ContactRow>(`SELECT c.* FROM contacts c WHERE ${sql} ORDER BY c.created_at DESC, c.email LIMIT ? OFFSET ?`, [
    ...params,
    q.pageSize,
    (q.page - 1) * q.pageSize,
  ]);
  return { items: decorate(userId, rows), total, page: q.page, pageSize: q.pageSize };
}

/** All matching contact ids (used for "select all matching" bulk actions). */
export function matchingContactIds(userId: string, q: Partial<z.infer<typeof ListQuerySchema>>): string[] {
  const { sql, params } = filterSql(userId, q);
  return many<{ id: string }>(`SELECT c.id FROM contacts c WHERE ${sql}`, params).map((r) => r.id);
}

// Load one contact, but only if it belongs to this user. Otherwise throw 404 — we don't
// reveal whether someone else's id exists. Most other functions call this first.
export function getContactRow(userId: string, id: string): ContactRow {
  const row = one<ContactRow>("SELECT * FROM contacts WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw notFound("Contact");
  return row;
}

// Contact detail page: the contact, its sending history across campaigns, and detected replies.
export function getContact(userId: string, id: string) {
  const row = getContactRow(userId, id);
  const [dto] = decorate(userId, [row]);
  // Message history for this contact across campaigns.
  const history = many<Record<string, unknown>>(
    `SELECT j.id, j.status, j.step_number AS stepNumber, j.sent_at AS sentAt, j.is_simulated AS isSimulated, j.last_error AS lastError,
            j.run_at AS runAt, c.id AS campaignId, c.name AS campaignName
       FROM email_jobs j JOIN campaigns c ON c.id = j.campaign_id
       JOIN campaign_recipients r ON r.id = j.recipient_id
      WHERE r.contact_id = ? AND j.user_id = ? ORDER BY j.created_at DESC LIMIT 50`,
    [id, userId],
  );
  const replies = many<Record<string, unknown>>(
    "SELECT id, campaign_id AS campaignId, is_simulated AS isSimulated, received_at AS receivedAt FROM reply_events WHERE contact_id = ? AND user_id = ? ORDER BY received_at DESC",
    [id, userId],
  );
  return { contact: dto, history, replies };
}

// Create one contact. Duplicate detection compares the NORMALISED email (lower-case, trimmed),
// and the database also enforces UNIQUE(user_id, email_normalized) as a safety net.
export function createContact(userId: string, input: ContactInput, source: "manual" | "csv" | "paste" | "demo" = "manual"): ContactDto {
  const formatError = emailFormatError(input.email);
  if (formatError) throw validationError(formatError, { fields: [{ path: "email", message: formatError }] });
  const normalized = normalizeEmail(input.email);
  if (one("SELECT id FROM contacts WHERE user_id = ? AND email_normalized = ?", [userId, normalized])) {
    throw conflict(`A contact with the email ${input.email} already exists.`);
  }
  // No name given (e.g. added by email only): take it from the address, rahul.sharma@… → Rahul Sharma.
  if (!input.first_name.trim() && !input.last_name.trim()) {
    const guess = nameFromEmail(input.email);
    input = { ...input, first_name: guess.firstName, last_name: guess.lastName };
  }
  const id = newId();
  const ts = nowIso();
  tx(() => {
    exec(
      `INSERT INTO contacts (id, user_id, email, email_normalized, first_name, last_name, company, job_title, industry, website, notes, custom_fields, source, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, input.email.trim(), normalized, input.first_name, input.last_name, input.company, input.job_title, input.industry, input.website, input.notes, JSON.stringify(input.custom_fields), source, source === "demo", ts, ts],
    );
    if (input.tags?.length) setContactTags(userId, id, input.tags);
  });
  return getContact(userId, id).contact;
}

// Update a contact; changing the email to one another contact already uses is refused.
export function updateContact(userId: string, id: string, input: ContactInput): ContactDto {
  const existing = getContactRow(userId, id);
  const formatError = emailFormatError(input.email);
  if (formatError) throw validationError(formatError, { fields: [{ path: "email", message: formatError }] });
  const normalized = normalizeEmail(input.email);
  if (normalized !== existing.email_normalized && one("SELECT id FROM contacts WHERE user_id = ? AND email_normalized = ? AND id != ?", [userId, normalized, id])) {
    throw conflict(`Another contact already uses ${input.email}.`);
  }
  tx(() => {
    exec(
      `UPDATE contacts SET email = ?, email_normalized = ?, first_name = ?, last_name = ?, company = ?, job_title = ?, industry = ?, website = ?, notes = ?, custom_fields = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [input.email.trim(), normalized, input.first_name, input.last_name, input.company, input.job_title, input.industry, input.website, input.notes, JSON.stringify(input.custom_fields), nowIso(), id, userId],
    );
    if (input.tags) setContactTags(userId, id, input.tags);
  });
  return getContact(userId, id).contact;
}

// Bulk delete. Refused while any of these contacts has emails waiting in the queue, so a
// send can't lose its recipient half-way. Related rows are removed by ON DELETE CASCADE.
export function deleteContacts(userId: string, ids: string[]): number {
  if (ids.length === 0) return 0;
  // Contacts in a campaign that is actively sending cannot be deleted mid-flight.
  const busy = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM email_jobs j JOIN campaign_recipients r ON r.id = j.recipient_id
      WHERE j.user_id = ? AND j.status IN ('queued','processing') AND r.contact_id IN (${ids.map(() => "?").join(",")})`,
    [userId, ...ids],
  )?.n;
  if (busy) throw conflict("Some of these contacts have emails queued for sending. Cancel those messages first.");
  const n = exec(`DELETE FROM contacts WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [userId, ...ids]);
  audit(userId, "contacts.deleted", "contact", null, { count: n });
  return n;
}

// ------------------------------------------------------------------ Tags ----
// Return the id of a tag, creating it on first use (tags are per user).
function ensureTag(userId: string, name: string): string {
  const existing = one<{ id: string }>("SELECT id FROM tags WHERE user_id = ? AND name = ?", [userId, name]);
  if (existing) return existing.id;
  const id = newId();
  exec("INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)", [id, userId, name, nowIso()]);
  return id;
}

// Replace all of a contact's tags with the given names.
export function setContactTags(userId: string, contactId: string, names: string[]): void {
  tx(() => {
    exec("DELETE FROM contact_tags WHERE contact_id = ?", [contactId]);
    for (const name of [...new Set(names.map((n) => n.trim()).filter(Boolean))]) {
      exec("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) VALUES (?, ?)", [contactId, ensureTag(userId, name)]);
    }
  });
}

// Bulk-tag: ownership is checked for every id; INSERT OR IGNORE skips contacts that already have the tag.
export function addTagToContacts(userId: string, ids: string[], tag: string): number {
  return tx(() => {
    const tagId = ensureTag(userId, tag.trim());
    let n = 0;
    for (const id of ids) {
      getContactRow(userId, id); // ownership check for every id
      n += exec("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) VALUES (?, ?)", [id, tagId]);
    }
    return n;
  });
}

export function removeTagFromContacts(userId: string, ids: string[], tag: string): number {
  const t = one<{ id: string }>("SELECT id FROM tags WHERE user_id = ? AND name = ?", [userId, tag]);
  if (!t) return 0;
  return exec(`DELETE FROM contact_tags WHERE tag_id = ? AND contact_id IN (${ids.map(() => "?").join(",")})`, [t.id, ...ids]);
}

// All tags with the number of contacts carrying each (for the sidebar chips).
export function listTags(userId: string) {
  return many<{ name: string; count: number }>(
    "SELECT t.name, COUNT(ct.contact_id) AS count FROM tags t LEFT JOIN contact_tags ct ON ct.tag_id = t.id WHERE t.user_id = ? GROUP BY t.id ORDER BY t.name",
    [userId],
  );
}

// ----------------------------------------------------------------- Lists ----
// All lists with member counts.
export function listLists(userId: string) {
  return many<{ id: string; name: string; description: string; count: number; created_at: string }>(
    `SELECT l.id, l.name, l.description, l.created_at, COUNT(m.contact_id) AS count
       FROM contact_lists l LEFT JOIN contact_list_members m ON m.list_id = l.id
      WHERE l.user_id = ? GROUP BY l.id ORDER BY l.name`,
    [userId],
  ).map((l) => ({ id: l.id, name: l.name, description: l.description, count: l.count, createdAt: l.created_at }));
}

export function createList(userId: string, name: string, description = ""): { id: string; name: string } {
  if (one("SELECT id FROM contact_lists WHERE user_id = ? AND name = ?", [userId, name])) throw conflict(`A list named "${name}" already exists.`);
  const id = newId();
  exec("INSERT INTO contact_lists (id, user_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)", [id, userId, name, description, nowIso()]);
  return { id, name };
}

export function getListRow(userId: string, listId: string) {
  const row = one<{ id: string; name: string }>("SELECT id, name FROM contact_lists WHERE id = ? AND user_id = ?", [listId, userId]);
  if (!row) throw notFound("List");
  return row;
}

export function renameList(userId: string, listId: string, name: string, description?: string) {
  getListRow(userId, listId);
  exec("UPDATE contact_lists SET name = ?, description = COALESCE(?, description) WHERE id = ? AND user_id = ?", [name, description ?? null, listId, userId]);
}

export function deleteList(userId: string, listId: string): void {
  getListRow(userId, listId);
  exec("DELETE FROM contact_lists WHERE id = ? AND user_id = ?", [listId, userId]);
}

// Add contacts to a list after checking that both the list and every contact belong to this user.
export function addContactsToList(userId: string, listId: string, contactIds: string[]): number {
  getListRow(userId, listId);
  return tx(() => {
    let n = 0;
    for (const id of contactIds) {
      getContactRow(userId, id);
      n += exec("INSERT OR IGNORE INTO contact_list_members (list_id, contact_id, added_at) VALUES (?, ?, ?)", [listId, id, nowIso()]);
    }
    return n;
  });
}

export function removeContactsFromList(userId: string, listId: string, contactIds: string[]): number {
  getListRow(userId, listId);
  return exec(`DELETE FROM contact_list_members WHERE list_id = ? AND contact_id IN (${contactIds.map(() => "?").join(",")})`, [listId, ...contactIds]);
}

// ---------------------------------------------------------------- Export ----
// Export the filtered contacts as CSV, including custom fields as extra columns.
// csvCell() neutralises values starting with = + - @ so the file is safe to open in Excel.
export function exportContactsCsv(userId: string, q: Partial<z.infer<typeof ListQuerySchema>>): string {
  const { sql, params } = filterSql(userId, q);
  const rows = decorate(userId, many<ContactRow>(`SELECT c.* FROM contacts c WHERE ${sql} ORDER BY c.email`, params));
  const customKeys = [...new Set(rows.flatMap((r) => Object.keys(r.customFields)))].sort();
  const headers = ["email", "first_name", "last_name", "company", "job_title", "industry", "website", "notes", "status", "suppressed", "tags", "lists", ...customKeys];
  return toCsv(
    headers,
    rows.map((r) => [
      r.email, r.firstName, r.lastName, r.company, r.jobTitle, r.industry, r.website, r.notes, r.status,
      r.suppressed ? "yes" : "no", r.tags.join("; "), r.lists.map((l) => l.name).join("; "),
      ...customKeys.map((k) => r.customFields[k] ?? ""),
    ]),
  );
}

/** Custom field names in use across this user's contacts (for merge-field pickers). */
// All custom field names used by this user's contacts — they are offered as merge fields.
export function customFieldKeys(userId: string): string[] {
  const keys = new Set<string>();
  for (const r of many<{ custom_fields: string }>("SELECT custom_fields FROM contacts WHERE user_id = ? AND custom_fields != '{}'", [userId])) {
    for (const k of Object.keys(parseJson<Record<string, string>>(r.custom_fields, {}))) keys.add(k);
  }
  return [...keys].sort();
}
