/**
 * The influencer onboarding confirmation template: details entered once for the
 * campaign (brand, deliverables, product) and per recipient (commercial) are
 * filled into each draft, the text is sent exactly as written (no AI changes),
 * and a missing commercial blocks approval.
 */
import "../helpers/env";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { one } from "../../src/server/db/database";
import { createCampaign, setRecipients, updateCampaign } from "../../src/server/modules/campaigns/campaigns.service";
import { startGeneration } from "../../src/server/modules/campaigns/generation.service";
import { bulkApprove, listDrafts } from "../../src/server/modules/campaigns/review.service";
import { createContact } from "../../src/server/modules/contacts/contacts.service";
import { DEFAULT_PERSONALIZATION } from "../../src/shared/personalization";
import { campaignFieldsIn } from "../../src/shared/merge-fields";
import { freshDatabase, makeUser } from "../helpers/fixtures";

const contact = (userId: string, email: string) =>
  createContact(userId, { email, first_name: "", last_name: "", company: "", job_title: "", industry: "", website: "", notes: "", custom_fields: {} });

describe("Influencer onboarding confirmation template", () => {
  beforeEach(() => freshDatabase());

  it("asks for brand, deliverables and product once and the commercial per person", () => {
    const t = one<{ subject: string; body: string }>("SELECT subject, body FROM templates WHERE id = 'sys-influencer-onboarding'")!;
    assert.deepEqual(campaignFieldsIn(`${t.subject}\n${t.body}`), { once: ["brand", "deliverables", "product"], perRecipient: ["commercial"] });
  });

  it("fills every detail exactly, with the name taken from the email, and blocks a missing commercial", async () => {
    const user = await makeUser("Ishika");
    const t = one<{ subject: string; body: string }>("SELECT subject, body FROM templates WHERE id = 'sys-influencer-onboarding'")!;
    const priya = contact(user.id, "priya.verma@gmail.com");
    const rahul = contact(user.id, "rahul.k@gmail.com");
    const campaign = createCampaign(user.id, { name: "Onboarding" });
    updateCampaign(user.id, campaign.id, {
      subjectTemplate: t.subject,
      bodyTemplate: t.body,
      personalization: {
        ...DEFAULT_PERSONALIZATION,
        exact: true,
        fixedValues: { brand: "Glow Co", deliverables: "2 UGC and 2 month ad rights on each", product: "Vitamin C serum" },
        recipientValues: { [priya.id]: { commercial: "5000" } }, // Rahul's commercial left out on purpose
      },
    });
    setRecipients(user.id, campaign.id, [priya.id, rahul.id]);
    await startGeneration(user.id, campaign.id).done;

    const drafts = listDrafts(user.id, campaign.id);
    const p = drafts.find((d) => d.contact.email === "priya.verma@gmail.com")!;
    assert.equal(p.subject, "Onboarding confirmation: Glow Co campaign with FameBit Media");
    assert.match(p.body, /^Hi Priya,/);
    assert.match(p.body, /Deliverables: 2 UGC and 2 month ad rights on each\nProduct: Vitamin C serum\n\nCommercial: 5000 INR/);
    assert.match(p.body, /Best,\nIshika\nFameBit Pvt\. Ltd\.$/);
    assert.equal(p.generatedBy, "template", "sent exactly as written, no AI rewriting");
    assert.equal(p.body, p.originalBody);
    assert.ok(!p.warnings.some((w) => w.code === "too_long"), "no word-count warning for a fixed template");
    assert.equal(p.hasBlockingIssues, false);

    const r = drafts.find((d) => d.contact.email === "rahul.k@gmail.com")!;
    assert.match(r.body, /Commercial: \{\{commercial\}\} INR/);
    assert.equal(r.hasBlockingIssues, true, "a missing commercial must block approval");

    const result = bulkApprove(user.id, campaign.id, 0);
    assert.equal(result.approved, 1);
    assert.equal(result.blocked.length, 1);
  });
});
