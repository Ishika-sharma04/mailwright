/**
 * Sending through a Google Apps Script web app, against a FAKE script
 * (global fetch is replaced) — nothing here can reach Google.
 *
 * Covers: only script.google.com /exec links are accepted; the script is called
 * before saving and its Gmail address becomes the sender; wrong key and a Google
 * sign-in page (deployment not shared with "Anyone") are rejected; the link and
 * key are stored encrypted and never returned; the worker really sends the full
 * MIME message; error mapping (bad recipient → bounce + suppression, quota →
 * retry later, timeout after sending → unknown); reply detection.
 */
import "../helpers/env";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { one } from "../../src/server/db/database";
import { appsScriptProvider, classifyScriptFailure } from "../../src/server/email/apps-script-provider";
import { AppsScriptConnectSchema, connectAppsScript, getSenderRecord, listSenders } from "../../src/server/modules/senders/senders.service";
import { runWorkerOnce } from "../../src/server/modules/queue/worker";
import { appsScriptSource } from "../../src/shared/apps-script";
import { freshDatabase, jobStatuses, makeUser, queuedCampaign } from "../helpers/fixtures";
import { config, loadConfig } from "../../src/server/config";
import { ensureConfiguredAccount, parseTeamMembers } from "../../src/server/bootstrap";
import { authenticate, registerUser } from "../../src/server/modules/auth/auth.service";

const URL_ = "https://script.google.com/macros/s/AKfycbx_fake_deployment_id_1234567890/exec";
const KEY = "0123456789abcdef0123456789abcdef";
const GMAIL = "me@gmail.com";

/** Behaves like the deployed script in shared/apps-script.ts. */
function fakeScript() {
  const state = { sent: [] as Record<string, string>[], mode: "normal" as "normal" | "signin" | "timeout" | "forbidden", repliedFrom: new Set<string>() };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), URL_, "only the saved script URL is called");
    if (state.mode === "timeout") throw Object.assign(new Error("aborted"), { name: "AbortError" });
    if (state.mode === "signin") return new Response("<html>Sign in – Google Accounts</html>", { status: 200 });
    if (state.mode === "forbidden") return new Response("<!DOCTYPE html><html><head><script nonce=x>window['ppConfig']={}</script></head></html>", { status: 403 });
    const req = JSON.parse(String(init?.body));
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (req.key !== KEY) return json({ ok: false, kind: "auth", error: "Wrong key" });
    if (req.action === "verify") return json({ ok: true, email: GMAIL, remaining: 100, raw: true });
    if (req.action === "send") {
      if (req.to.startsWith("nobody@")) return json({ ok: false, kind: "recipient", error: "Invalid email: " + req.to });
      state.sent.push(req);
      return json({ ok: true, id: "msg-" + state.sent.length, threadId: "thread-1" });
    }
    if (req.action === "checkReply") return json(state.repliedFrom.has(req.from) ? { ok: true, replied: true, messageId: "r1", receivedAt: "2026-11-01T10:00:00.000Z" } : { ok: true, replied: false });
    return json({ ok: false, kind: "temporary", error: "Unknown action" });
  }) as typeof fetch;
  return { state, restore: () => (globalThis.fetch = realFetch) };
}

