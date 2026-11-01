/**
 * import.service.ts — CSV and pasted-address imports.
 *
 * THE FLOW (three steps, so nothing is imported without the user seeing it):
 *   1. preview  — parse the CSV, return headers, sample rows and a suggested
 *                 column → field mapping.
 *   2. validate — apply the mapping and classify EVERY row: valid, invalid
 *                 (bad email / missing email), duplicate within the file, or
 *                 already in contacts. Missing names are flagged as warnings.
 *                 The user can fix rows in the browser.
 *   3. commit   — the server RE-VALIDATES every row (never trusts the browser),
 *                 imports the valid ones and stores a full error report for the
 *                 rest in import_batches. Invalid rows are never silently dropped.
 *
 * LIMITS: CSV_MAX_BYTES and CSV_MAX_ROWS (config) protect the server from huge
 * uploads. The file is parsed as text; nothing in it is ever executed.
 */
import { z } from "zod";
import { config } from "../../config";
import { exec, many, one, parseJson, tx } from "../../db/database";
import { badRequest, validationError } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { parseCsv } from "../../../shared/csv";
import { emailFormatError, normalizeEmail, splitPastedEmails } from "../../../shared/email-validation";
import { CONTACT_FIELDS } from "../../../shared/constants";
import { nameFromEmail } from "../../../shared/name-from-email";
import { audit } from "../audit/audit.service";
import { addContactsToList, CUSTOM_FIELD_KEY, getListRow, setContactTags } from "./contacts.service";

/** Header aliases → canonical contact field. */
// Common spreadsheet header names → contact fields. Headers are compared with spaces and
// punctuation removed, so "First Name", "first_name" and "FirstName" all match.
const ALIASES: Record<string, (typeof CONTACT_FIELDS)[number]> = {
  email: "email", emailaddress: "email", mail: "email", workemail: "email",
  firstname: "first_name", first: "first_name", givenname: "first_name", fname: "first_name",
  lastname: "last_name", last: "last_name", surname: "last_name", familyname: "last_name", lname: "last_name",
  company: "company", companyname: "company", organization: "company", organisation: "company", business: "company", employer: "company",
  jobtitle: "job_title", title: "job_title", position: "job_title", role: "job_title",
  industry: "industry", sector: "industry", vertical: "industry",
  website: "website", url: "website", site: "website", web: "website", domain: "website",
  notes: "notes", note: "notes", comments: "notes", comment: "notes", research: "notes",
};

// Turn any header into a safe custom-field name: "Lead Source" → lead_source.
export const slugifyHeader = (h: string) =>
  h.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1").slice(0, 40) || "field";

/** Mapping value: a standard field, "custom:<key>", or "ignore". */
export const MappingSchema = z.record(z.string().max(60));
export type Mapping = z.infer<typeof MappingSchema>;

// First guess at the column mapping. Each standard field is used at most once; any other
// non-empty column becomes a custom field. The user can change every choice.
export function suggestMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<string>();
  for (const h of headers) {
    const key = h.toLowerCase().replace(/[^a-z]/g, "");
    const field = ALIASES[key];
    if (field && !used.has(field)) {
      mapping[h] = field;
      used.add(field);
    } else if (h.trim()) {
      mapping[h] = `custom:${slugifyHeader(h)}`;
    } else mapping[h] = "ignore";
  }
  return mapping;
}

function checkSize(csvText: string) {
  if (Buffer.byteLength(csvText) > config.CSV_MAX_BYTES) {
    throw badRequest(`The file is larger than ${Math.round(config.CSV_MAX_BYTES / 1024 / 1024)} MB. Split it into smaller files.`);
  }
}

// Step 1: parse the file and return headers, 5 sample rows, the row count and the suggested mapping.
export function previewCsv(csvText: string) {
  checkSize(csvText);
  const { headers, rows } = parseCsv(csvText, config.CSV_MAX_ROWS + 1);
  if (headers.length === 0) throw badRequest("The file appears to be empty.");
  if (rows.length > config.CSV_MAX_ROWS) throw badRequest(`The file has more than ${config.CSV_MAX_ROWS} rows. Split it into smaller files.`);
  if (new Set(headers).size !== headers.length) throw badRequest("Two columns have the same header name. Rename one of them and try again.");
  return { headers, sampleRows: rows.slice(0, 5), totalRows: rows.length, suggestedMapping: suggestMapping(headers) };
}

/** A contact candidate as it moves through validation (all strings). */
export const ImportRowSchema = z.object({
  email: z.string().max(320).default(""),
  first_name: z.string().max(100).default(""),
  last_name: z.string().max(100).default(""),
  company: z.string().max(200).default(""),
  job_title: z.string().max(200).default(""),
  industry: z.string().max(100).default(""),
  website: z.string().max(300).default(""),
  notes: z.string().max(5000).default(""),
  custom_fields: z.record(z.string().max(500)).default({}),
});
export type ImportRow = z.infer<typeof ImportRowSchema>;

