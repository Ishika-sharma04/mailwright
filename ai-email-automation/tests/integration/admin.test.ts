/**
 * Integration tests for the admin dashboard API over real HTTP:
 * only the ADMIN_EMAIL account is admin, everyone else is refused (403), the
 * admin can't disable themselves, disabling
 * an account, and that the overview numbers match what actually happened —
 * with simulated sends counted separately from real ones.
 */
import "../helpers/env";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { freshDatabase, queuedCampaign } from "../helpers/fixtures";
import { createApp } from "../../src/server/app";
import { config } from "../../src/server/config";
import { exec, one } from "../../src/server/db/database";
import { runWorkerOnce } from "../../src/server/modules/queue/worker";
import { aiStatus, getAIEngine, saveAISettings } from "../../src/server/ai/ai.service";

let server: Server;
let base = "";

class Client {
  cookie = "";
  async req(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { "X-Requested-With": "fetch", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const json = (await res.json().catch(() => ({}))) as { data?: any; error?: { code: string; message: string } };
    return { status: res.status, ...json };
  }
}

async function signUp(name: string) {
  const c = new Client();
  const r = await c.req("POST", "/api/auth/register", { name, email: `${name.toLowerCase()}@admin-test.dev`, password: "password123" });
  assert.equal(r.status, 200, JSON.stringify(r));
  return { client: c, user: r.data.user as { id: string; role: string; email: string } };
}

describe("Admin dashboard API", () => {
  let admin: Awaited<ReturnType<typeof signUp>>;
  let member: Awaited<ReturnType<typeof signUp>>;

  before(async () => {
    freshDatabase();
    config.adminEmail = "ada@admin-test.dev";
    server = createApp();
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    admin = await signUp("Ada");
    member = await signUp("Max");
  });
  after(() => {
    config.adminEmail = null;
    server.close();
  });

  it("makes only the ADMIN_EMAIL account admin", () => {
    assert.equal(admin.user.role, "admin");
    assert.equal(member.user.role, "user");
  });

  it("allows several admins when ADMIN_EMAIL lists more than one address", async () => {
    config.extraAdminEmails = ["zoe@admin-test.dev"];
    try {
      const zoe = await signUp("Zoe");
      assert.equal(zoe.user.role, "admin");
      assert.equal((await zoe.client.req("GET", "/api/admin/overview")).status, 200, "second admin can open the dashboard");
      assert.equal((await member.client.req("GET", "/api/admin/overview")).status, 403, "others still cannot");
    } finally {
      config.extraAdminEmails = [];
      exec("DELETE FROM users WHERE email = 'zoe@admin-test.dev'"); // later tests count the users
    }
  });

  it("refuses every admin endpoint to a normal user with 403", async () => {
    for (const [m, p, b] of [
      ["GET", "/api/admin/overview"],
      ["GET", "/api/admin/users"],
      ["GET", "/api/admin/health"],
      ["PATCH", `/api/admin/users/${admin.user.id}`, { disabled: true }],
    ] as const) {
      const r = await member.client.req(m, p, b);
      assert.equal(r.status, 403, `${m} ${p}`);
    }
  });

  it("refuses admin endpoints to signed-out visitors with 401", async () => {
    const r = await new Client().req("GET", "/api/admin/overview");
    assert.equal(r.status, 401);
  });

  it("does not let the admin disable themselves, and has no way to grant admin rights", async () => {
    const r1 = await admin.client.req("PATCH", `/api/admin/users/${admin.user.id}`, { disabled: true });
    assert.equal(r1.status, 400);
    // "role" is not an accepted field any more: the request is rejected as invalid.
    const r2 = await admin.client.req("PATCH", `/api/admin/users/${member.user.id}`, { role: "admin" });
    assert.equal(r2.status, 422);
    assert.equal((await member.client.req("GET", "/api/admin/overview")).status, 403);
  });

  it("lists users with search and filters", async () => {
    const all = await admin.client.req("GET", "/api/admin/users");
    assert.equal(all.data.total, 2);
    const found = await admin.client.req("GET", "/api/admin/users?search=max");
    assert.equal(found.data.items.length, 1);
    assert.equal(found.data.items[0].email, member.user.email);
    const adminRow = all.data.items.find((u: { email: string }) => u.email === "ada@admin-test.dev");
    assert.equal(adminRow.role, "admin");
  });

  it("follows ADMIN_EMAIL live: changing it moves admin rights on the next request", async () => {
    config.adminEmail = "max@admin-test.dev";
    assert.equal((await member.client.req("GET", "/api/admin/overview")).status, 200);
    assert.equal((await admin.client.req("GET", "/api/admin/overview")).status, 403);
    config.adminEmail = null;
    assert.equal((await member.client.req("GET", "/api/admin/overview")).status, 403, "no ADMIN_EMAIL = no admin");
    config.adminEmail = "ada@admin-test.dev";
  });

  it("counts simulated sends separately and never as real sends", async () => {
    await queuedCampaign(member.user.id, ["a@example.com", "b@example.com"]);
    await runWorkerOnce();
    const r = await admin.client.req("GET", "/api/admin/overview?range=7d");
    assert.equal(r.status, 200);
    assert.equal(r.data.kpis.sentSimulated, 2);
    assert.equal(r.data.kpis.sentReal, 0);
    assert.equal(r.data.kpis.users, 2);
    assert.equal(r.data.signups.length, 7, "one bucket per day, gaps filled with zero");
    const today = r.data.sends.at(-1);
    assert.equal(today.simulated, 2);
    assert.equal(today.real, 0);
    assert.equal(r.data.funnel.at(-1).count, 2, "funnel ends at 2 sent");
    assert.equal(r.data.topSenders[0].email, member.user.email);
    assert.equal(r.data.health.worker, "running", "the worker tick recorded a heartbeat");
  });

  it("disabling an account signs it out, blocks sign-in and pauses its sending", async () => {
    const { campaign } = await queuedCampaign(member.user.id, ["c@example.com"]);
    const r = await admin.client.req("PATCH", `/api/admin/users/${member.user.id}`, { disabled: true });
    assert.equal(r.status, 200);
    assert.ok(r.data.disabledAt);
    assert.equal((await member.client.req("GET", "/api/contacts")).status, 401, "existing session is gone");
    const login = await new Client().req("POST", "/api/auth/login", { email: member.user.email, password: "password123" });
    assert.equal(login.status, 403);
    assert.equal(login.error?.code, "ACCOUNT_DISABLED");
    assert.equal(one<{ status: string }>("SELECT status FROM campaigns WHERE id = ?", [campaign.id])?.status, "paused");

    const back = await admin.client.req("PATCH", `/api/admin/users/${member.user.id}`, { disabled: false });
    assert.equal(back.data.disabledAt, null);
    const ok = await new Client().req("POST", "/api/auth/login", { email: member.user.email, password: "password123" });
    assert.equal(ok.status, 200);
  });


  it("lets only the admin set the AI key; the key is tested, stored encrypted and never returned", async () => {
    const again = new Client();
    await again.req("POST", "/api/auth/login", { email: member.user.email, password: "password123" });
    assert.equal((await again.req("PUT", "/api/admin/ai", { provider: "gemini", apiKey: "x" })).status, 403);
    // Call the service directly with fetch mocked, so no real AI service is contacted.
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"text": "Hello there, this is a test."}' }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const status = await saveAISettings({ provider: "gemini", apiKey: "secret-gemini-key" });
      assert.equal(calls, 1, "the key was tested before saving");
      assert.equal(status.engine, "gemini");
      assert.equal(getAIEngine().simulated, false);
    } finally {
      globalThis.fetch = realFetch;
    }
    const row = one<{ value: string }>("SELECT value FROM system_kv WHERE key = 'ai_settings'");
    assert.ok(row && !row.value.includes("secret-gemini-key"), "stored encrypted");
    const shown = await admin.client.req("GET", "/api/admin/ai");
    assert.equal(shown.data.provider, "gemini");
    assert.ok(!JSON.stringify(shown).includes("secret-gemini-key"), "never sent to the browser");
    await saveAISettings({ provider: "basic" });
    assert.equal(aiStatus().simulated, true, "back to Basic AI");
  });

  it("refuses to save an AI key that doesn't work", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{"error":{"message":"API key not valid"}}', { status: 400 })) as unknown as typeof fetch;
    try {
      await assert.rejects(saveAISettings({ provider: "gemini", apiKey: "bad" }), /did not work/);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(one("SELECT 1 FROM system_kv WHERE key = 'ai_settings'"), undefined);
  });
});