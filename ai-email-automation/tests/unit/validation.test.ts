/** Unit tests: email validation, CSV parsing and merge fields. */
import "../helpers/env";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emailFormatError, isValidEmail, normalizeEmail, splitPastedEmails } from "../../src/shared/email-validation";
import { csvCell, parseCsv, toCsv } from "../../src/shared/csv";
import {
  contactMergeData, extractPlaceholders, placeholderSyntaxErrors, renderTemplate, unfilledPlaceholders, unknownPlaceholders,
} from "../../src/shared/merge-fields";

describe("email validation", () => {
  it("accepts common valid addresses", () => {
    for (const e of ["a@b.co", "first.last+tag@sub.example.com", "o'neil@example.ie", "UPPER@EXAMPLE.COM"]) assert.ok(isValidEmail(e), e);
  });
  it("rejects malformed addresses with a reason", () => {
    const cases: [string, RegExp][] = [
      ["", /empty/], ["no-at-sign.com", /'@'/], ["a@b", /top-level/], ["a b@c.com", /spaces/], ["a..b@c.com", /dots/],
      ["@c.com", /'@'/], ["a@-bad-.com", /invalid characters/], ["a@b.c", /Top-level/i],
    ];
    for (const [email, reason] of cases) {
      const err = emailFormatError(email);
      assert.ok(err, `${email} should be invalid`);
      assert.match(err!, reason);
    }
  });
  it("normalises for duplicate detection", () => assert.equal(normalizeEmail("  Ann@Example.COM "), "ann@example.com"));
  it("splits pasted lists including Name <email> form", () => {
    assert.deepEqual(splitPastedEmails("a@x.com, b@y.com;\nCarla <c@z.com>\n\n"), ["a@x.com", "b@y.com", "c@z.com"]);
  });
});

describe("CSV parser", () => {
  it("handles quotes, embedded commas/newlines, CRLF and BOM", () => {
    const csv = '﻿name,email,notes\r\n"Doe, Jane",jane@x.com,"line1\nline2"\r\nBob,bob@x.com,"say ""hi"""\r\n';
    const { headers, rows } = parseCsv(csv);
    assert.deepEqual(headers, ["name", "email", "notes"]);
    assert.deepEqual(rows, [["Doe, Jane", "jane@x.com", "line1\nline2"], ["Bob", "bob@x.com", 'say "hi"']]);
  });
  it("skips blank lines", () => assert.equal(parseCsv("a,b\n\n1,2\n,\n").rows.length, 1));
  it("escapes exports and neutralises spreadsheet formulas", () => {
    assert.equal(csvCell('He said "x", ok'), '"He said ""x"", ok"');
    assert.equal(csvCell("=SUM(A1)"), "'=SUM(A1)");
    assert.equal(toCsv(["a"], [["1"]]), "a\r\n1\r\n");
  });
});

describe("merge fields", () => {
  const data = contactMergeData({ first_name: "Ana", company: "Acme", custom_fields: { region: "West" } }, "Sam");
  it("replaces standard, custom and sender fields", () => {
    const r = renderTemplate("Hi {{first_name}} from {{ company }} in {{region}} — {{sender_name}}", data);
    assert.equal(r.output, "Hi Ana from Acme in West — Sam");
    assert.deepEqual(r.missing, []);
  });
  it("uses fallbacks and leaves truly missing fields in place", () => {
    const r = renderTemplate("Hi {{job_title|friend}} at {{industry}}", data);
    assert.equal(r.output, "Hi friend at {{industry}}");
    assert.deepEqual(r.missing, ["industry"]);
  });
  it("preserves {{unsubscribe_url}} until send time", () => {
    assert.equal(renderTemplate("Bye {{unsubscribe_url}}", data).output, "Bye {{unsubscribe_url}}");
    assert.deepEqual(unfilledPlaceholders("Bye {{unsubscribe_url}} {{company}}"), ["company"]);
  });
  it("detects syntax errors and unknown fields", () => {
    assert.ok(placeholderSyntaxErrors("Hi {{first_name").length > 0);
    assert.ok(placeholderSyntaxErrors("Hi {{First Name}}").length > 0);
    assert.deepEqual(placeholderSyntaxErrors("Hi {{first_name|there}}"), []);
    assert.deepEqual(unknownPlaceholders("{{first_name}} {{favourite_color}} {{region}}", ["region"]), ["favourite_color"]);
    assert.equal(extractPlaceholders("{{a|b c}}")[0].fallback, "b c");
  });
});
