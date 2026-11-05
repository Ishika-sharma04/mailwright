/**
 * quality.ts — The email quality checker.
 *
 * Runs on every generated/edited draft and again right before approval.
 * Issues with severity "error" BLOCK approval (e.g. unfilled {{placeholders}},
 * suppressed recipient, empty subject). "warning" issues are shown so the user
 * can decide (e.g. long email, possibly unsupported claim).
 *
 * IMPORTANT: Passing these checks does NOT guarantee inbox placement or that a
 * message avoids spam filters — the UI states this explicitly.
 */
import { emailFormatError } from "../../../shared/email-validation";
import { placeholderSyntaxErrors, unfilledPlaceholders } from "../../../shared/merge-fields";
import { wordCount } from "../../../shared/email-html";
import type { PersonalizationConfig } from "../../../shared/personalization";
import type { QualityIssue } from "../../../shared/quality";

export interface DraftCheckInput {
  subject: string;
  body: string;
  stepNumber: number;
  recipientEmail: string;
  contactStatus: "active" | "unsubscribed" | "bounced";
  suppressed: boolean;
  duplicateInCampaign: boolean;
  config: PersonalizationConfig;
  /** Everything the user supplied (template, instructions, contact data, notes). Used to spot invented content. */
  sourceText: string;
  aiGenerated: boolean;
  missingInfo: string[];
  hasPostalAddress: boolean;
}

/** Phrases that imply a prior relationship — only OK if the user's own text/data supports them. */
const RELATIONSHIP_CLAIMS = [
  "as we discussed",
  "as discussed",
  "following our conversation",
  "following up on our call",
  "per our conversation",
  "per our call",
  "when we spoke",
  "great to meet you",
  "great meeting you",
  "nice to meet you",
  "you mentioned",
  "as promised",
  "thanks for your interest",
  "thank you for your interest",
  "congratulations on",
  "i saw your recent",
  "i read your recent",
  "loved your recent",
  "recommended i reach out",
  "referred me",
];

const SPAMMY = ["100% free", "act now", "risk-free", "risk free", "guaranteed", "you are a winner", "you have been selected", "urgent response", "click here now", "no obligation", "limited time only", "cash bonus"];

const URL_RE = /\bhttps?:\/\/[^\s<>"')]+/gi;

export function checkDraft(d: DraftCheckInput): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const add = (severity: QualityIssue["severity"], code: string, message: string) => issues.push({ severity, code, message });
  const bodyLower = d.body.toLowerCase();
  const sourceLower = d.sourceText.toLowerCase();

  // --- Recipient ------------------------------------------------------------
  const emailErr = emailFormatError(d.recipientEmail);
  if (emailErr) add("error", "invalid_email", `Recipient address is invalid: ${emailErr}`);
  if (d.suppressed) add("error", "suppressed", "This address is on your suppression list and must not be emailed.");
  else if (d.contactStatus === "unsubscribed") add("error", "unsubscribed", "This contact has unsubscribed.");
  else if (d.contactStatus === "bounced") add("error", "bounced", "A previous email to this address bounced permanently.");
  if (d.duplicateInCampaign) add("error", "duplicate_recipient", "This address appears more than once in the campaign.");

  // --- Content --------------------------------------------------------------
  if (!d.subject.trim()) add("error", "empty_subject", "The subject line is empty.");
  if (!d.body.trim()) add("error", "empty_body", "The email body is empty.");

  const syntax = [...placeholderSyntaxErrors(d.subject), ...placeholderSyntaxErrors(d.body)];
  for (const s of [...new Set(syntax)]) add("error", "invalid_variable", s);
  const unfilled = unfilledPlaceholders(`${d.subject}\n${d.body}`);
  if (unfilled.length) {
    add("error", "unfilled_placeholder", `Placeholder${unfilled.length > 1 ? "s" : ""} not filled: ${unfilled.map((u) => `{{${u}}}`).join(", ")}. Add the data to the contact, add a fallback like {{${unfilled[0]}|...}}, or edit the text.`);
  }
  if (/\[[A-Z][^\]\n]{3,80}\]/.test(d.body)) add("error", "template_instruction_left", "The body still contains template instruction text in [square brackets].");

  const words = wordCount(d.body);
  if (!d.config.exact && words > d.config.maxWords * 1.2) add("warning", "too_long", `The body has ${words} words; your target is ${d.config.maxWords}.`);
  if (d.subject.length > 90) add("warning", "long_subject", `The subject is ${d.subject.length} characters; most inboxes cut off around 60–90.`);

  // --- Links ----------------------------------------------------------------
  for (const raw of d.body.match(URL_RE) ?? []) {
    const url = raw.replace(/[.,;:!?]+$/, "");
    try {
      const parsed = new URL(url);
      if (!parsed.hostname.includes(".")) throw new Error("no dot");
      if (d.aiGenerated && !sourceLower.includes(parsed.hostname.toLowerCase())) {
        add("warning", "unsupported_link", `The link ${url} does not appear in your template or contact data — check it was intended.`);
      }
    } catch {
      add("error", "malformed_link", `The link "${url}" looks malformed.`);
    }
  }
  if (/(^|\s)www\.[^\s]+/i.test(d.body) && !/https?:\/\/www\./i.test(d.body)) {
    add("warning", "link_without_scheme", "A link starts with www. but has no https:// — some email clients will not make it clickable.");
  }

  // --- Honesty / misleading content ----------------------------------------
  if (d.stepNumber === 0 && /^\s*(re|fwd?)\s*:/i.test(d.subject)) {
    add("error", "fake_reply_subject", 'The subject starts with "Re:" or "Fwd:" but this is the first email — that is misleading.');
  }
  for (const phrase of RELATIONSHIP_CLAIMS) {
    if (bodyLower.includes(phrase) && !sourceLower.includes(phrase)) {
      add("warning", "unsupported_claim", `"${phrase}" implies a previous interaction that is not in your template or contact data. Remove it unless it is true.`);
    }
  }
  if (d.aiGenerated) {
    const numbers = (d.body.match(/\b\d+(?:[.,]\d+)?\s?%|\$\s?\d[\d,]*/g) ?? []).filter((n) => !sourceLower.includes(n.toLowerCase()));
    if (numbers.length) add("warning", "unsupported_figures", `Contains figures not found in your inputs (${numbers.slice(0, 3).join(", ")}). Verify them.`);
  }
  const spam = SPAMMY.filter((p) => bodyLower.includes(p) || d.subject.toLowerCase().includes(p));
  if (spam.length) add("warning", "potentially_misleading", `Phrases often seen as pushy or misleading: ${spam.join(", ")}.`);
  const avoided = d.config.avoidPhrases.filter((p) => p && (bodyLower.includes(p.toLowerCase()) || d.subject.toLowerCase().includes(p.toLowerCase())));
  if (avoided.length) add("warning", "avoid_phrase_used", `Uses phrases you asked to avoid: ${avoided.join(", ")}.`);

  // --- Compliance -----------------------------------------------------------
  if (!d.hasPostalAddress) {
    add("warning", "missing_postal_address", "No postal address is set in Settings. Many anti-spam laws (e.g. CAN-SPAM) require one in commercial email.");
  }
  // The unsubscribe footer is appended automatically at send time, so this is informational.
  if (!bodyLower.includes("{{unsubscribe_url}}")) {
    add("info", "unsubscribe_footer", "An unsubscribe link will be added automatically at the bottom when sent.");
  }

  for (const m of d.missingInfo) add("warning", "missing_data", m);
  return issues;
}
