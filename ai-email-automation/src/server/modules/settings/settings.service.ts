/**
 * settings.service.ts — Profile and per-user preferences (company name,
 * postal address and unsubscribe text used in every outgoing footer).
 */
import { z } from "zod";
import { exec, one } from "../../db/database";
import { badRequest } from "../../lib/errors";
import { nowIso } from "../../lib/ids";
import { TONES } from "../../../shared/personalization";

// A time zone is valid if the JavaScript runtime can format dates in it (e.g. "Asia/Kolkata").
export const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const SettingsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  timezone: z.string().max(64).refine(isValidTimeZone, "Unknown time zone."),
  companyName: z.string().trim().max(200).default(""),
  postalAddress: z.string().trim().max(500).default(""),
  unsubscribeText: z
    .string()
    .trim()
    .min(10)
    .max(500)
    .refine((t) => t.includes("{{unsubscribe_url}}"), "The unsubscribe text must contain {{unsubscribe_url}}."),
  defaultTone: z.enum(TONES).default("professional"),
});
export type Settings = z.infer<typeof SettingsSchema>;

// Profile fields live in `users`; email-footer fields live in `user_settings`. This joins them.
export function getSettings(userId: string): Settings {
  const row = one<Record<string, string>>(
    `SELECT u.name, u.timezone, s.company_name, s.postal_address, s.unsubscribe_text, s.default_tone
       FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.id = ?`,
    [userId],
  );
  if (!row) throw badRequest("Settings not found.");
  return {
    name: row.name,
    timezone: row.timezone,
    companyName: row.company_name,
    postalAddress: row.postal_address,
    unsubscribeText: row.unsubscribe_text,
    defaultTone: row.default_tone as Settings["defaultTone"],
  };
}

export function updateSettings(userId: string, s: Settings): Settings {
  const ts = nowIso();
  exec("UPDATE users SET name = ?, timezone = ?, updated_at = ? WHERE id = ?", [s.name, s.timezone, ts, userId]);
  exec(
    "UPDATE user_settings SET company_name = ?, postal_address = ?, unsubscribe_text = ?, default_tone = ?, default_timezone = ?, updated_at = ? WHERE user_id = ?",
    [s.companyName, s.postalAddress, s.unsubscribeText, s.defaultTone, s.timezone, ts, userId],
  );
  return getSettings(userId);
}
