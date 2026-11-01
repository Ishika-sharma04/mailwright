/**
 * Guessing a contact's name from their email address (shared/name-from-email.ts).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nameFromEmail } from "../../src/shared/name-from-email";

describe("nameFromEmail", () => {
  const cases: [string, string, string][] = [
    ["rahul.sharma@acme.com", "Rahul", "Sharma"],
    ["PRIYA_K99@gmail.com", "Priya", "K"],
    ["anurag@startup.io", "Anurag", ""],
    ["ishikasharma0425@gmail.com", "Ishikasharma", ""],
    ["neha-verma+jobs@x.in", "Neha", "Verma"],
    ["info@company.com", "", ""],
    ["no-reply@company.com", "", ""],
    ["hr.team@company.com", "", ""],
    ["12345@numbers.com", "", ""],
    ["a.b@x.com", "", ""],
  ];
  for (const [email, first, last] of cases) {
    it(`${email} → "${first}" "${last}"`, () => {
      assert.deepEqual(nameFromEmail(email), { firstName: first, lastName: last });
    });
  }
});
