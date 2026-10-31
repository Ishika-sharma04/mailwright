/**
 * demo-data.ts — Clearly labelled DEMO contacts (tag "demo", is_demo = 1).
 * All addresses use example.com, a domain reserved for documentation that
 * cannot receive email. Some rows intentionally lack data to show how missing
 * information is flagged.
 */
import { exec, one, tx } from "../../db/database";
import { newId, nowIso } from "../../lib/ids";
import { normalizeEmail } from "../../../shared/email-validation";
import { setContactTags } from "./contacts.service";

const DEMO = [
  ["Priya", "Sharma", "priya.sharma@example.com", "Lotus Analytics", "Head of Operations", "Data analytics", "https://lotus-analytics.example.com", "Expanding the operations team this year."],
  ["Daniel", "Okafor", "daniel.okafor@example.com", "Greenfield Logistics", "Founder", "Logistics", "", ""],
  ["Mei", "Chen", "mei.chen@example.com", "Harbor Dental Group", "Practice Manager", "Healthcare", "", "Runs three clinics."],
  ["Lucas", "Moreau", "lucas.moreau@example.com", "Atelier Moreau", "Owner", "Interior design", "https://atelier.example.com", ""],
  ["Aisha", "Khan", "aisha.khan@example.com", "Brightpath Tutoring", "Director", "Education", "", ""],
  ["Tom", "Becker", "tom.becker@example.com", "Becker & Sons Builders", "Managing Director", "Construction", "", ""],
  ["", "", "info@northwind.example.com", "Northwind Coffee", "", "Hospitality", "", ""],
  ["Sofia", "Rossi", "sofia.rossi@example.com", "", "Freelance Designer", "", "", ""],
  ["Arjun", "Patel", "arjun.patel@example.com", "Patel Accounting", "Partner", "Accounting", "", "Interested in automating month-end reporting."],
  ["Emma", "Larsen", "emma.larsen@example.com", "Fjord Fitness", "Marketing Lead", "Fitness", "", ""],
];

export function loadDemoContacts(userId: string): number {
  let added = 0;
  tx(() => {
    for (const [first, last, email, company, title, industry, website, notes] of DEMO) {
      if (one("SELECT 1 FROM contacts WHERE user_id = ? AND email_normalized = ?", [userId, normalizeEmail(email)])) continue;
      const id = newId();
      const ts = nowIso();
      exec(
        `INSERT INTO contacts (id, user_id, email, email_normalized, first_name, last_name, company, job_title, industry, website, notes, custom_fields, source, is_demo, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'demo', 1, ?, ?)`,
        [id, userId, email, normalizeEmail(email), first, last, company, title, industry, website, notes, ts, ts],
      );
      setContactTags(userId, id, ["demo"]);
      added++;
    }
  });
  return added;
}
