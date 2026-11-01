/**
 * apps-script.ts — The Google Apps Script a user deploys from their own Gmail
 * account so Mailwright can send through it ("Gmail via Apps Script" sender).
 *
 * WHY: some hosts (e.g. Render's free plan) block outgoing mail ports 465/587,
 * so the app-password route cannot reach smtp.gmail.com. Apps Script is free
 * with any Gmail account, needs no Google Cloud project or billing, and is
 * reached over normal HTTPS. The script runs as the user and sends from their
 * Gmail, so messages appear in their Sent folder.
 *
 * PROTOCOL (POST JSON to the web-app URL, always answered with JSON):
 *   { key, action: "verify" }                         → { ok, email, remaining, raw }
 *   { key, action: "send", idempotencyKey, mime, to, subject, text, html, fromName }
 *                                                     → { ok, id, threadId? }
 *   { key, action: "checkReply", from, since }        → { ok, replied, messageId?, receivedAt? }
 *   failures                                          → { ok: false, kind, error }
 *     kind: "auth" (wrong key) | "quota" (daily limit) | "recipient" (bad address) | "temporary"
 *
 * Shown in the browser (Sender accounts) with the user's key filled in; also
 * used by the server tests to keep both sides of the protocol in step.
 */
export const APPS_SCRIPT_URL_PATTERN = /^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]{20,}\/exec$/i;

export function appsScriptSource(key: string): string {
  return `// Mailwright sender — paste this whole file into script.google.com, then
// Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
// Optional (keeps unsubscribe headers): Services (+) → Gmail API → Add.
const KEY = ${JSON.stringify(key)};

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out({ ok: false, kind: "temporary", error: "Request was not JSON" });
  }
  if (!req || req.key !== KEY) return out({ ok: false, kind: "auth", error: "Wrong key" });
  try {
    if (req.action === "verify") {
      return out({ ok: true, email: Session.getEffectiveUser().getEmail(), remaining: MailApp.getRemainingDailyQuota(), raw: typeof Gmail !== "undefined" });
    }
    if (req.action === "send") return out(send(req));
    if (req.action === "checkReply") return out(checkReply(req));
    return out({ ok: false, kind: "temporary", error: "Unknown action" });
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    const kind = /too many times|limit exceeded|quota/i.test(msg) ? "quota" : /invalid email|invalid to|recipient/i.test(msg) ? "recipient" : "temporary";
    return out({ ok: false, kind: kind, error: msg });
  }
}

// Sends once per idempotencyKey: a repeated request within 6 hours is not sent again.
function send(req) {
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const seen = cache.get("sent:" + req.idempotencyKey);
    if (seen) return { ok: true, id: seen, duplicate: true };
    let result;
    if (typeof Gmail !== "undefined") {
      // Gmail API service: sends the exact message Mailwright built (keeps List-Unsubscribe headers).
      const r = Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(req.mime) }, "me");
      result = { ok: true, id: r.id, threadId: r.threadId };
    } else {
      GmailApp.sendEmail(req.to, req.subject, req.text, { htmlBody: req.html, name: req.fromName || undefined });
      result = { ok: true, id: "apps-script-" + req.idempotencyKey };
    }
    cache.put("sent:" + req.idempotencyKey, result.id, 21600);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function checkReply(req) {
  const after = Math.floor(new Date(req.since).getTime() / 1000);
  const from = String(req.from).replace(/[^A-Za-z0-9@._+-]/g, "");
  const threads = GmailApp.search("from:" + from + " after:" + after, 0, 1);
  if (!threads.length) return { ok: true, replied: false };
  const messages = threads[0].getMessages();
  const last = messages[messages.length - 1];
  return { ok: true, replied: true, messageId: last.getId(), receivedAt: last.getDate().toISOString() };
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