export type RowStatus = "valid" | "invalid" | "duplicate_in_file" | "existing";
export interface ValidatedRow {
  rowNumber: number; // 1-based line number in the source (header excluded)
  data: ImportRow;
  status: RowStatus;
  errors: string[];
  warnings: string[];
}

// Step 2a: apply the user's mapping to every row, producing one contact candidate per row.
export function mapCsvRows(csvText: string, mapping: Mapping): ImportRow[] {
  checkSize(csvText);
  const { headers, rows } = parseCsv(csvText, config.CSV_MAX_ROWS + 1);
  if (rows.length > config.CSV_MAX_ROWS) throw badRequest(`The file has more than ${config.CSV_MAX_ROWS} rows.`);
  if (!Object.values(mapping).includes("email")) throw validationError("Map one column to Email — it is required.");
  return rows.map((cells) => {
    const row: ImportRow = ImportRowSchema.parse({});
    headers.forEach((h, i) => {
      const target = mapping[h] ?? "ignore";
      const value = (cells[i] ?? "").trim();
      if (target === "ignore" || !value) return;
      if (target.startsWith("custom:")) {
        const key = target.slice(7);
        if (CUSTOM_FIELD_KEY.test(key)) row.custom_fields[key] = value.slice(0, 500);
      } else if ((CONTACT_FIELDS as readonly string[]).includes(target)) {
        (row as unknown as Record<string, string>)[target] = value;
      }
    });
    return row;
  });
}

// Step 2b (paste): every address becomes a candidate with only the email filled in.
export function rowsFromPaste(text: string): ImportRow[] {
  if (text.length > 200_000) throw badRequest("Pasted text is too long. Use a CSV file instead.");
  const tokens = splitPastedEmails(text);
  if (tokens.length > config.CSV_MAX_ROWS) throw badRequest(`Too many addresses (max ${config.CSV_MAX_ROWS}).`);
  return tokens.map((email) => ImportRowSchema.parse({ email }));
}

/** Classify every row. Pure function of (rows, existing addresses). */
// Step 3: classify each row. Pure logic plus two lookups (existing contacts, suppressions).
// The order of checks matters: invalid email first, then duplicate-within-file, then already-exists.
export function validateRows(userId: string, rows: ImportRow[]): { rows: ValidatedRow[]; summary: Record<string, number> } {
  const existing = new Set(many<{ e: string }>("SELECT email_normalized AS e FROM contacts WHERE user_id = ?", [userId]).map((r) => r.e));
  const suppressed = new Set(many<{ e: string }>("SELECT email_normalized AS e FROM suppressions WHERE user_id = ?", [userId]).map((r) => r.e));
  const seen = new Map<string, number>();
  const out: ValidatedRow[] = rows.map((input, i) => {
    let data = input;
    const errors: string[] = [];
    const warnings: string[] = [];
    let status: RowStatus = "valid";
    const formatError = emailFormatError(data.email);
    if (formatError) {
      errors.push(formatError);
      status = "invalid";
    } else {
      const n = normalizeEmail(data.email);
      if (seen.has(n)) {
        status = "duplicate_in_file";
        errors.push(`Duplicate of row ${seen.get(n)} in this file.`);
      } else {
        seen.set(n, i + 1);
        if (existing.has(n)) {
          status = "existing";
          warnings.push("Already in your contacts.");
        }
      }
      if (suppressed.has(n)) warnings.push("This address is on your suppression list and will not be emailed.");
    }
    // New contact without a name: take it from the address (never overwrites a stored contact's name).
    if (status === "valid" && !data.first_name.trim() && !data.last_name.trim()) {
      const guess = nameFromEmail(data.email);
      data = { ...data, first_name: guess.firstName, last_name: guess.lastName };
    }
    if (!data.first_name.trim()) warnings.push("Missing first name — emails will use a neutral greeting.");
    if (!data.company.trim()) warnings.push("Missing company.");
    if (data.website && !/^(https?:\/\/)?[\w-]+(\.[\w-]+)+/i.test(data.website)) warnings.push("Website does not look like a valid URL.");
    return { rowNumber: i + 1, data, status, errors, warnings };
  });
  const summary = {
    total: out.length,
    valid: out.filter((r) => r.status === "valid").length,
    existing: out.filter((r) => r.status === "existing").length,
    invalid: out.filter((r) => r.status === "invalid").length,
    duplicates: out.filter((r) => r.status === "duplicate_in_file").length,
    missingName: out.filter((r) => !r.data.first_name.trim()).length,
    missingCompany: out.filter((r) => !r.data.company.trim()).length,
  };
  return { rows: out, summary };
}

