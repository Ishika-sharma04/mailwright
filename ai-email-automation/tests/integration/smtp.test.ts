/**
 * Sending with an app password (SMTP), against a LOCAL fake mail server —
 * nothing here can reach a real mailbox.
 *
 * Covers: TLS on connect (port-465 style) and STARTTLS; AUTH PLAIN and LOGIN;
 * refusing to send a password without encryption; Gmail app-password format
 * check; the password is verified before saving, stored encrypted and never
 * returned; the worker really sends (is_simulated = 0); dot-stuffing; error
 * mapping (bad password → auth, unknown recipient → bounce + suppression,
 * Gmail daily limit → retry later, connection lost after the message → unknown,
 * never retried).
 */
import "../helpers/env";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { one } from "../../src/server/db/database";
import { smtpSend, smtpVerify, SmtpError } from "../../src/server/email/smtp-client";
import { setSmtpTestServer, classifySmtpError } from "../../src/server/email/smtp-provider";
import { connectSmtp, listSenders } from "../../src/server/modules/senders/senders.service";
import { runWorkerOnce } from "../../src/server/modules/queue/worker";
import { freshDatabase, jobStatuses, makeUser, queuedCampaign } from "../helpers/fixtures";
import { startFakeSmtp, TEST_CERT, type FakeSmtp } from "../helpers/fake-smtp";

const USER = "me@gmail.com";
const PASS = "abcdefghijklmnop";

describe("SMTP client", () => {
  let tlsServer: FakeSmtp;
  let plainServer: FakeSmtp;
  before(async () => {
    tlsServer = await startFakeSmtp({ implicitTls: true, users: { [USER]: PASS } });
    plainServer = await startFakeSmtp({ implicitTls: false, users: { [USER]: PASS } });
  });
  after(async () => {
    await tlsServer.close();
    await plainServer.close();
  });
  const base = { host: "127.0.0.1", servername: "localhost", user: USER, pass: PASS, ca: TEST_CERT, timeoutMs: 5000 };

  it("logs in over TLS and sends, with dot-stuffing", async () => {
    await smtpVerify({ ...base, port: tlsServer.port, secure: true });
    await smtpSend({ ...base, port: tlsServer.port, secure: true }, { from: USER, to: "friend@example.com" }, "Subject: hi\r\n\r\nline one\n.\n..two\n");
    const got = tlsServer.received.at(-1)!;
    assert.equal(got.to, "friend@example.com");
    assert.match(got.data, /line one\r\n\.\r\n\.\.two\r\n/, "a lone '.' line survives instead of ending the message");
  });

  it("upgrades with STARTTLS before sending the password", async () => {
    await smtpSend({ ...base, port: plainServer.port, secure: false }, { from: USER, to: "friend@example.com" }, "Subject: hi\r\n\r\nhello\r\n");
    assert.equal(plainServer.received.at(-1)!.user, USER);
  });

  it("rejects a wrong password with an auth-stage error", async () => {
    await assert.rejects(smtpVerify({ ...base, pass: "wrongwrongwrongw", port: tlsServer.port, secure: true }), (e: unknown) => e instanceof SmtpError && e.stage === "auth" && e.code === 535);
  });

  it("refuses to connect to a server with an untrusted certificate", async () => {
    await assert.rejects(smtpVerify({ ...base, ca: undefined, port: tlsServer.port, secure: true }), (e: unknown) => e instanceof SmtpError && e.stage === "connect");
  });

  it("maps errors to safe retry decisions", () => {
    assert.equal(classifySmtpError(new SmtpError("535 bad", "auth", 535)).kind, "auth");
    const bounce = classifySmtpError(new SmtpError("550 no such user", "rcpt", 550));
    assert.equal(bounce.kind, "permanent");
    assert.equal(bounce.bounce, true);
    const quota = classifySmtpError(new SmtpError("550 5.4.5 Daily user sending limit exceeded", "message", 550, true));
    assert.equal(quota.kind, "temporary");
    assert.ok(quota.retryAfterMs! >= 3600_000);
    assert.equal(classifySmtpError(new SmtpError("closed", "message", null, true)).kind, "unknown");
    assert.equal(classifySmtpError(new SmtpError("421 busy", "mail", 421)).kind, "temporary");
  });
});

describe("Gmail app-password sender (end to end through the worker)", () => {
  let server: FakeSmtp;
  before(async () => {
    server = await startFakeSmtp({ implicitTls: true, users: { [USER]: PASS } });
    setSmtpTestServer({ port: server.port, ca: TEST_CERT });
  });
  after(async () => {
    setSmtpTestServer(null);
    await server.close();
  });
  beforeEach(() => freshDatabase());

  it("checks the 16-letter format and the password before saving anything", async () => {
    const user = await makeUser();
    await assert.rejects(connectSmtp(user.id, { email: USER, appPassword: "my-normal-password", displayName: "" }), /16 letters/);
    await assert.rejects(connectSmtp(user.id, { email: USER, appPassword: "zzzz zzzz zzzz zzzz", displayName: "" }), /did not accept this app password/);
    assert.equal(one("SELECT 1 FROM sender_accounts WHERE provider = 'smtp'"), undefined);
  });

  it("saves the app password encrypted, never returns it, and makes it the default sender", async () => {
    const user = await makeUser();
    const sender = await connectSmtp(user.id, { email: USER, appPassword: "abcd efgh ijkl mnop", displayName: "Me" });
    assert.equal(sender.status, "connected");
    assert.equal(sender.isDefault, true);
    assert.ok(!JSON.stringify(listSenders(user.id)).includes(PASS), "password never in API output");
    const row = one<{ access_token_enc: string; smtp_host: string; smtp_port: number }>("SELECT * FROM sender_accounts WHERE provider = 'smtp'");
    assert.ok(row && !row.access_token_enc.includes(PASS), "stored encrypted");
    assert.equal(row!.smtp_host, "smtp.gmail.com");
    assert.equal(row!.smtp_port, 465);
  });

  it("really sends campaign emails (not simulated) and bounces unknown recipients", async () => {
    const user = await makeUser();
    await connectSmtp(user.id, { email: USER, appPassword: PASS, displayName: "Me" });
    const before = server.received.length;
    const { campaign } = await queuedCampaign(user.id, ["ana@example.com", "nobody@example.com"]);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id).sort(), ["failed", "sent"]);
    const sent = one<{ is_simulated: number }>("SELECT is_simulated FROM email_jobs WHERE campaign_id = ? AND status = 'sent'", [campaign.id]);
    assert.equal(sent!.is_simulated, 0, "a real SMTP send is never marked simulated");
    const msg = server.received.slice(before).find((m) => m.to === "ana@example.com")!;
    assert.match(msg.data, /List-Unsubscribe: </);
    assert.match(msg.data, /Message-ID: </);
    assert.ok(one("SELECT 1 FROM suppressions WHERE email_normalized = 'nobody@example.com' AND reason = 'bounced'"), "bounced address suppressed");
  });

  it("never retries when the connection drops after the message was handed over", async () => {
    const user = await makeUser();
    await connectSmtp(user.id, { email: USER, appPassword: PASS, displayName: "Me" });
    server.dropAfterData = true;
    const { campaign } = await queuedCampaign(user.id, ["ana@example.com"]);
    await runWorkerOnce();
    assert.deepEqual(jobStatuses(campaign.id), ["unknown"]);
  });
});
