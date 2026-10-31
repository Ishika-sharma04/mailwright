/** Integration tests: CSV import pipeline, duplicate detection, error reporting. */
import "../helpers/env";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { freshDatabase, makeUser } from "../helpers/fixtures";
import { commitImport, listImportBatches, mapCsvRows, previewCsv, rowsFromPaste, validateRows } from "../../src/server/modules/contacts/import.service";
import { createContact, listContacts, exportContactsCsv } from "../../src/server/modules/contacts/contacts.service";
import { AppError } from "../../src/server/lib/errors";

const csv = readFileSync(new URL("../../sample-data/contacts-sample.csv", import.meta.url), "utf8");

describe("CSV import", () => {
  beforeEach(freshDatabase);

  it("suggests a column mapping, including custom fields", () => {
    const p = previewCsv(csv);
    assert.equal(p.totalRows, 10);
    assert.equal(p.suggestedMapping["Email Address"], "email");
    assert.equal(p.suggestedMapping["First Name"], "first_name");
    assert.equal(p.suggestedMapping["Title"], "job_title");
    assert.equal(p.suggestedMapping["Region"], "custom:region");
  });

  it("classifies every row: valid, invalid, duplicate, existing — none dropped", async () => {
    const u = await makeUser();
    createContact(u.id, { email: "peter.svensson@example.com", first_name: "", last_name: "", company: "", job_title: "", industry: "", website: "", notes: "", custom_fields: {} });
    const rows = mapCsvRows(csv, previewCsv(csv).suggestedMapping);
    const { rows: v, summary } = validateRows(u.id, rows);
    assert.equal(v.length, 10, "every row is reported");
    assert.equal(summary.invalid, 2); // julia.novak@example + empty email
    assert.equal(summary.duplicates, 1); // HANNAH.LEE@ (case-insensitive)
    assert.equal(summary.existing, 1); // peter already exists
    assert.equal(summary.valid, 6);
    assert.ok(v.find((r) => r.data.email === "team@quietpines.example.com")!.warnings.some((w) => /first name/i.test(w)));
    assert.equal(v.find((r) => r.data.email === "grace.nguyen@example.com")!.data.custom_fields.region, "West");
  });

  it("re-validates on commit and stores a full error report", async () => {
    const u = await makeUser();
    const rows = mapCsvRows(csv, previewCsv(csv).suggestedMapping);
    // A tampered client claims everything is fine — the server must not trust it.
    const result = commitImport(u.id, { source: "csv", filename: "contacts-sample.csv", rows, existingStrategy: "skip", tags: ["imported"], newListName: "Q4 leads" });
    assert.equal(result.imported, 7);
    assert.equal(result.skipped, 3);
    assert.equal(result.errors.length, 3);
    const batches = listImportBatches(u.id);
    assert.equal(batches[0].errors.length, 3, "errors are persisted for later review");
    const list = listContacts(u.id, { page: 1, pageSize: 50, tag: "imported" });
    assert.equal(list.total, 7);
    assert.ok(list.items.every((c) => c.lists.some((l) => l.name === "Q4 leads")));
  });

  it("updates existing contacts only when asked, keeping non-empty fields", async () => {
    const u = await makeUser();
    createContact(u.id, { email: "a@example.com", first_name: "Old", last_name: "", company: "KeepCo", job_title: "", industry: "", website: "", notes: "", custom_fields: {} });
    const rows = [{ email: "A@example.com", first_name: "New", last_name: "", company: "", job_title: "", industry: "", website: "", notes: "", custom_fields: {} }];
    assert.equal(commitImport(u.id, { source: "paste", filename: "", rows, existingStrategy: "skip", tags: [] }).updated, 0);
    assert.equal(commitImport(u.id, { source: "paste", filename: "", rows, existingStrategy: "update", tags: [] }).updated, 1);
    const c = listContacts(u.id, { page: 1, pageSize: 10 }).items[0];
    assert.equal(c.firstName, "New");
    assert.equal(c.company, "KeepCo");
  });

  it("parses pasted addresses and enforces size limits", async () => {
    const u = await makeUser();
    const { summary } = validateRows(u.id, rowsFromPaste("a@x.com, bad-address; Bob <b@y.com>\na@x.com"));
    assert.deepEqual([summary.valid, summary.invalid, summary.duplicates], [2, 1, 1]);
    assert.throws(() => previewCsv("email\n" + "x@y.com\n".repeat(6000)), AppError);
  });

  it("exports CSV with formula injection neutralised", async () => {
    const u = await makeUser();
    createContact(u.id, { email: "f@example.com", first_name: "=HYPERLINK(\"x\")", last_name: "", company: "", job_title: "", industry: "", website: "", notes: "", custom_fields: {} });
    assert.match(exportContactsCsv(u.id, {}), /'=HYPERLINK/);
  });
});
