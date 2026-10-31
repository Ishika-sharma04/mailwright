/** Integration tests: generation, review, approval rules and campaign state transitions. */
import "../helpers/env";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { exec, one } from "../../src/server/db/database";
import { freshDatabase, generatedCampaign, makeUser, ALWAYS_OPEN_WINDOW } from "../helpers/fixtures";
import { getCampaign, transition, backToEditing, duplicateCampaign } from "../../src/server/modules/campaigns/campaigns.service";
import { approveCampaign, approveDraft, bulkApprove, editDraft, listDrafts, regenerateDraft, revertDraft, skipDraft, draftVersions } from "../../src/server/modules/campaigns/review.service";
import { queueCampaign } from "../../src/server/modules/campaigns/sending.service";
import { getDefaultSenderId } from "../../src/server/modules/senders/senders.service";
import { suppress } from "../../src/server/modules/suppression/suppression.service";
import { setAIEngineForTests } from "../../src/server/ai/ai.service";
import { mockEngine } from "../../src/server/ai/mock-engine";
import { AIError } from "../../src/server/ai/engine";
import { AppError } from "../../src/server/lib/errors";

describe("campaign review and approval", () => {
  beforeEach(freshDatabase);

  it("generates one draft per recipient, preserving the original for comparison", async () => {
    const u = await makeUser("Sam Sender");
    const { campaign } = await generatedCampaign(u.id, ["a@example.com", "b@example.com", "c@example.com"]);
    const c = getCampaign(u.id, campaign.id);
    assert.equal(c.status, "awaiting_review");
    const drafts = listDrafts(u.id, campaign.id);
    assert.equal(drafts.length, 3);
    for (const d of drafts) {
      assert.equal(d.approvalStatus, "pending", "generation never approves");
      assert.match(d.originalBody, /A short note for Company \d/);
      assert.ok(d.isSimulatedAi, "mock output is labelled simulated");
      assert.doesNotMatch(d.body, /\{\{(?!unsubscribe_url)/, "no unfilled placeholders");
    }
    assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM email_jobs")!.n, 0, "nothing queued by generation");
  });

  it("flags missing data as a blocking error and refuses to approve it", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com"], { body: "Hi {{first_name}}, about {{favourite_tool}}.\n\nBest,\n{{sender_name}}" });
    const [d] = listDrafts(u.id, campaign.id);
    assert.ok(d.hasBlockingIssues);
    assert.ok(d.warnings.some((w) => w.code === "unfilled_placeholder"));
    assert.throws(() => approveDraft(u.id, d.id), (e: unknown) => e instanceof AppError && e.status === 409);
    assert.equal(bulkApprove(u.id, campaign.id, 0).blocked.length, 1);
    assert.throws(() => approveCampaign(u.id, campaign.id), /at least one/);
  });

  it("editing creates a new version, resets approval and re-opens review", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com", "b@example.com"]);
    bulkApprove(u.id, campaign.id, 0);
    approveCampaign(u.id, campaign.id);
    assert.equal(getCampaign(u.id, campaign.id).status, "approved");
    const [d] = listDrafts(u.id, campaign.id);
    const edited = editDraft(u.id, d.id, { subject: "New subject", body: "Hi there,\n\nEdited.\n\nBest,\nSam" });
    assert.equal(edited.version, 2);
    assert.equal(edited.approvalStatus, "pending");
    assert.equal(getCampaign(u.id, campaign.id).status, "awaiting_review", "approved campaign returns to review");
    // Older version cannot be approved.
    assert.throws(() => approveDraft(u.id, d.id), /older version/);
    // Revert restores v1's content as v3 (still needs approval).
    const reverted = revertDraft(u.id, edited.id);
    assert.equal(reverted.version, 3);
    assert.equal(reverted.subject, d.subject);
    assert.equal(reverted.approvalStatus, "pending");
    assert.equal(draftVersions(u.id, reverted.id).length, 3);
  });

  it("regenerating keeps the approval requirement", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com"]);
    const [d] = listDrafts(u.id, campaign.id);
    approveDraft(u.id, d.id);
    const r = await regenerateDraft(u.id, d.id, "make it warmer");
    assert.equal(r.approvalStatus, "pending");
    assert.equal(r.version, 2);
  });

  it("falls back to the template and says so when the AI fails", async () => {
    const u = await makeUser();
    setAIEngineForTests({ ...mockEngine, personalize: async () => { throw new AIError("provider down", true); } });
    const { campaign } = await generatedCampaign(u.id, ["a@example.com"]);
    const [d] = listDrafts(u.id, campaign.id);
    assert.equal(d.generatedBy, "merge-only");
    assert.ok(d.warnings.some((w) => w.code === "ai_failed"));
    assert.match(getCampaign(u.id, campaign.id).lastError ?? "", /failed/);
  });

  it("skipped recipients are never queued; suppression after approval blocks queueing", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com", "b@example.com", "c@example.com"]);
    const drafts = listDrafts(u.id, campaign.id);
    skipDraft(u.id, drafts[0].id);
    bulkApprove(u.id, campaign.id, 0);
    approveCampaign(u.id, campaign.id);
    suppress(u.id, "c@example.com", "manual");
    const r = queueCampaign(u.id, campaign.id, { mode: "now", ...ALWAYS_OPEN_WINDOW, delaySeconds: 0, maxPerDay: 100, senderAccountId: getDefaultSenderId(u.id)!, confirm: true });
    assert.equal(r.queued, 1, "only b@ is eligible");
    assert.ok(r.simulated);
  });

  it("enforces state transitions on the server", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com"]);
    assert.throws(() => transition(u.id, campaign.id, "queued"), (e: unknown) => e instanceof AppError && e.status === 409);
    assert.throws(() => transition(u.id, campaign.id, "completed"), AppError);
    backToEditing(u.id, campaign.id);
    assert.equal(getCampaign(u.id, campaign.id).status, "draft");
    assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM email_drafts WHERE campaign_id = ?", [campaign.id])!.n, 0);
  });

  it("duplicates a campaign as a fresh draft with eligible recipients", async () => {
    const u = await makeUser();
    const { campaign } = await generatedCampaign(u.id, ["a@example.com", "b@example.com"]);
    exec("UPDATE contacts SET status = 'unsubscribed' WHERE email = 'b@example.com'");
    const copy = duplicateCampaign(u.id, campaign.id);
    assert.equal(copy.status, "draft");
    assert.equal(copy.counts.recipients, 1);
  });
});
