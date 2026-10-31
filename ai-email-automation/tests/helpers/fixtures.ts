/**
 * fixtures.ts — Helpers that build an isolated in-memory database and the
 * objects most tests need (users, contacts, a generated campaign, an approved
 * campaign). Each call to freshDatabase() gives a completely empty store.
 */
import "./env";
import { openDatabase, useDatabase, exec, one } from "../../src/server/db/database";
import { seedSystemTemplates } from "../../src/server/modules/templates/templates.service";
import { registerUser } from "../../src/server/modules/auth/auth.service";
import { createContact } from "../../src/server/modules/contacts/contacts.service";
import { createCampaign, setRecipients, updateCampaign } from "../../src/server/modules/campaigns/campaigns.service";
import { startGeneration } from "../../src/server/modules/campaigns/generation.service";
import { approveCampaign, bulkApprove } from "../../src/server/modules/campaigns/review.service";
import { queueCampaign } from "../../src/server/modules/campaigns/sending.service";
import { getDefaultSenderId } from "../../src/server/modules/senders/senders.service";
import { resetClockForTests } from "../../src/server/lib/ids";
import { resetMockProviderForTests } from "../../src/server/email/mock-provider";
import { setAIEngineForTests } from "../../src/server/ai/ai.service";

let counter = 0;

export function freshDatabase(): void {
  useDatabase(openDatabase(":memory:"));
  seedSystemTemplates();
  resetClockForTests();
  resetMockProviderForTests();
  setAIEngineForTests(null);
}

export async function makeUser(name = "Test User") {
  counter++;
  const user = await registerUser({ name, email: `user${counter}-${Date.now()}@test.dev`, password: "password123" });
  // A postal address avoids the compliance warning in quality checks.
  exec("UPDATE user_settings SET postal_address = '1 Test Street' WHERE user_id = ?", [user.id]);
  return user;
}

export function makeContacts(userId: string, emails: string[], extra: Record<string, string> = {}) {
  return emails.map((email, i) =>
    createContact(userId, {
      email,
      first_name: extra.first_name ?? `Person${i + 1}`,
      last_name: "",
      company: extra.company ?? `Company ${i + 1}`,
      job_title: extra.job_title ?? "Manager",
      industry: "Retail",
      website: "",
      notes: extra.notes ?? "",
      custom_fields: {},
    }),
  );
}

/** Campaign with recipients and drafts generated (status awaiting_review). */
export async function generatedCampaign(userId: string, emails: string[], opts: { body?: string; subject?: string } = {}) {
  const contacts = makeContacts(userId, emails);
  const campaign = createCampaign(userId, { name: "Test campaign" });
  updateCampaign(userId, campaign.id, {
    subjectTemplate: opts.subject ?? "Hello {{first_name}}",
    bodyTemplate: opts.body ?? "Hi {{first_name|there}},\n\nA short note for {{company}}.\n\nBest regards,\n{{sender_name}}",
  });
  setRecipients(userId, campaign.id, contacts.map((c) => c.id));
  await startGeneration(userId, campaign.id).done;
  return { campaign, contacts };
}

export const ALWAYS_OPEN_WINDOW = { timezone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: "00:00", windowEnd: "24:00" };

/** Campaign approved and queued through the mock sender. */
export async function queuedCampaign(userId: string, emails: string[], delaySeconds = 0) {
  const { campaign, contacts } = await generatedCampaign(userId, emails);
  bulkApprove(userId, campaign.id, 0);
  approveCampaign(userId, campaign.id);
  const senderAccountId = getDefaultSenderId(userId)!;
  queueCampaign(userId, campaign.id, { mode: "now", ...ALWAYS_OPEN_WINDOW, delaySeconds, maxPerDay: 1000, senderAccountId, confirm: true });
  return { campaign, contacts, senderAccountId };
}

export const jobStatuses = (campaignId: string) =>
  (one<{ s: string }>("SELECT group_concat(status) AS s FROM (SELECT status FROM email_jobs WHERE campaign_id = ? ORDER BY step_number, run_at)", [campaignId])?.s ?? "").split(",").filter(Boolean);