describe("Gmail via Apps Script sender", () => {
  let fake: ReturnType<typeof fakeScript>;
  beforeEach(() => {
    freshDatabase();
    fake = fakeScript();
  });
  afterEach(() => fake.restore());

  it("accepts only Apps Script web-app links", () => {
    assert.ok(AppsScriptConnectSchema.safeParse({ url: URL_, key: KEY }).success);
    assert.ok(AppsScriptConnectSchema.safeParse({ url: "https://script.google.com/a/macros/example.com/s/AKfycbx_fake_deployment_id_1234567890/exec", key: KEY }).success);
    for (const url of ["https://evil.example.com/macros/s/AKfycbx_fake_deployment_id_1234567890/exec", "http://script.google.com/macros/s/AKfycbx_fake_deployment_id_1234567890/exec", URL_.replace("/exec", "/dev")]) {
      assert.equal(AppsScriptConnectSchema.safeParse({ url, key: KEY }).success, false, url);
    }
  });

  it("checks the script before saving: wrong key and sign-in pages are rejected", async () => {
    const user = await makeUser();
    await assert.rejects(connectAppsScript(user.id, { url: URL_, key: "x".repeat(32), displayName: "" }), /rejected the secret key/);
    fake.state.mode = "signin";
    await assert.rejects(connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "" }), /Who has access: Anyone/);
    fake.state.mode = "forbidden"; // e.g. a company account shared only inside the company
    await assert.rejects(connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "" }), (e: Error) => e.message.includes("Google refused access to the script (403)") && e.message.includes('"Anyone"') && !e.message.includes("<!DOCTYPE"));
    assert.equal(one("SELECT 1 FROM sender_accounts WHERE provider = 'apps_script'"), undefined);
  });

  it("uses the script's Gmail address, stores link and key encrypted, and becomes the default", async () => {
    const user = await makeUser();
    const sender = await connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "Me" });
    assert.equal(sender.email, GMAIL);
    assert.equal(sender.isDefault, true);
    assert.equal(sender.supportsReplyDetection, true);
    const out = JSON.stringify(listSenders(user.id));
    assert.ok(!out.includes(KEY) && !out.includes("AKfycbx"), "key and link never in API output");
    const row = one<{ access_token_enc: string }>("SELECT access_token_enc FROM sender_accounts WHERE provider = 'apps_script'")!;
    assert.ok(!row.access_token_enc.includes(KEY) && !row.access_token_enc.includes("script.google.com"), "stored encrypted");
  });

  it("really sends the full message and bounces rejected recipients", async () => {
    const user = await makeUser();
    await connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "Me" });
    const { campaign } = await queuedCampaign(user.id, ["ana@example.com", "nobody@example.com"]);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id).sort(), ["failed", "sent"]);
    assert.equal(one<{ is_simulated: number }>("SELECT is_simulated FROM email_jobs WHERE campaign_id = ? AND status = 'sent'", [campaign.id])!.is_simulated, 0);
    const msg = fake.state.sent.find((m) => m.to === "ana@example.com")!;
    assert.match(msg.mime, /^From: Test User <me@gmail\.com>/m, "recipients see the account name, not the sender's display name");
    assert.match(msg.mime, /List-Unsubscribe: </);
    assert.ok(msg.idempotencyKey, "idempotency key passed so the script can drop repeats");
    assert.ok(one("SELECT 1 FROM suppressions WHERE email_normalized = 'nobody@example.com' AND reason = 'bounced'"), "bounced address suppressed");
  });

  it("never retries when the request timed out after it was sent", async () => {
    const user = await makeUser();
    await connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "Me" });
    fake.state.mode = "timeout";
    const { campaign } = await queuedCampaign(user.id, ["ana@example.com"]);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id), ["unknown"]);
  });

  it("maps script failures to safe retry decisions", () => {
    assert.equal(classifyScriptFailure({ kind: "auth", error: "Wrong key" }).kind, "auth");
    const quota = classifyScriptFailure({ kind: "quota", error: "Service invoked too many times for one day: email." });
    assert.equal(quota.kind, "temporary");
    assert.ok(quota.retryAfterMs! >= 3600_000);
    assert.equal(classifyScriptFailure({ kind: "recipient", error: "Invalid email" }).bounce, true);
    assert.equal(classifyScriptFailure({ kind: "temporary", error: "boom" }).kind, "temporary");
  });

  it("detects replies through the script", async () => {
    const user = await makeUser();
    const sender = await connectAppsScript(user.id, { url: URL_, key: KEY, displayName: "Me" });
    const account = getSenderRecord(sender.id)!;
    fake.state.repliedFrom.add("ana@example.com");
    assert.deepEqual(await appsScriptProvider.checkReply!(account, { from: "ana@example.com", since: "2026-11-01T00:00:00.000Z" }), {
      checked: true, replied: true, messageId: "r1", receivedAt: "2026-11-01T10:00:00.000Z",
    });
    assert.deepEqual(await appsScriptProvider.checkReply!(account, { from: "bo@example.com", since: "2026-11-01T00:00:00.000Z" }), { checked: true, replied: false });
  });

  it("recreates the admin account and its sender from .env after the database is wiped", async () => {
    Object.assign(config, { adminEmail: "boss@gmail.com", ADMIN_PASSWORD: "boss-password-1", ADMIN_NAME: "Boss", APPS_SCRIPT_URL: URL_, APPS_SCRIPT_KEY: KEY });
    try {
      await ensureConfiguredAccount();
      await ensureConfiguredAccount(); // second start: nothing duplicated
      const user = await authenticate({ email: "boss@gmail.com", password: "boss-password-1" });
      assert.equal(user.role, "admin");
      const senders = listSenders(user.id).filter((x) => x.provider === "apps_script");
      assert.equal(senders.length, 1);
      assert.equal(senders[0].isDefault, true);
      // The password in the server settings always wins, even for an existing account.
      Object.assign(config, { ADMIN_PASSWORD: "a-different-password" });
      await ensureConfiguredAccount();
      await authenticate({ email: "boss@gmail.com", password: "a-different-password" });
      await assert.rejects(authenticate({ email: "boss@gmail.com", password: "boss-password-1" }));
    } finally {
      Object.assign(config, { adminEmail: null, ADMIN_PASSWORD: "", ADMIN_NAME: "", APPS_SCRIPT_URL: "", APPS_SCRIPT_KEY: "" });
    }
  });

  it("recreates team members from TEAM_MEMBERS, each with their own sender", async () => {
    assert.deepEqual(parseTeamMembers(" a@x.com | pw-12345678 | Ann ;\nb@x.com|pw-87654321\n\n"), [
      { email: "a@x.com", password: "pw-12345678", name: "Ann", scriptUrl: "", scriptKey: "" },
      { email: "b@x.com", password: "pw-87654321", name: "", scriptUrl: "", scriptKey: "" },
    ]);
    // A long value that wrapped onto a second line in the hosting dashboard stays one entry.
    assert.deepEqual(parseTeamMembers("h@gmail.com | pw-12345678 | Harshita |\nhttps://script.google.com/macros/s/abc/exec | KEY1"), [
      { email: "h@gmail.com", password: "pw-12345678", name: "Harshita", scriptUrl: "https://script.google.com/macros/s/abc/exec", scriptKey: "KEY1" },
    ]);
    // The typo TEAM_MEMBER (no S) is accepted too.
    assert.equal(loadConfig({ TEAM_MEMBER: "x@y.com | pw-12345678", TEAM_MEMBERS: undefined }).TEAM_MEMBERS, "x@y.com | pw-12345678");
    // She signed up herself first, with another password, before being added to TEAM_MEMBERS.
    await registerUser({ name: "Harshita", email: "harshita@gmail.com", password: "her-own-old-pass" });
    Object.assign(config, { TEAM_MEMBERS: `harshita@gmail.com | harshita-pass-1 | Harshita | ${URL_} | ${KEY}` });
    try {
      await ensureConfiguredAccount();
      await ensureConfiguredAccount(); // second start: nothing duplicated
      const user = await authenticate({ email: "harshita@gmail.com", password: "harshita-pass-1" });
      assert.equal(user.role, "user", "team members are not admins");
      assert.equal(listSenders(user.id).filter((x) => x.provider === "apps_script").length, 1);
    } finally {
      Object.assign(config, { TEAM_MEMBERS: "" });
    }
  });

  it("the script shown to users carries the key and answers every action", () => {
    const code = appsScriptSource(KEY);
    assert.ok(code.includes(`const KEY = "${KEY}";`));
    for (const action of ['"verify"', '"send"', '"checkReply"']) assert.ok(code.includes(action), action);
    assert.doesNotThrow(() => new Function(code), "script is valid JavaScript");
  });
});
