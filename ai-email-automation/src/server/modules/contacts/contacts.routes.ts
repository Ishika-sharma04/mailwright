/**
 * contacts.routes.ts — HTTP endpoints for contacts, tags, lists and imports.
 * Every handler passes ctx.requireUser().id to the service; the service
 * enforces ownership on every row it touches.
 */
import { z } from "zod";
import { RawResponse, type Router } from "../../http/router";
import { rateLimit } from "../../http/rate-limit";
import * as contacts from "./contacts.service";
import * as imports from "./import.service";
import { loadDemoContacts } from "./demo-data";

const Ids = z.object({ ids: z.array(z.string().max(64)).min(1).max(5000) });
const IMPORT_BODY = 8 * 1024 * 1024;

export function registerContactRoutes(r: Router): void {
  const importLimit = rateLimit("import", 60, 60 * 60 * 1000);

  // --- Contacts -----------------------------------------------------------------
  // Pattern used by every handler in this project:
  //   ctx.requireUser().id  → who is asking (from the session cookie, never from the body)
  //   ctx.parse(Schema)     → validated request body (422 with field errors if invalid)
  //   service function      → does the work, always scoped to that user id
  // Note: literal paths like /export.csv are registered before /:id so they match first.
  r.get("/api/contacts", (ctx) => contacts.listContacts(ctx.requireUser().id, ctx.parseQuery(contacts.ListQuerySchema)));
  r.get("/api/contacts/export.csv", (ctx) => {
    const csv = contacts.exportContactsCsv(ctx.requireUser().id, ctx.parseQuery(contacts.ListQuerySchema.partial()));
    return new RawResponse(200, csv, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    });
  });
  r.post("/api/contacts/matching-ids", (ctx) => ({ ids: contacts.matchingContactIds(ctx.requireUser().id, ctx.parse(contacts.ListQuerySchema.partial())) }));
  r.get("/api/contacts/custom-fields", (ctx) => contacts.customFieldKeys(ctx.requireUser().id));
  r.post("/api/contacts/demo", (ctx) => ({ added: loadDemoContacts(ctx.requireUser().id) }));
  r.post("/api/contacts/bulk-delete", (ctx) => ({ deleted: contacts.deleteContacts(ctx.requireUser().id, ctx.parse(Ids).ids) }));
  r.post("/api/contacts/bulk-tag", (ctx) => {
    const body = ctx.parse(Ids.extend({ tag: z.string().trim().min(1).max(40), action: z.enum(["add", "remove"]) }));
    const userId = ctx.requireUser().id;
    return { changed: body.action === "add" ? contacts.addTagToContacts(userId, body.ids, body.tag) : contacts.removeTagFromContacts(userId, body.ids, body.tag) };
  });
  r.post("/api/contacts", (ctx) => contacts.createContact(ctx.requireUser().id, ctx.parse(contacts.ContactInputSchema)));
  r.get("/api/contacts/:id", (ctx) => contacts.getContact(ctx.requireUser().id, ctx.params.id));
  r.put("/api/contacts/:id", (ctx) => contacts.updateContact(ctx.requireUser().id, ctx.params.id, ctx.parse(contacts.ContactInputSchema)));
  r.delete("/api/contacts/:id", (ctx) => ({ deleted: contacts.deleteContacts(ctx.requireUser().id, [ctx.params.id]) }));

  // --- Tags and lists ------------------------------------------------------------
  r.get("/api/tags", (ctx) => contacts.listTags(ctx.requireUser().id));

  const ListInput = z.object({ name: z.string().trim().min(1).max(100), description: z.string().trim().max(300).default("") });
  r.get("/api/lists", (ctx) => contacts.listLists(ctx.requireUser().id));
  r.post("/api/lists", (ctx) => {
    const b = ctx.parse(ListInput);
    return contacts.createList(ctx.requireUser().id, b.name, b.description);
  });
  r.patch("/api/lists/:id", (ctx) => {
    const b = ctx.parse(ListInput);
    contacts.renameList(ctx.requireUser().id, ctx.params.id, b.name, b.description);
    return { ok: true };
  });
  r.delete("/api/lists/:id", (ctx) => {
    contacts.deleteList(ctx.requireUser().id, ctx.params.id);
    return { ok: true };
  });
  r.post("/api/lists/:id/members", (ctx) => ({ added: contacts.addContactsToList(ctx.requireUser().id, ctx.params.id, ctx.parse(Ids).ids) }));
  r.post("/api/lists/:id/members/remove", (ctx) => ({ removed: contacts.removeContactsFromList(ctx.requireUser().id, ctx.params.id, ctx.parse(Ids).ids) }));

  // ---- Imports: preview → validate → commit ----
  // --- Imports: preview → validate → commit ---------------------------------------
  // These accept larger bodies (CSV text) and are rate limited.
  r.post("/api/imports/preview", (ctx) => imports.previewCsv(ctx.parse(z.object({ csvText: z.string().min(1) })).csvText), { maxBodyBytes: IMPORT_BODY, rateLimit: importLimit });
  r.post(
    "/api/imports/validate",
    (ctx) => {
      const body = ctx.parse(
        z.union([
          z.object({ kind: z.literal("csv"), csvText: z.string().min(1), mapping: imports.MappingSchema }),
          z.object({ kind: z.literal("paste"), text: z.string().min(1) }),
          z.object({ kind: z.literal("rows"), rows: z.array(imports.ImportRowSchema).max(5000) }),
        ]),
      );
      const rows = body.kind === "csv" ? imports.mapCsvRows(body.csvText, body.mapping) : body.kind === "paste" ? imports.rowsFromPaste(body.text) : body.rows;
      return imports.validateRows(ctx.requireUser().id, rows);
    },
    { maxBodyBytes: IMPORT_BODY, rateLimit: importLimit },
  );
  r.post("/api/imports/commit", (ctx) => imports.commitImport(ctx.requireUser().id, ctx.parse(imports.CommitSchema), ctx.ip), { maxBodyBytes: IMPORT_BODY, rateLimit: importLimit });
  r.get("/api/imports", (ctx) => imports.listImportBatches(ctx.requireUser().id));
}
