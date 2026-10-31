/**
 * engine.ts — The provider-independent AI interface.
 *
 * Every AI feature in the app goes through an `AIEngine`. Two implementations:
 *   - MockEngine (ai/mock-engine.ts): deterministic rules, no network, used when
 *     no API key is configured and in all automated tests. Its output is always
 *     labelled "Simulated AI" in the UI.
 *   - LLMEngine (ai/llm-engine.ts): calls Anthropic or OpenAI over HTTPS and
 *     validates the JSON it returns.
 *
 * Callers never see provider details, so switching provider is a config change.
 */
import type { PersonalizationConfig } from "../../shared/personalization";
import type { CampaignInterpretation, PersonalizedEmail, TransformOperation } from "./schemas";

export interface PersonalizeInput {
  /** The template AFTER merge fields were filled — the "original" the user compares against. */
  baseSubject: string;
  baseBody: string;
  /**
   * Only the recipient fields the user allowed (config.fields). The email
   * address is never included — the AI does not need it.
   */
  recipient: Record<string, string>;
  /** User-supplied research notes; only passed in "research" mode. Untrusted text. */
  researchNotes: string;
  config: PersonalizationConfig;
  senderName: string;
  /** 0 = initial email, 1.. = follow-ups (changes tone guidance slightly). */
  stepNumber: number;
}

export interface InterpretInput {
  instructions: string;
  availableFields: string[];
  current: PersonalizationConfig;
}

export interface TransformInput {
  operation: TransformOperation;
  text: string;
  tone?: string;
  /** Subject or body — affects length rules. */
  kind: "subject" | "body";
}

export interface AIEngine {
  id: "mock" | "gemini" | "anthropic" | "openai";
  label: string;
  /** True for the mock engine: results are rule-based, not produced by a language model. */
  simulated: boolean;
  interpretCampaign(input: InterpretInput): Promise<CampaignInterpretation>;
  personalize(input: PersonalizeInput): Promise<PersonalizedEmail>;
  transform(input: TransformInput): Promise<{ text: string }>;
  suggestSubjects(input: { body: string; currentSubject: string; objective: string }): Promise<{ subjects: string[] }>;
  generateTemplate(input: { description: string; category: string; tone: string }): Promise<{ name: string; subject: string; body: string }>;
}

export class AIError extends Error {
  constructor(message: string, public readonly retryable: boolean) {
    super(message);
    this.name = "AIError";
  }
}
