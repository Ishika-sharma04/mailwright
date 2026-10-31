/**
 * seed-admin-demo.ts — `npm run db:seed:admin`: fill a LOCAL database with a
 * demo team so the admin dashboard has something to show.
 *
 *   Admin login:  admin@example.com / admin-password
 *   (put ADMIN_EMAIL=admin@example.com in .env — only that address is admin)
 *
 * What it creates (all clearly demo data):
 *   - 12 demo accounts (@example.com addresses) with sign-up dates spread over 30 days;
 *   - for 5 of them, a campaign that really goes through the normal pipeline
 *     (generate → approve → queue → worker) using the SIMULATED sender and AI,
 *     so every send is stored as is_simulated = 1 and shown as "Simulated".
 *   - the send times are then spread over recent days so the charts have a shape.
 *
 * HONESTY: nothing here is ever counted as a real send — the dashboard shows these
 * as simulated (orange) and "Real emails sent" stays 0. Never run this on a
 * production database: it refuses when NODE_ENV=production.
 */
import { bootstrap } from "../src/server/bootstrap";
import { config } from "../src/server/config";
import { exec, many, one } from "../src/server/db/database";
import { registerUser } from "../src/server/modules/auth/auth.service";
import { createContact } from "../src/server/modules/contacts/contacts.service";
import { createCampaign, setRecipients, updateCampaign } from "../src/server/modules/campaigns/campaigns.service";
import { startGeneration } from "../src/server/modules/campaigns/generation.service";
import { approveCampaign, bulkApprove, listDrafts, skipDraft } from "../src/server/modules/campaigns/review.service";
import { queueCampaign } from "../src/server/modules/campaigns/sending.service";
import { getDefaultSenderId } from "../src/server/modules/senders/senders.service";
import { runWorkerOnce } from "../src/server/modules/queue/worker";

if (config.NODE_ENV === "production") {
  console.error("Refusing to seed demo data into a production database.");
  process.exit(1);
}
bootstrap();

const DAY = 24 * 3600 * 1000;
// Always in the past: `d` days ago minus `hoursEarlier` hours.
const daysAgo = (d: number, hoursEarlier = 2) => new Date(Date.now() - d * DAY - hoursEarlier * 3600 * 1000).toISOString();
// Deterministic pseudo-random numbers, so every run of the seed produces the same demo.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const FIRST = ["Grace", "Alan", "Katherine", "Linus", "Mina", "Ravi", "Sofia", "Jonas", "Aiko", "Leo", "Zara", "Noah", "Ines", "Kofi", "Hana", "Mateo", "Elif", "Omar", "Lucia", "Tariq", "Yuki", "Nadia", "Felix"];
const LAST = ["Hopper", "Turing", "Johnson", "Park", "Okafor", "Menon", "Rossi", "Berg", "Tanaka", "Martin", "Ali", "Kim", "Silva", "Mensah", "Sato", "Garcia", "Demir", "Haddad", "Romero", "Aziz", "Ito", "Petrova", "Weber"];
// Sign-up days lean towards recent dates, like a product that is picking up.
const PEOPLE: [string, number][] = [["Ada Admin", 29], ...FIRST.map((f, i): [string, number] => [`${f} ${LAST[i]}`, Math.floor(29 * rand() ** 1.7)])];

async function ensureUser(name: string, email: string, password: string, createdDaysAgo: number) {
  const existing = one<{ id: string }>("SELECT id FROM users WHERE email = ?", [email]);
  if (existing) return { id: existing.id, created: false };
  const u = await registerUser({ name, email, password });
  exec("UPDATE users SET created_at = ?, last_login_at = ? WHERE id = ?", [daysAgo(createdDaysAgo, 6), daysAgo(Math.max(0, createdDaysAgo - 3), 1), u.id]);
  exec("UPDATE user_settings SET postal_address = '1 Demo Street, Example City' WHERE user_id = ?", [u.id]);
  return { id: u.id, created: true };
}

const admin = await ensureUser("Ada Admin", "admin@example.com", "admin-password", PEOPLE[0][1]);
exec("UPDATE users SET last_login_at = ? WHERE id = ?", [new Date().toISOString(), admin.id]);

let campaigns = 0;
for (const [i, [name, ago]] of PEOPLE.slice(1).entries()) {
  const email = `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`;
  const u = await ensureUser(name, email, "demo-password", ago);
  if (!u.created || i % 3 !== 0 || campaigns >= 6) continue;

  // A small campaign through the real pipeline, simulated end to end.
  const contacts = Array.from({ length: 6 + i * 2 }, (_, k) =>
    createContact(u.id, {
      email: `contact${k + 1}.${u.id.slice(0, 6)}@example.com`, first_name: ["Mei", "Tom", "Priya", "Diego", "Noor", "Ivan", "Lena", "Omar"][k % 8], last_name: "",
      company: ["Harbor Dental", "Becker Builders", "Lotus Analytics", "Altamira Coffee"][k % 4], job_title: "Manager", industry: "Retail", website: "", notes: "", custom_fields: {},
    }),
  );
  const c = createCampaign(u.id, { name: ["Spring check-in", "Partnership intro", "Event invite", "Product update", "Customer thank-you", "Webinar follow-up"][campaigns] });
  updateCampaign(u.id, c.id, { subjectTemplate: "A quick idea for {{company}}", bodyTemplate: "Hi {{first_name|there}},\n\nA short note for the team at {{company}}.\n\nBest regards,\n{{sender_name}}" });
  setRecipients(u.id, c.id, contacts.map((x) => x.id));
  await startGeneration(u.id, c.id).done;
  exec("UPDATE campaigns SET created_at = ? WHERE id = ?", [daysAgo(Math.max(0, ago - 1)), c.id]);
  campaigns++;
  // Make the review funnel realistic: one campaign is still waiting for review,
  // and in others the reviewer skipped a few drafts.
  if (campaigns === 3) continue;
  for (const d of listDrafts(u.id, c.id).slice(0, campaigns % 2 ? 3 : 1)) skipDraft(u.id, d.id);
  bulkApprove(u.id, c.id, 0);
  approveCampaign(u.id, c.id);
  queueCampaign(u.id, c.id, {
    mode: "now", timezone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: "00:00", windowEnd: "24:00",
    delaySeconds: 0, maxPerDay: 1000, senderAccountId: getDefaultSenderId(u.id)!, confirm: true,
  });
}

// One demo account is disabled, so the Users tab shows that state too.
exec("UPDATE users SET disabled_at = ? WHERE email = 'felix.weber@example.com' AND disabled_at IS NULL", [daysAgo(1)]);

// Let the worker deliver everything through the mock provider.
for (let n = 0; n < 20; n++) if ((await runWorkerOnce(200)).processed === 0) break;

// Spread the simulated send times over the last few weeks so the charts have a shape.
const sent = many<{ id: string }>("SELECT id FROM email_jobs WHERE status = 'sent' AND is_simulated = 1 ORDER BY id");
sent.forEach((j) => exec("UPDATE email_jobs SET sent_at = ? WHERE id = ?", [daysAgo(Math.floor(25 * rand() ** 1.4), Math.floor(rand() * 9)), j.id]));

console.log(`Admin demo ready (${campaigns} demo campaigns, ${sent.length} simulated sends).\nSign in as admin@example.com / admin-password${config.adminEmail === "admin@example.com" ? "" : "  — first set ADMIN_EMAIL=admin@example.com in .env and restart, or you won't see the admin dashboard"}.`);
process.exit(0);
