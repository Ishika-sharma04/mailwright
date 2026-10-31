/**
 * Integration tests: the durable queue and worker — only approved messages,
 * duplicate-send prevention, retries, permanent failures, cancellation,
 * pausing, suppression at send time and sending limits. All sends use the
 * mock provider (the only provider connected in tests): nothing leaves the process.
 */
import "../helpers/env";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { exec, many, one } from "../../src/server/db/database";
import { freshDatabase, jobStatuses, makeUser, queuedCampaign } from "../helpers/fixtures";
import { claimNextJob, processJob, recoverStaleLocks, runWorkerOnce } from "../../src/server/modules/queue/worker";
import { cancelCampaign, cancelJobs, pauseCampaign, resumeCampaign } from "../../src/server/modules/campaigns/sending.service";
import { getCampaign } from "../../src/server/modules/campaigns/campaigns.service";
import { suppress, unsubscribeByToken, unsubscribeToken } from "../../src/server/modules/suppression/suppression.service";
import { advanceClockForTests } from "../../src/server/lib/ids";
import { mockProvider } from "../../src/server/email/mock-provider";
import { getSenderRecord } from "../../src/server/modules/senders/senders.service";

const outboxCount = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM mock_outbox")!.n;
const MINUTE = 60_000;

describe("queue and worker", () => {
  beforeEach(freshDatabase);

  it("sends every approved message exactly once and completes the campaign", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com", "b@example.com", "c@example.com"]);
    await runWorkerOnce();
    await runWorkerOnce(); // a second pass must not send anything again
    assert.deepEqual(jobStatuses(campaign.id), ["sent", "sent", "sent"]);
    assert.equal(outboxCount(), 3);
    const c = getCampaign(u.id, campaign.id);
    assert.equal(c.status, "completed");
    assert.equal(c.counts.simulatedSent, 3);
    assert.equal(c.counts.realSent, 0, "simulated sends are never reported as real");
    const body = one<{ text_body: string }>("SELECT text_body FROM mock_outbox LIMIT 1")!.text_body;
    assert.match(body, /\/u\/[\w-]+\.[\w-]+/, "unsubscribe link appended");
    assert.match(body, /1 Test Street/, "postal address footer appended");
  });

  it("cannot enqueue the same draft twice (unique idempotency key)", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com"]);
    const job = one<Record<string, string>>("SELECT * FROM email_jobs WHERE campaign_id = ?", [campaign.id])!;
    assert.throws(() =>
      exec(
        "INSERT INTO email_jobs (id, user_id, campaign_id, recipient_id, draft_id, step_number, status, run_at, idempotency_key, created_at, updated_at) VALUES ('dup', ?, ?, ?, ?, 0, 'queued', ?, ?, ?, ?)",
        [job.user_id, job.campaign_id, job.recipient_id, job.draft_id, job.run_at, job.idempotency_key, job.created_at, job.created_at],
      ),
    );
  });

  it("a job can only be claimed once, even if two workers race", async () => {
    const u = await makeUser();
    await queuedCampaign(u.id, ["a@example.com"]);
    const first = claimNextJob();
    const second = claimNextJob();
    assert.ok(first);
    assert.equal(second, null);
  });

  it("a retried send after a crash does not create a duplicate (provider idempotency)", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com"]);
    const job = claimNextJob()!;
    // Simulate: provider accepted the email, then the worker crashed before recording it.
    const sender = getSenderRecord(job.sender_account_id!)!;
    await mockProvider.send(sender, { to: "a@example.com", subject: "s", text: "t", html: "h", headers: {}, idempotencyKey: job.idempotency_key });
    exec("UPDATE email_jobs SET locked_at = ? WHERE id = ?", [new Date(Date.now() - 10 * MINUTE).toISOString(), job.id]);
    assert.equal(recoverStaleLocks(), 1);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id), ["sent"]);
    assert.equal(outboxCount(), 1, "still exactly one message");
  });

  it("marks a stale job 'unknown' (never resends) when the provider is not idempotent", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com"]);
    const job = claimNextJob()!;
    exec("UPDATE email_jobs SET provider = 'gmail', locked_at = ? WHERE id = ?", [new Date(Date.now() - 10 * MINUTE).toISOString(), job.id]);
    recoverStaleLocks();
    assert.deepEqual(jobStatuses(campaign.id), ["unknown"]);
  });

  it("retries temporary failures with backoff, then succeeds", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["first@flaky.test"]);
    await runWorkerOnce();
    const j = one<{ status: string; attempts: number; run_at: string; error_kind: string }>("SELECT * FROM email_jobs WHERE campaign_id = ?", [campaign.id])!;
    assert.equal(j.status, "queued");
    assert.equal(j.attempts, 1);
    assert.equal(j.error_kind, "temporary");
    assert.ok(new Date(j.run_at).getTime() > Date.now() + 20_000, "rescheduled into the future");
    advanceClockForTests(2 * MINUTE);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id), ["sent"]);
    assert.equal(outboxCount(), 1);
  });

  it("gives up after the retry limit", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["x@fail-temp.test"]);
    for (let i = 0; i < 6; i++) {
      await runWorkerOnce();
      advanceClockForTests(2 * 60 * MINUTE);
    }
    const j = one<{ status: string; attempts: number }>("SELECT status, attempts FROM email_jobs WHERE campaign_id = ?", [campaign.id])!;
    assert.equal(j.status, "failed");
    assert.equal(j.attempts, 5);
    assert.equal(outboxCount(), 0);
  });

  it("permanent failures are not retried and bounced addresses are suppressed", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["gone@bounce.test"]);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id), ["failed"]);
    assert.ok(one("SELECT 1 FROM suppressions WHERE email_normalized = 'gone@bounce.test' AND reason = 'bounced'"));
    assert.ok(one("SELECT 1 FROM delivery_events WHERE type = 'bounced' AND is_simulated = 1"));
  });

  it("cancels queued messages individually and in bulk", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com", "b@example.com", "c@example.com"]);
    const ids = many<{ id: string }>("SELECT id FROM email_jobs WHERE campaign_id = ? ORDER BY run_at", [campaign.id]).map((r) => r.id);
    assert.equal(cancelJobs(u.id, campaign.id, [ids[0]]).cancelled, 1);
    assert.equal(cancelCampaign(u.id, campaign.id).cancelledJobs, 2);
    await runWorkerOnce();
    assert.equal(outboxCount(), 0);
    assert.equal(getCampaign(u.id, campaign.id).status, "cancelled");
  });

  it("pause stops sending; resume continues", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com", "b@example.com"]);
    pauseCampaign(u.id, campaign.id);
    await runWorkerOnce();
    assert.equal(outboxCount(), 0);
    resumeCampaign(u.id, campaign.id);
    await runWorkerOnce();
    assert.equal(outboxCount(), 2);
  });

  it("re-checks suppression and unsubscribes immediately before sending", async () => {
    const u = await makeUser();
    const { campaign, contacts } = await queuedCampaign(u.id, ["a@example.com", "b@example.com"]);
    // a@ unsubscribes via the signed link; b@ is suppressed manually.
    assert.ok(unsubscribeByToken(unsubscribeToken(contacts[0].id)));
    suppress(u.id, "b@example.com", "manual");
    await runWorkerOnce();
    assert.equal(outboxCount(), 0);
    assert.deepEqual(jobStatuses(campaign.id), ["cancelled", "cancelled"]);
  });

  it("blocks a job whose draft was changed after it was queued", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com"]);
    exec("UPDATE email_drafts SET approval_status = 'pending' WHERE campaign_id = ?", [campaign.id]);
    const job = claimNextJob()!;
    assert.equal(await processJob(job), "blocked");
    assert.equal(outboxCount(), 0);
  });

  it("respects the delay between messages and the daily cap", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com", "b@example.com", "c@example.com"], 120);
    await runWorkerOnce();
    assert.equal(outboxCount(), 1, "the next two are not due yet");
    exec("UPDATE email_jobs SET run_at = ? WHERE status = 'queued'", [new Date(Date.now() - 1000).toISOString()]);
    await runWorkerOnce();
    assert.equal(outboxCount(), 1, "the 120s spacing is enforced even if run_at is due");
    exec("UPDATE campaigns SET max_per_day = 1, delay_seconds = 0 WHERE id = ?", [campaign.id]);
    advanceClockForTests(10 * MINUTE);
    await runWorkerOnce();
    assert.equal(outboxCount(), 1, "daily cap of 1 reached");
  });

  it("defers jobs outside the sending window instead of sending them", async () => {
    const u = await makeUser();
    const { campaign } = await queuedCampaign(u.id, ["a@example.com"]);
    const today = new Date().getUTCDay();
    exec("UPDATE campaigns SET send_days = ? WHERE id = ?", [JSON.stringify([(today + 2) % 7]), campaign.id]);
    await runWorkerOnce();
    assert.equal(outboxCount(), 0);
    const runAt = new Date(one<{ run_at: string }>("SELECT run_at FROM email_jobs WHERE campaign_id = ?", [campaign.id])!.run_at);
    assert.ok(runAt.getTime() > Date.now() + 3600_000, "moved to the next allowed day");
  });
});