export const CommitSchema = z.object({
  source: z.enum(["csv", "paste"]),
  filename: z.string().max(200).default(""),
  rows: z.array(ImportRowSchema).min(1).max(5000),
  /** What to do with rows whose email already exists: skip them or update the stored contact. */
  existingStrategy: z.enum(["skip", "update"]).default("skip"),
  listId: z.string().max(64).optional(),
  newListName: z.string().trim().max(100).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
});

// Step 4: import. Everything happens in ONE transaction, so a failure part-way leaves the
// database unchanged. Rows that are skipped are recorded with their reasons in import_batches.
export function commitImport(userId: string, input: z.infer<typeof CommitSchema>, ip?: string) {
  // Never trust the browser's classification — validate again on the server.
  const { rows } = validateRows(userId, input.rows);
  const ts = nowIso();
  const imported: string[] = [];
  let updated = 0;
  const errors: { rowNumber: number; email: string; reasons: string[] }[] = [];

  const batchId = newId();
  tx(() => {
    let listId = input.listId;
    if (listId) getListRow(userId, listId);
    if (!listId && input.newListName) {
      listId = newId();
      exec("INSERT INTO contact_lists (id, user_id, name, description, created_at) VALUES (?, ?, ?, '', ?)", [listId, userId, input.newListName, ts]);
    }
    const touched: string[] = [];
    for (const r of rows) {
      const d = r.data;
      if (r.status === "invalid" || r.status === "duplicate_in_file") {
        errors.push({ rowNumber: r.rowNumber, email: d.email, reasons: r.errors });
        continue;
      }
      const normalized = normalizeEmail(d.email);
      if (r.status === "existing") {
        const ex = one<{ id: string; custom_fields: string }>("SELECT id, custom_fields FROM contacts WHERE user_id = ? AND email_normalized = ?", [userId, normalized])!;
        if (input.existingStrategy === "update") {
          // Only overwrite fields the file actually provides (non-empty), merge custom fields.
          const merged = { ...parseJson<Record<string, string>>(ex.custom_fields, {}), ...d.custom_fields };
          exec(
            `UPDATE contacts SET
               first_name = CASE WHEN ? != '' THEN ? ELSE first_name END, last_name = CASE WHEN ? != '' THEN ? ELSE last_name END,
               company = CASE WHEN ? != '' THEN ? ELSE company END, job_title = CASE WHEN ? != '' THEN ? ELSE job_title END,
               industry = CASE WHEN ? != '' THEN ? ELSE industry END, website = CASE WHEN ? != '' THEN ? ELSE website END,
               notes = CASE WHEN ? != '' THEN ? ELSE notes END, custom_fields = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
            [d.first_name, d.first_name, d.last_name, d.last_name, d.company, d.company, d.job_title, d.job_title, d.industry, d.industry, d.website, d.website, d.notes, d.notes, JSON.stringify(merged), ts, ex.id, userId],
          );
          updated++;
          touched.push(ex.id);
        } else {
          errors.push({ rowNumber: r.rowNumber, email: d.email, reasons: ["Skipped: already in your contacts."] });
          touched.push(ex.id); // still add to the chosen list / tags
        }
        continue;
      }
      const id = newId();
      exec(
        `INSERT INTO contacts (id, user_id, email, email_normalized, first_name, last_name, company, job_title, industry, website, notes, custom_fields, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, d.email.trim(), normalized, d.first_name, d.last_name, d.company, d.job_title, d.industry, d.website, d.notes, JSON.stringify(d.custom_fields), input.source, ts, ts],
      );
      imported.push(id);
      touched.push(id);
    }
    if (listId && touched.length) addContactsToList(userId, listId, touched);
    if (input.tags.length) {
      for (const id of touched) {
        const current = many<{ name: string }>("SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ?", [id]).map((t) => t.name);
        setContactTags(userId, id, [...current, ...input.tags]);
      }
    }
    exec(
      `INSERT INTO import_batches (id, user_id, source, filename, total_rows, imported_count, updated_count, skipped_count, errors_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchId, userId, input.source, input.filename, rows.length, imported.length, updated, errors.length, JSON.stringify(errors), ts],
    );
    audit(userId, "contacts.imported", "import_batch", batchId, { imported: imported.length, updated, skipped: errors.length, source: input.source }, ip);
  });
  return { batchId, total: rows.length, imported: imported.length, updated, skipped: errors.length, errors };
}

export function listImportBatches(userId: string) {
  return many<Record<string, unknown>>(
    "SELECT * FROM import_batches WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
    [userId],
  ).map((b) => ({
    id: b.id,
    source: b.source,
    filename: b.filename,
    totalRows: b.total_rows,
    imported: b.imported_count,
    updated: b.updated_count,
    skipped: b.skipped_count,
    errors: parseJson(b.errors_json, []),
    createdAt: b.created_at,
  }));
}
