/** Unit tests: the email quality checker. */
import "../helpers/env";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, type DraftCheckInput } from "../../src/server/modules/campaigns/quality";
import { DEFAULT_PERSONALIZATION } from "../../src/shared/personalization";
import { hasBlocking } from "../../src/shared/quality";

const ok: DraftCheckInput = {
  subject: "Hello Ana", body: "Hi Ana,\n\nA note for Acme.\n\nBest,\nSam", stepNumber: 0, recipientEmail: "ana@acme.com",
  contactStatus: "active", suppressed: false, duplicateInCampaign: false, config: DEFAULT_PERSONALIZATION,
  sourceText: "Hi {{first_name}} A note for {{company}} Acme Ana", aiGenerated: true, missingInfo: [], hasPostalAddress: true,
};
const codes = (i: DraftCheckInput) => checkDraft(i).map((x) => x.code);

describe("quality checker", () => {
  it("passes a clean draft (only the informational unsubscribe note)", () => {
    assert.deepEqual(codes(ok), ["unsubscribe_footer"]);
    assert.equal(hasBlocking(checkDraft(ok)), false);
  });
  it("blocks unfilled placeholders, empty subject/body, invalid email, suppression", () => {
    assert.ok(codes({ ...ok, body: "Hi {{first_name}}" }).includes("unfilled_placeholder"));
    assert.ok(codes({ ...ok, subject: " " }).includes("empty_subject"));
    assert.ok(codes({ ...ok, body: "" }).includes("empty_body"));
    assert.ok(codes({ ...ok, recipientEmail: "bad@" }).includes("invalid_email"));
    assert.ok(codes({ ...ok, suppressed: true }).includes("suppressed"));
    assert.ok(codes({ ...ok, contactStatus: "unsubscribed" }).includes("unsubscribed"));
    assert.ok(codes({ ...ok, duplicateInCampaign: true }).includes("duplicate_recipient"));
    assert.ok(codes({ ...ok, body: "Hi {{first name}}" }).includes("invalid_variable"));
    assert.ok(codes({ ...ok, body: "Hi,\n\n[Write your update here.]" }).includes("template_instruction_left"));
    for (const bad of [{ ...ok, body: "" }, { ...ok, suppressed: true }]) assert.ok(hasBlocking(checkDraft(bad)));
  });
  it("blocks fake reply subjects on the first email", () => {
    assert.ok(codes({ ...ok, subject: "Re: our chat" }).includes("fake_reply_subject"));
    assert.ok(!codes({ ...ok, subject: "Re: our chat", stepNumber: 1 }).includes("fake_reply_subject"));
  });
  it("warns about unsupported claims, figures and links the user never provided", () => {
    const c = codes({ ...ok, body: "Hi Ana, as we discussed, we cut costs by 40% — see https://evil.example.org/x" });
    assert.ok(c.includes("unsupported_claim"));
    assert.ok(c.includes("unsupported_figures"));
    assert.ok(c.includes("unsupported_link"));
  });
  it("does not flag claims the user wrote themselves", () => {
    assert.ok(!codes({ ...ok, body: "As we discussed, here it is.", sourceText: "As we discussed, here it is." }).includes("unsupported_claim"));
  });
  it("flags malformed links, long emails, spammy phrases and avoided words", () => {
    assert.ok(codes({ ...ok, body: "Visit https://nodot now" }).includes("malformed_link"));
    assert.ok(codes({ ...ok, body: "word ".repeat(400) }).includes("too_long"));
    assert.ok(codes({ ...ok, body: "This is 100% free, act now!" }).includes("potentially_misleading"));
    assert.ok(codes({ ...ok, config: { ...DEFAULT_PERSONALIZATION, avoidPhrases: ["acme"] } }).includes("avoid_phrase_used"));
    assert.ok(codes({ ...ok, hasPostalAddress: false }).includes("missing_postal_address"));
  });
});
