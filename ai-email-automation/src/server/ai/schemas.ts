/**
 * schemas.ts — Typed contracts for everything the AI layer returns.
 *
 * WHY: Language models return free text. We demand JSON and validate it with
 * these Zod schemas before any of it touches the database or the UI. Invalid
 * output is rejected (and retried once) instead of being trusted.
 */
import { z } from "zod";
import { PersonalizationConfigSchema } from "../../shared/personalization";

export const PersonalizedEmailSchema = z.object({
  subject: z.string().trim().min(1).max(250),
  body: z.string().trim().min(1).max(10000),
  /** One or two sentences explaining what was personalised and why. */
  summary: z.string().trim().max(600).default(""),
  /** Which recipient fields were actually used. */
  fieldsUsed: z.array(z.string().max(40)).max(30).default([]),
  /** Information the model would have needed but did not have. */
  missingInfo: z.array(z.string().max(200)).max(20).default([]),
});
export type PersonalizedEmail = z.infer<typeof PersonalizedEmailSchema>;

/** Natural-language brief → structured config (+ a suggested campaign name). */
export const CampaignInterpretationSchema = z.object({
  config: PersonalizationConfigSchema,
  suggestedName: z.string().trim().max(120).default(""),
  notes: z.array(z.string().max(300)).max(10).default([]),
});
export type CampaignInterpretation = z.infer<typeof CampaignInterpretationSchema>;

export const TransformResultSchema = z.object({ text: z.string().trim().min(1).max(20000) });

export const SubjectSuggestionsSchema = z.object({ subjects: z.array(z.string().trim().min(1).max(200)).min(1).max(8) });

export const GeneratedTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(250),
  body: z.string().trim().min(1).max(10000),
});

export const TRANSFORM_OPERATIONS = ["rewrite", "shorten", "expand", "tone", "grammar"] as const;
export type TransformOperation = (typeof TRANSFORM_OPERATIONS)[number];

/** Pull the first JSON object out of a model response (models sometimes add prose or ``` fences). */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The AI response did not contain a JSON object.");
  return JSON.parse(text.slice(start, end + 1));
}
