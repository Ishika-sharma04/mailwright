/**
 * Integration tests over real HTTP: authentication, cross-user isolation,
 * CSRF protection, server-side state enforcement and webhook signatures.
 */
import "../helpers/env";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { freshDatabase } from "../helpers/fixtures";
import { createApp } from "../../src/server/app";

let server: Server;
let base = "";

class Client {
  cookie = "";
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Requested-With": "fetch" }) {
    const res = await fetch(base + path, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let json: { data?: any; error?: { code: string; message: string } } = {};
    try { json = JSON.parse(text); } catch { /* html or csv */ }
    return { status: res.status, ...json, text };
  }
}

async function signUp(name: string) {
  const c = new Client();
  const r = await c.req("POST", "/api/auth/register", { name, email: `${name.toLowerCase()}@test.dev`, password: "password123" });
  assert.equal(r.status, 200, JSON.stringify(r));
  return c;
}

describe("HTTP authorization and security", () => {
  let alice: Client, bob: Client;
  let aliceContact = "", aliceCampaign = "", aliceSender = "", aliceDraft = "";

  before(async () => {
    freshDatabase();
    server = createApp();
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    alice = await signUp("Alice");
    bob = await signUp("Bob");
    aliceContact = (await alice.req("POST", "/api/contacts", { email: "c1@example.com", first_name: "Cleo", company: "Co" })).data.id;
    aliceCampaign = (await alice.req("POST", "/api/campaigns", { name: "Alice campaign", templateId: "sys-business-intro" })).data.id;
    await alice.req("PUT", `/api/campaigns/${aliceCampaign}/recipients`, { contactIds: [aliceContact] });
    await alice.req("POST", `/api/campaigns/${aliceCampaign}/generate`);
    for (let i = 0; i < 50; i++) {
      const c = await alice.req("GET", `/api/campaigns/${aliceCampaign}`);
      if (c.data.status === "awaiting_review") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    aliceDraft = (await alice.req("GET", `/api/campaigns/${aliceCampaign}/drafts`)).data[0].id;
    aliceSender = (await alice.req("GET", "/api/senders")).data.accounts[0].id;
  });
  after(() => server.close());

  it("rejects unauthenticated API access", async () => {
    const anon = new Client();
    for (const path of ["/api/contacts", "/api/campaigns", `/api/drafts/${aliceDraft}`, "/api/senders"]) {
      assert.equal((await anon.req("GET", path)).status, 401, path);
    }
  });

  it("hides other users' contacts, campaigns, drafts and sender accounts (404, not 403)", async () => {
    for (const path of [`/api/contacts/${aliceContact}`, `/api/campaigns/${aliceCampaign}`, `/api/drafts/${aliceDraft}`, `/api/campaigns/${aliceCampaign}/jobs`]) {
      assert.equal((await bob.req("GET", path)).status, 404, path);
    }
    assert.equal((await bob.req("GET", "/api/contacts")).data.total, 0);
  });

  it("prevents cross-user modification", async () => {
    assert.equal((await bob.req("PUT", `/api/contacts/${aliceContact}`, { email: "hijack@example.com" })).status, 404);
    assert.equal((await bob.req("POST", `/api/drafts/${aliceDraft}/approve`)).status, 404);
    assert.equal((await bob.req("POST", "/api/contacts/bulk-delete", { ids: [aliceContact] })).data.deleted, 0);
    assert.equal((await bob.req("DELETE", `/api/senders/${aliceSender}`)).status, 404);
    // Bob cannot add Alice's contact to his campaign.
    const bobCampaign = (await bob.req("POST", "/api/campaigns", { name: "Bob" })).data.id;
    assert.equal((await bob.req("PUT", `/api/campaigns/${bobCampaign}/recipients`, { contactIds: [aliceContact] })).status, 404);
    // Bob cannot send using Alice's sender account.
    assert.equal((await bob.req("PATCH", `/api/campaigns/${bobCampaign}`, { senderAccountId: aliceSender })).status, 404);
  });

  it("ignores client-supplied ownership and approval fields", async () => {
    const r = await alice.req("PATCH", `/api/campaigns/${aliceCampaign}`, { status: "queued", userId: "someone-else", approval_status: "approved" });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, "awaiting_review", "status cannot be set directly");
  });

  it("refuses to queue a campaign that was not approved", async () => {
    const r = await alice.req("POST", `/api/campaigns/${aliceCampaign}/send`, {
      mode: "now", timezone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: "00:00", windowEnd: "24:00", delaySeconds: 0, maxPerDay: 10, senderAccountId: aliceSender, confirm: true,
    });
    assert.equal(r.status, 409);
    assert.match(r.error!.message, /approved/i);
  });

  it("blocks state-changing requests without the CSRF header", async () => {
    const r = await alice.req("POST", "/api/contacts", { email: "x@example.com" }, {});
    assert.equal(r.status, 403);
    assert.equal(r.error!.code, "CSRF_REJECTED");
  });

  it("sets a hardened session cookie and security headers", async () => {
    const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" }, body: JSON.stringify({ email: "alice@test.dev", password: "password123" }) });
    const cookie = res.headers.get("set-cookie")!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(res.headers.get("content-security-policy")!, /script-src 'self'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
  });

  it("returns the same error for unknown users and wrong passwords", async () => {
    const a = await new Client().req("POST", "/api/auth/login", { email: "alice@test.dev", password: "wrong-password" });
    const b = await new Client().req("POST", "/api/auth/login", { email: "nobody@test.dev", password: "wrong-password" });
    assert.equal(a.status, 401);
    assert.equal(a.error!.message, b.error!.message);
  });

  it("validates input with clear field errors", async () => {
    const r = await alice.req("POST", "/api/contacts", { email: "not-an-email" });
    assert.equal(r.status, 422);
    assert.match(r.error!.message, /@/);
  });

  it("verifies webhook signatures", async () => {
    const body = JSON.stringify({ events: [{ id: "e1", type: "delivered", messageId: "unknown" }] });
    const bad = await fetch(base + "/api/webhooks/email/resend", { method: "POST", body, headers: { "X-Webhook-Signature": "sha256=deadbeef" } });
    assert.equal(bad.status, 401);
    const sig = "sha256=" + createHmac("sha256", "whsec_test").update(body).digest("hex");
    const good = await fetch(base + "/api/webhooks/email/resend", { method: "POST", body, headers: { "X-Webhook-Signature": sig } });
    assert.equal(good.status, 200);
    assert.deepEqual((await good.json()).data, { accepted: 0, unmatched: 1 });
  });

  it("serves the public unsubscribe page without login and rejects forged tokens", async () => {
    const r = await new Client().req("GET", `/u/${aliceContact}.forged`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Link not valid/);
  });
});
