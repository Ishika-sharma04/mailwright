/**
 * personalization.ts — The structured campaign configuration.
 *
 * Natural-language instructions ("keep it under 120 words, friendly tone…") are
 * converted into this typed object, which the user can inspect and edit before
 * anything is generated. The same schema validates AI output and API input.
 */
import { z } from "zod";

export const PERSONALIZATION_MODES = ["basic", "ai", "research"] as const;
export const TONES = ["professional", "friendly", "warm", "direct", "enthusiastic", "formal"] as const;

export const PersonalizationConfigSchema = z.object({
  /** basic = merge fields + light cleanup; ai = adapt using contact data; research = also use research notes */
  mode: z.enum(PERSONALIZATION_MODES).default("ai"),
  objective: z.string().max(500).default(""),
  tone: z.enum(TONES).default("professional"),
  formality: z.enum(["casual", "neutral", "formal"]).default("neutral"),
  maxWords: z.number().int().min(30).max(600).default(150),
  intensity: z.enum(["light", "medium", "high"]).default("medium"),
  subjectStyle: z.enum(["keep", "short", "question", "benefit", "personalized"]).default("keep"),
  callToAction: z.string().max(300).default(""),
  extraInstructions: z.string().max(2000).default(""),
  avoidPhrases: z.array(z.string().max(80)).max(30).default([]),
  /** Which contact fields the AI may use. Nothing else is sent to the AI provider. */
  fields: z.array(z.string().max(40)).max(30).default(["first_name", "company", "job_title", "industry"]),
  /**
   * Send the template exactly as written: placeholders are filled, nothing is
   * rewritten by AI. Used for emails with terms and amounts, such as the
   * influencer onboarding confirmation.
   */
  exact: z.boolean().default(false),
  /** Values entered once for the whole campaign, e.g. { brand, deliverables, product }. */
  fixedValues: z.record(z.string().max(2000)).default({}).refine((o) => Object.keys(o).length <= 20, "Too many fields."),
  /** Values entered per recipient, keyed by contact id, e.g. { "<contactId>": { commercial: "5000" } }. */
  recipientValues: z.record(z.record(z.string().max(500))).default({}).refine((o) => Object.keys(o).length <= 5000, "Too many recipients."),
});
export type PersonalizationConfig = z.infer<typeof PersonalizationConfigSchema>;

export const DEFAULT_PERSONALIZATION: PersonalizationConfig = PersonalizationConfigSchema.parse({});

export const MODE_LABELS: Record<(typeof PERSONALIZATION_MODES)[number], string> = {
  basic: "Basic — fill merge fields and fix minor wording",
  ai: "AI personalization — adapt to each recipient's data",
  research: "Research-assisted — also use your research notes",
};
