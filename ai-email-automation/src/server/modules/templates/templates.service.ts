/**
 * templates.service.ts — Template library (system + user templates).
 *
 * System templates (user_id NULL, is_system = 1) are visible to everyone and
 * read-only; users duplicate them to edit. User templates are private to their
 * owner — every query filters on user_id.
 *
 * Placeholders are validated on save: broken syntax is rejected; unknown field
 * names are returned as warnings (they may be custom fields not imported yet).
 */
import { z } from "zod";
import { exec, many, one } from "../../db/database";
import { forbidden, notFound, validationError } from "../../lib/errors";
import { newId, nowIso } from "../../lib/ids";
import { TEMPLATE_CATEGORIES } from "../../../shared/constants";
import { placeholderSyntaxErrors, unknownPlaceholders } from "../../../shared/merge-fields";
import { htmlToText } from "../../../shared/email-html";
import { audit } from "../audit/audit.service";
import { customFieldKeys } from "../contacts/contacts.service";
import { DEFAULT_TEMPLATES } from "./default-templates";

export const TemplateInputSchema = z.object({
  name: z.string().trim().min(1, "Give the template a name.").max(120),
  category: z.enum(TEMPLATE_CATEGORIES),
  subject: z.string().trim().min(1, "Subject is required.").max(250),
  body: z.string().trim().min(1, "Body is required.").max(20000),
  description: z.string().trim().max(300).default(""),
});
export type TemplateInput = z.infer<typeof TemplateInputSchema>;

interface TemplateRow {
  id: string;
  user_id: string | null;
  name: string;
  category: string;
  subject: string;
  body: string;
  description: string;
  is_system: number;
  created_at: string;
  updated_at: string;
}

const toDto = (r: TemplateRow) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  subject: r.subject,
  body: r.body,
  description: r.description,
  isSystem: Boolean(r.is_system),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export type TemplateDto = ReturnType<typeof toDto>;

/** Insert/refresh built-in templates. Safe to call on every startup. */
export function seedSystemTemplates(): void {
  const ts = nowIso();
  for (const t of DEFAULT_TEMPLATES) {
    exec(
      `INSERT INTO templates (id, user_id, name, category, subject, body, description, is_system, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category, subject = excluded.subject,
         body = excluded.body, description = excluded.description`,
      [t.id, t.name, t.category, t.subject, t.body, t.description, ts, ts],
    );
  }
}

export function listTemplates(userId: string, q: { search?: string; category?: string } = {}) {
  const params: string[] = [userId];
  let where = "(user_id = ? OR is_system = 1)";
  if (q.category) {
    where += " AND category = ?";
    params.push(q.category);
  }
  if (q.search) {
    where += " AND (name LIKE ? OR subject LIKE ? OR body LIKE ? OR description LIKE ?)";
    const like = `%${q.search}%`;
    params.push(like, like, like, like);
  }
  return many<TemplateRow>(`SELECT * FROM templates WHERE ${where} ORDER BY is_system ASC, updated_at DESC`, params).map(toDto);
}

/** Readable template: own or system. */
export function getTemplate(userId: string, id: string): TemplateDto {
  const row = one<TemplateRow>("SELECT * FROM templates WHERE id = ? AND (user_id = ? OR is_system = 1)", [id, userId]);
  if (!row) throw notFound("Template");
  return toDto(row);
}

function getOwnTemplate(userId: string, id: string): TemplateRow {
  const row = one<TemplateRow>("SELECT * FROM templates WHERE id = ? AND (user_id = ? OR is_system = 1)", [id, userId]);
  if (!row) throw notFound("Template");
  if (row.is_system) throw forbidden("Built-in templates are read-only. Duplicate it to make your own copy.");
  return row;
}

/** Validate placeholders. Throws on syntax errors; returns warnings for unknown fields. */
export function checkTemplatePlaceholders(userId: string, subject: string, body: string): string[] {
  const syntax = [...placeholderSyntaxErrors(subject), ...placeholderSyntaxErrors(body)];
  if (syntax.length) throw validationError(syntax[0], { fields: syntax.map((m) => ({ path: "body", message: m })) });
  const unknown = unknownPlaceholders(`${subject}\n${body}`, customFieldKeys(userId));
  return unknown.map((f) => `{{${f}}} is not a standard field and none of your contacts have a custom field called "${f}" yet.`);
}

/** Templates pasted as HTML are converted to clean text (we never store raw HTML). */
const cleanBody = (body: string) => (/<\/?[a-z][\s\S]*>/i.test(body) ? htmlToText(body) : body);

export function createTemplate(userId: string, input: TemplateInput) {
  const body = cleanBody(input.body);
  const warnings = checkTemplatePlaceholders(userId, input.subject, body);
  const id = newId();
  const ts = nowIso();
  exec(
    "INSERT INTO templates (id, user_id, name, category, subject, body, description, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
    [id, userId, input.name, input.category, input.subject, body, input.description, ts, ts],
  );
  audit(userId, "template.created", "template", id);
  return { template: getTemplate(userId, id), warnings };
}

export function updateTemplate(userId: string, id: string, input: TemplateInput) {
  getOwnTemplate(userId, id);
  const body = cleanBody(input.body);
  const warnings = checkTemplatePlaceholders(userId, input.subject, body);
  exec(
    "UPDATE templates SET name = ?, category = ?, subject = ?, body = ?, description = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [input.name, input.category, input.subject, body, input.description, nowIso(), id, userId],
  );
  return { template: getTemplate(userId, id), warnings };
}

export function duplicateTemplate(userId: string, id: string) {
  const src = getTemplate(userId, id);
  return createTemplate(userId, {
    name: `${src.name} (copy)`.slice(0, 120),
    category: src.category as TemplateInput["category"],
    subject: src.subject,
    body: src.body,
    description: src.description,
  });
}

export function deleteTemplate(userId: string, id: string): void {
  getOwnTemplate(userId, id);
  exec("DELETE FROM templates WHERE id = ? AND user_id = ?", [id, userId]);
  audit(userId, "template.deleted", "template", id);
}
