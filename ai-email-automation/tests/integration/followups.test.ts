/**
 * Integration tests: follow-up automation and its stop conditions.
 * Time is advanced with the test clock; all sends use the mock provider.
 */
import "../helpers/env";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { exec, many, one } from "../../src/server/db/database";
import { ALWAYS_OPEN_WINDOW, freshDatabase, makeContacts, makeUser } from "../helpers/fixtures";
import { createCampaign, getCampaign, setRecipients, updateCampaign } from "../../src/server/modules/campaigns/campaigns.service";
import { startGeneration } from "../../src/server/modules/campaigns/generation.service";
import { approveCampaign, bulkApprove, listDrafts, skipDraft } from "../../src/server/modules/campaigns/review.service";
import { cancelCampaign, queueCampaign } from "../../src/server/modules/campaigns/sending.service";
import { saveWorkflow, simulateReply } from "../../src/server/modules/automation/followups.service";
import { getDefaultSenderId } from "../../src/server/modules/senders/senders.service";
import { runWorkerOnce, resetReplyScanTimerForTests } from "../../src/server/modules/queue/worker";
import { suppress } from "../../src/server/modules/suppression/suppression.service";
import { advanceClockForTests } from "../../src/server/lib/ids";

const DAY = 24 * 3600 * 1000;

async function campaignWithFollowUps(userId: string, emails: string[], opts: { stopOnReply?: boolean; approveFollowUps?: boolean } = {}) {
  const contacts = makeContacts(userId, emails);
  const c = createCampaign(userId, { name: "Follow-up test" });
  updateCampaign(userId, c.id, { subjectTemplate: "Hello {{first_name}}", bodyTemplate: "Hi {{first_name}},\n\nIntro.\n\nBest,\n{{sender_name}}" });
  setRecipients(userId, c.id, contacts.map((x) => x.id));
  saveWorkflow(userId, c.id, {
    enabled: true,
    stopOnReply: opts.stopOnReply ?? true,
    steps: [
      { delayDays: 3, subject: "Following up", body: "Hi {{first_name}},\n\nJust checking in.\n\nBest,\n{{sender_name}}" },
      { delayDays: 4, subject: "Closing the loop", body: "Hi {{first_name}},\n\nLast note.\n\nBest,\n{{sender_name}}" },
    ],
  });
  await startGeneration(userId, c.id).done;
  bulkApprove(userId, c.id, 0);
  if (opts.approveFollowUps !== false) bulkApprove(userId, c.id, "all");
  approveCampaign(userId, c.id);
  queueCampaign(userId, c.id, { mode: "now", ...ALWAYS_OPEN_WINDOW, delaySeconds: 0, maxPerDay: 1000, senderAccountId: getDefaultSenderId(userId)!, confirm: true });
  return { campaign: c, contacts };
}
const steps = (campaignId: string) => many<{ step_number: number; status: string; email: string }>(
  `SELECT j.step_number, j.status, c.email FROM email_jobs j JOIN campaign_recipients r ON r.id = j.recipient_id JOIN contacts c ON c.id = r.contact_id
    WHERE j.campaign_id = ? ORDER BY c.email, j.step_number`, [campaignId]);
const sentCount = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM mock_outbox")!.n;

