/** Unit tests: campaign state machine, sending windows and retry backoff. */
import "../helpers/env";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_TRANSITIONS, canTransition, CAMPAIGN_STATUSES } from "../../src/shared/campaign-status";
import { isWithinWindow, nextAllowedTime } from "../../src/server/modules/queue/send-window";
import { backoffDelay, MAX_DELAY_MS } from "../../src/server/modules/queue/backoff";
import { classifyHttpError } from "../../src/server/email/provider";

describe("campaign state machine", () => {
  it("never allows skipping review or approval", () => {
    assert.equal(canTransition("draft", "queued"), false);
    assert.equal(canTransition("draft", "approved"), false);
    assert.equal(canTransition("generating", "approved"), false);
    assert.equal(canTransition("awaiting_review", "queued"), false);
    assert.equal(canTransition("awaiting_review", "scheduled"), false);
  });
  it("allows the normal path", () => {
    const path = ["draft", "generating", "awaiting_review", "approved", "queued", "sending", "completed"] as const;
    for (let i = 0; i < path.length - 1; i++) assert.ok(canTransition(path[i], path[i + 1]), `${path[i]} → ${path[i + 1]}`);
  });
  it("treats completed and cancelled as terminal", () => {
    assert.deepEqual(ALLOWED_TRANSITIONS.completed, []);
    assert.deepEqual(ALLOWED_TRANSITIONS.cancelled, []);
  });
  it("only references known statuses", () => {
    for (const [from, tos] of Object.entries(ALLOWED_TRANSITIONS)) {
      assert.ok(CAMPAIGN_STATUSES.includes(from as never));
      for (const t of tos) assert.ok(CAMPAIGN_STATUSES.includes(t));
    }
  });
});

describe("sending window", () => {
  const w = { timezone: "Asia/Kolkata", sendDays: [1, 2, 3, 4, 5], windowStart: "09:00", windowEnd: "17:00" };
  it("knows when a time is inside the window in the campaign's time zone", () => {
    // Monday 2026-10-19 04:00 UTC = 09:30 IST
    assert.ok(isWithinWindow(new Date("2026-10-19T04:00:00Z"), w));
    // Monday 12:00 UTC = 17:30 IST → outside
    assert.ok(!isWithinWindow(new Date("2026-10-19T12:00:00Z"), w));
  });
  it("moves a Saturday send to Monday 09:00 local", () => {
    const next = nextAllowedTime(new Date("2026-10-17T06:00:00Z"), w); // Saturday
    assert.equal(next.toISOString(), "2026-10-19T03:30:00.000Z"); // Monday 09:00 IST
  });
  it("returns the same instant when already allowed", () => {
    const t = new Date("2026-10-20T05:00:00Z");
    assert.equal(nextAllowedTime(t, w).getTime(), t.getTime());
  });
  it("handles daylight-saving zones", () => {
    const ny = { timezone: "America/New_York", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: "09:00", windowEnd: "10:00" };
    // 2026-11-01 is the DST change day in New York (UTC-4 → UTC-5): 09:00 local = 14:00 UTC
    assert.equal(nextAllowedTime(new Date("2026-11-01T11:00:00Z"), ny).toISOString(), "2026-11-01T14:00:00.000Z");
  });
  it("finds windows shorter than the 15-minute search step", () => {
    const short = { timezone: "Asia/Kolkata", sendDays: [1], windowStart: "12:35", windowEnd: "12:40" };
    // Monday 00:28 IST → Monday 12:35 IST the same day.
    assert.equal(nextAllowedTime(new Date("2026-11-01T18:58:00Z"), short).toISOString(), "2026-11-02T07:05:00.000Z");
    const oneMinute = { ...short, windowStart: "12:37", windowEnd: "12:38" };
    assert.equal(nextAllowedTime(new Date("2026-11-01T18:58:00Z"), oneMinute).toISOString(), "2026-11-02T07:07:00.000Z");
  });
  it("rejects an empty window", () => {
    assert.throws(() => nextAllowedTime(new Date(), { ...w, sendDays: [] }));
    assert.throws(() => nextAllowedTime(new Date(), { ...w, windowStart: "10:00", windowEnd: "09:00" }));
  });
});

describe("retry backoff and provider error classification", () => {
  it("grows exponentially, with jitter, capped at one hour", () => {
    const fixed = () => 0.5; // no jitter
    assert.equal(backoffDelay(1, fixed), 30_000);
    assert.equal(backoffDelay(2, fixed), 60_000);
    assert.equal(backoffDelay(4, fixed), 240_000);
    assert.equal(backoffDelay(30, fixed), MAX_DELAY_MS);
    const jittered = backoffDelay(3, () => 0.99);
    assert.ok(jittered > 120_000 && jittered <= 120_000 * 1.2);
  });
  it("respects Retry-After when larger", () => assert.equal(backoffDelay(1, () => 0.5, 90_000), 90_000));
  it("classifies HTTP errors", () => {
    assert.equal(classifyHttpError(429, "", "5").kind, "temporary");
    assert.equal(classifyHttpError(429, "", "5").retryAfterMs, 5000);
    assert.equal(classifyHttpError(503, "").kind, "temporary");
    assert.equal(classifyHttpError(401, "").kind, "auth");
    assert.equal(classifyHttpError(400, "bad recipient").kind, "permanent");
  });
});