describe("follow-up automation", () => {
  beforeEach(() => { freshDatabase(); resetReplyScanTimerForTests(); });

  it("generates reviewable drafts for each follow-up step", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com"]);
    assert.equal(listDrafts(u.id, campaign.id, 1).length, 1);
    assert.equal(listDrafts(u.id, campaign.id, 2).length, 1);
  });

  it("sends step 1 after the delay when no reply was detected, then step 2", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com"]);
    await runWorkerOnce();
    assert.equal(sentCount(), 1);
    assert.equal(getCampaign(u.id, campaign.id).status, "sending", "waiting for follow-ups, not completed");
    await runWorkerOnce();
    assert.equal(sentCount(), 1, "follow-up is not due yet");
    advanceClockForTests(3 * DAY + 60_000);
    await runWorkerOnce();
    assert.equal(sentCount(), 2);
    assert.ok(one("SELECT 1 FROM reply_checks"), "the mailbox was actually checked before sending");
    advanceClockForTests(4 * DAY + 60_000);
    await runWorkerOnce();
    assert.equal(sentCount(), 3);
    assert.equal(getCampaign(u.id, campaign.id).status, "completed");
  });

  it("stops follow-ups when a reply is detected", async () => {
    const u = await makeUser();
    const { campaign, contacts } = await campaignWithFollowUps(u.id, ["a@example.com", "b@example.com"]);
    await runWorkerOnce();
    advanceClockForTests(60_000);
    simulateReply(u.id, campaign.id, contacts[0].id);
    advanceClockForTests(3 * DAY);
    await runWorkerOnce();
    const s = steps(campaign.id);
    assert.deepEqual(s.filter((x) => x.email === "a@example.com").map((x) => x.status), ["sent", "cancelled"]);
    assert.deepEqual(s.filter((x) => x.email === "b@example.com").map((x) => x.status), ["sent", "sent", "queued"]);
    assert.equal(getCampaign(u.id, campaign.id).counts.replies, 1);
    assert.ok(one("SELECT 1 FROM reply_events WHERE is_simulated = 1"), "simulated replies are labelled");
  });

  it("stops follow-ups on unsubscribe, suppression and bounce", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com", "b@example.com", "c@bounce.test"]);
    await runWorkerOnce();
    suppress(u.id, "a@example.com", "unsubscribed");
    suppress(u.id, "b@example.com", "manual");
    advanceClockForTests(3 * DAY + 60_000);
    await runWorkerOnce();
    const s = steps(campaign.id);
    assert.deepEqual(s.map((x) => `${x.email}:${x.step_number}:${x.status}`), [
      "a@example.com:0:sent", "a@example.com:1:cancelled",
      "b@example.com:0:sent", "b@example.com:1:cancelled",
      "c@bounce.test:0:failed", // bounce → no follow-up is ever scheduled
    ]);
  });

  it("stops follow-ups when the campaign is cancelled", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com"]);
    await runWorkerOnce();
    cancelCampaign(u.id, campaign.id);
    advanceClockForTests(3 * DAY + 60_000);
    await runWorkerOnce();
    assert.equal(sentCount(), 1);
  });

  it("never sends an unapproved or skipped follow-up", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com"], { approveFollowUps: false });
    await runWorkerOnce();
    assert.equal(steps(campaign.id).length, 1, "no follow-up job without an approved draft");
    assert.equal(getCampaign(u.id, campaign.id).status, "completed");
  });

  it("holds follow-ups when the sender cannot check replies (never assumes 'no reply')", async () => {
    const u = await makeUser();
    const { campaign } = await campaignWithFollowUps(u.id, ["a@example.com"]);
    await runWorkerOnce();
    // Pretend the sender is a provider without reply detection (Resend).
    exec("UPDATE sender_accounts SET provider = 'resend' WHERE user_id = ?", [u.id]);
    advanceClockForTests(3 * DAY + 60_000);
    process.env.RESEND_API_KEY = "";
    await runWorkerOnce();
    const s = steps(campaign.id);
    assert.equal(s[1].status, "blocked");
    assert.match(one<{ last_error: string }>("SELECT last_error FROM email_jobs WHERE step_number = 1")!.last_error, /Reply detection is not available/);
    assert.equal(sentCount(), 1);
  });

  it("sends without checking only when the user explicitly disabled stop-on-reply", async () => {
    const u = await makeUser();
    const { campaign, contacts } = await campaignWithFollowUps(u.id, ["a@example.com"], { stopOnReply: false });
    await runWorkerOnce();
    exec("INSERT INTO mock_inbox (id, user_id, from_email, received_at) VALUES ('r1', ?, 'a@example.com', ?)", [u.id, new Date(Date.now() + 1000).toISOString()]);
    advanceClockForTests(3 * DAY + 60_000);
    await runWorkerOnce();
    assert.equal(steps(campaign.id)[1].status, "sent");
    assert.ok(contacts.length);
  });
});

describe("skipping a recipient", () => {
  beforeEach(freshDatabase);
  it("also skips their follow-ups", async () => {
    const u = await makeUser();
    const contacts = makeContacts(u.id, ["a@example.com", "b@example.com"]);
    const c = createCampaign(u.id, { name: "Skip test" });
    updateCampaign(u.id, c.id, { subjectTemplate: "Hi", bodyTemplate: "Hi {{first_name}},\n\nx\n\nBest,\n{{sender_name}}" });
    setRecipients(u.id, c.id, contacts.map((x) => x.id));
    saveWorkflow(u.id, c.id, { enabled: true, stopOnReply: true, steps: [{ delayDays: 2, subject: "F", body: "Hi {{first_name}}" }] });
    await startGeneration(u.id, c.id).done;
    skipDraft(u.id, listDrafts(u.id, c.id, 0)[0].id);
    assert.equal(listDrafts(u.id, c.id, 1)[0].approvalStatus, "skipped");
  });
});
