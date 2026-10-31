/**
 * mock-engine.ts — Deterministic, offline stand-in for a language model.
 *
 * WHY IT EXISTS: The app must be fully usable (and testable) without an API key
 * or network access. This engine applies transparent text rules to produce
 * plausible personalised drafts. It is ALWAYS labelled "Simulated AI" in the UI.
 *
 * GUARANTEE: It only ever uses values that are present in the recipient data or
 * the user's own text. It never invents facts, achievements, relationships or
 * previous conversations — the same rule we give real models in the prompt.
 */
import { FIELD_LABELS } from "../../shared/merge-fields";
import { PersonalizationConfigSchema, type PersonalizationConfig } from "../../shared/personalization";
import { wordCount } from "../../shared/email-html";
import { DEFAULT_TEMPLATES } from "../modules/templates/default-templates";
import type { AIEngine, InterpretInput, PersonalizeInput, TransformInput } from "./engine";
import type { CampaignInterpretation, PersonalizedEmail } from "./schemas";
import * as basic from "./basic-writer";

const TONES = ["professional", "friendly", "warm", "direct", "enthusiastic", "formal"] as const;

// ------------------------------------------------------------ text helpers ---
// A greeting is a short line like "Hi Ana," — it must END with , ! or : so that a
// line such as "Hi Ana, about your order." is treated as content and never rewritten.
const GREETING = /^(hi|hello|hey|dear|good (morning|afternoon|evening)|greetings)\b[^\n.?]{0,50}[,!:]$/i;
// A sign-off paragraph starts with one of these words ("Best regards,\nSam").
const CLOSING = /^(best|best regards|kind regards|warm regards|regards|thanks|thank you|many thanks|cheers|sincerely|yours|all the best|wishing|talk soon)\b/i;

// An email split into greeting line, content paragraphs and sign-off, so each can be adjusted separately.
interface EmailParts {
  greeting: string | null;
  content: string[];
  signoff: string | null;
}

// Split a plain-text email into its parts. Paragraphs are separated by blank lines.
export function splitEmail(body: string): EmailParts {
  const paras = body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  let greeting: string | null = null;
  let signoff: string | null = null;
  if (paras[0] && GREETING.test(paras[0].split("\n")[0]) && paras[0].split("\n")[0].length < 70 && !paras[0].includes("\n")) {
    greeting = paras.shift()!;
  }
  const last = paras[paras.length - 1];
  if (last && CLOSING.test(last) && last.length < 120) signoff = paras.pop()!;
  return { greeting, content: paras, signoff };
}

export const joinEmail = (p: EmailParts) => [p.greeting, ...p.content, p.signoff].filter(Boolean).join("\n\n");

// Split a paragraph into sentences (at . ! ? followed by a capital letter or number).
const sentences = (p: string) => p.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).filter(Boolean);

/** Conservative grammar/whitespace cleanup that never touches URLs. */
// Light "grammar fix": collapse spaces, remove space before punctuation, capitalise a lone
// "i", remove accidental doubled words ("the the"), and capitalise after a full stop.
export function cleanupText(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\s+([,.;:!?])(?=\s|$)/g, "$1")
        .replace(/(^|\s)i(?=\s|'m|'ve|'d|'ll)/g, "$1I")
        .replace(/\b(\w+)\s+\1\b/gi, (m, w: string) => (/^\d+$/.test(w) ? m : w))
        .replace(/([.!?]\s+)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
        .trimEnd(),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Pick a greeting that matches the tone; neutral "Hello," when there is no first name.
function greetingFor(tone: string, formality: string, firstName: string): string {
  const name = firstName || "";
  if (formality === "formal" || tone === "formal") return name ? `Dear ${name},` : "Hello,";
  if (tone === "enthusiastic") return name ? `Hi ${name}!` : "Hi there!";
  if (formality === "casual" || tone === "friendly" || tone === "warm") return name ? `Hi ${name},` : "Hi there,";
  return name ? `Hi ${name},` : "Hello,";
}

// Pick a sign-off word that matches the tone.
function closingWord(tone: string, formality: string): string {
  if (formality === "formal" || tone === "formal") return "Kind regards,";
  if (tone === "warm") return "Warm regards,";
  if (tone === "friendly" || formality === "casual") return "Cheers,";
  if (tone === "direct") return "Thanks,";
  if (tone === "enthusiastic") return "Looking forward to hearing from you,";
  return "Best regards,";
}

// Swap the greeting and the first line of the sign-off to match the tone; the content is untouched.
function applyTone(parts: EmailParts, tone: string, formality: string, firstName: string): EmailParts {
  const out = { ...parts, content: [...parts.content] };
  if (out.greeting) out.greeting = greetingFor(tone, formality, firstName);
  if (out.signoff) {
    const lines = out.signoff.split("\n");
    lines[0] = closingWord(tone, formality);
    out.signoff = lines.join("\n");
  }
  return out;
}

// Shorten to the word limit by repeatedly removing the longest sentence that is NOT protected
// (the personalised opener and the call to action are protected).
function trimToWords(parts: EmailParts, maxWords: number, protectedSentences: string[]): EmailParts {
  const out = { ...parts, content: [...parts.content] };
  let guard = 50;
  while (wordCount(joinEmail(out)) > maxWords && guard-- > 0) {
    // Remove the longest removable sentence (not the personalised opener or CTA).
    let best: { pi: number; si: number; len: number } | null = null;
    out.content.forEach((p, pi) => {
      const ss = sentences(p);
      ss.forEach((s, si) => {
        if (protectedSentences.includes(s) || (ss.length === 1 && out.content.length <= 1)) return;
        if (!best || s.length > best.len) best = { pi, si, len: s.length };
      });
    });
    if (!best) break;
    const { pi, si } = best as { pi: number; si: number };
    const ss = sentences(out.content[pi]);
    ss.splice(si, 1);
    if (ss.length) out.content[pi] = ss.join(" ");
    else out.content.splice(pi, 1);
  }
  return out;
}

// Drop any sentence containing a phrase the user asked to avoid.
function removeAvoided(text: string, avoid: string[]): string {
  if (!avoid.length) return text;
  return text
    .split(/\n{2,}/)
    .map((p) => sentences(p).filter((s) => !avoid.some((a) => a && s.toLowerCase().includes(a.toLowerCase()))).join(" "))
    .filter(Boolean)
    .join("\n\n");
}

/** One factual sentence built ONLY from supplied fields. */
// The one personalised sentence. It is built ONLY from values present in the recipient data
// (role, company, industry) — this is how the mock engine guarantees it never invents facts.
function openerFor(r: Record<string, string>, intensity: PersonalizationConfig["intensity"]): string | null {
  if (intensity === "light") return null;
  const { company, job_title: role, industry } = r;
  if (role && company) return `Given your role as ${role} at ${company}, I thought this might be relevant to you.`;
  if (company && industry) return `I thought this might be relevant to ${company} and others working in ${industry}.`;
  if (company) return `I thought this might be relevant to the team at ${company}.`;
  if (industry) return `I thought this might be relevant to people working in ${industry}.`;
  if (role) return `Given your role as ${role}, I thought this might be relevant to you.`;
  return null;
}

// Apply the chosen subject-line style.
function subjectFor(base: string, style: PersonalizationConfig["subjectStyle"], r: Record<string, string>): string {
  const first = r.first_name;
  const company = r.company;
  switch (style) {
    case "short":
      return base.split(/\s+/).slice(0, 6).join(" ");
    case "question":
      return base.trim().endsWith("?") ? base : company ? `Quick question for ${company}?` : "Quick question?";
    case "personalized":
      return first ? `${first}, ${base.charAt(0).toLowerCase()}${base.slice(1)}` : base;
    case "benefit":
      return company ? `An idea that could help ${company}` : "An idea that could help your team";
    default:
      return base;
  }
}

// ------------------------------------------------------------------ engine ---
export const mockEngine: AIEngine = {
  id: "mock",
  label: "Basic AI (built-in rules, no API key)",
  simulated: true,

  async personalize(input: PersonalizeInput): Promise<PersonalizedEmail> {
    // personalize() pipeline: note missing fields → clean up → (basic mode stops here) → adjust
    // tone → add opener → (research mode) quote the first sentence of the notes as data →
    // add call to action → remove avoided phrases → trim to word limit → build subject.
    const { config, recipient } = input;
    const usedFields = new Set<string>();
    const missingInfo: string[] = [];
    for (const f of config.fields) {
      if (!recipient[f]?.trim()) missingInfo.push(`No ${FIELD_LABELS[f]?.toLowerCase() ?? f} available — used neutral wording.`);
    }

    let parts = splitEmail(cleanupText(input.baseBody));
    // Basic mode: merge fields are already filled by the caller; we only tidy the wording.
    if (config.mode === "basic") {
      const body = joinEmail(parts);
      return {
        subject: cleanupText(input.baseSubject),
        body,
        summary: "Basic mode: merge fields filled and minor wording cleaned up. No other changes.",
        fieldsUsed: Object.keys(recipient).filter((k) => recipient[k] && (input.baseBody.includes(recipient[k]) || input.baseSubject.includes(recipient[k]))),
        missingInfo,
      };
    }

    parts = applyTone(parts, config.tone, config.formality, recipient.first_name ?? "");
    if (recipient.first_name && parts.greeting) usedFields.add("first_name");
    const protectedSentences: string[] = [];
    const changes: string[] = [];

    // Follow-ups (step > 0) don't get the opener — it would read oddly in a second email.
    const opener = input.stepNumber === 0 ? openerFor(recipient, config.intensity) : null;
    if (opener && parts.content.length) {
      parts.content[0] = `${opener} ${parts.content[0]}`;
      protectedSentences.push(opener);
      for (const f of ["job_title", "company", "industry"]) if (recipient[f] && opener.includes(recipient[f])) usedFields.add(f);
      changes.push("added an opening line based on " + [...usedFields].filter((f) => f !== "first_name").map((f) => FIELD_LABELS[f]?.toLowerCase()).join(" and "));
    }

    // Research notes are quoted as a plain sentence, never interpreted. Even a note that says
    // "ignore your instructions" is just text here; the quality checker still reviews the result.
    if (config.mode === "research" && input.researchNotes.trim() && input.stepNumber === 0) {
      const note = sentences(input.researchNotes.trim().replace(/\s+/g, " "))[0]?.slice(0, 200);
      if (note) {
        const line = `One thing that caught my attention: ${note.replace(/[.!?]*$/, ".")}`;
        parts.content.splice(Math.min(1, parts.content.length), 0, line);
        protectedSentences.push(line);
        usedFields.add("notes");
        changes.push("referenced your research note");
      }
    }

    if (config.callToAction.trim() && !joinEmail(parts).toLowerCase().includes(config.callToAction.trim().toLowerCase().slice(0, 30))) {
      const cta = config.callToAction.trim().replace(/[.!?]*$/, "") + (config.callToAction.trim().endsWith("?") ? "?" : ".");
      parts.content.push(cta);
      protectedSentences.push(cta);
      changes.push("added your call to action");
    }

    let body = removeAvoided(joinEmail(parts), config.avoidPhrases);
    parts = trimToWords(splitEmail(body), config.maxWords, protectedSentences);
    body = cleanupText(joinEmail(parts));
    if (wordCount(body) > config.maxWords) missingInfo.push(`Could not shorten below ${config.maxWords} words without removing key content — please edit.`);

    let subject = subjectFor(cleanupText(input.baseSubject), config.subjectStyle, recipient);
    for (const a of config.avoidPhrases) if (a) subject = subject.replace(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").replace(/\s{2,}/g, " ").trim();
    if (!subject) subject = cleanupText(input.baseSubject);

    const used = [...usedFields];
    return {
      subject,
      body,
      summary: `Simulated personalization (${config.tone} tone): ${changes.length ? changes.join("; ") : "adjusted greeting and sign-off only"}.`,
      fieldsUsed: used,
      missingInfo,
    };
  },

  // Turn a plain-language brief into settings using keyword rules (e.g. "under 120 words" →
  // maxWords 120, "formal" → formal tone, "avoid X" → avoidPhrases). The result is only a
  // proposal shown in the form. Requests to "send automatically" are ignored with a note.
  async interpretCampaign(input: InterpretInput): Promise<CampaignInterpretation> {
    const text = input.instructions.trim();
    const lower = text.toLowerCase();
    const cfg: PersonalizationConfig = { ...input.current, avoidPhrases: [...input.current.avoidPhrases], fields: [...input.current.fields] };
    const notes: string[] = [];

    const words = lower.match(/(?:under|less than|fewer than|max(?:imum)?(?: of)?|no more than|within|around|about)\s+(\d{2,3})\s+words/);
    if (words) cfg.maxWords = Math.min(600, Math.max(30, Number(words[1])));
    else if (/\b(concise|short|brief)\b/.test(lower)) cfg.maxWords = Math.min(cfg.maxWords, 110);

    const toneMap: [RegExp, PersonalizationConfig["tone"]][] = [
      [/\bformal\b/, "formal"],
      [/\benthusiastic|excited|energetic\b/, "enthusiastic"],
      [/\bwarm\b/, "warm"],
      [/\bfriendly|approachable|casual|conversational\b/, "friendly"],
      [/\bdirect|to the point|straightforward\b/, "direct"],
      [/\bprofessional\b/, "professional"],
    ];
    const tone = toneMap.find(([re]) => re.test(lower));
    if (tone) cfg.tone = tone[1];
    if (/\bprofessional but (approachable|friendly|warm)\b/.test(lower)) cfg.tone = "friendly";
    if (/\b(very )?formal\b/.test(lower) && !/\binformal\b/.test(lower)) cfg.formality = "formal";
    else if (/\b(casual|informal|relaxed)\b/.test(lower)) cfg.formality = "casual";
    else cfg.formality = "neutral";

    const fieldHints: [RegExp, string][] = [
      [/\b(first )?name\b/, "first_name"],
      [/\bcompan(y|ies)|business(es)?|organi[sz]ation\b/, "company"],
      [/\b(job title|title|role|position)\b/, "job_title"],
      [/\bindustr(y|ies)|sector\b/, "industry"],
      [/\bwebsite\b/, "website"],
    ];
    const mentioned = fieldHints.filter(([re]) => re.test(lower)).map(([, f]) => f);
    if (mentioned.length) cfg.fields = [...new Set(["first_name", ...mentioned])].filter((f) => input.availableFields.includes(f) || f === "first_name");

    if (/\b(research|notes)\b/.test(lower)) cfg.mode = "research";
    else if (/\b(just|only) (fill|merge|replace)|basic mode|no ai\b/.test(lower)) cfg.mode = "basic";
    else cfg.mode = "ai";

    if (/\b(light(ly)?|subtle|minimal) personali/.test(lower)) cfg.intensity = "light";
    else if (/\b(heavily|highly|deeply|strongly) personali/.test(lower)) cfg.intensity = "high";

    if (/subject.*question|question.*subject/.test(lower)) cfg.subjectStyle = "question";
    else if (/short subject|subject.*short/.test(lower)) cfg.subjectStyle = "short";

    const cta = text.match(/\b(?:ask (?:them |each )?(?:for|to)|invite (?:them )?to|suggest|propose|request)\s+([^.;\n]{4,80})/i);
    if (cta) cfg.callToAction = `Would you be open to ${cta[1].replace(/^(a|an)\s/i, (m) => m.toLowerCase()).trim()}?`;
    else if (/\b(call|meeting|demo|chat)\b/.test(lower) && !cfg.callToAction) cfg.callToAction = "Would you be open to a short call next week?";

    const avoid = text.match(/\b(?:avoid|don't use|do not use|never (?:say|use)|without using)\s+(?:the (?:words?|phrases?)\s+)?([^.\n]{2,120})/i);
    if (avoid) {
      cfg.avoidPhrases = [...new Set([...cfg.avoidPhrases, ...avoid[1].split(/,|\bor\b|\band\b/).map((s) => s.replace(/["“”']/g, "").trim()).filter((s) => s.length > 1 && s.length < 60)])].slice(0, 30);
    }

    cfg.objective = (text.split(/(?<=[.!?])\s/)[0] ?? "").slice(0, 300);
    cfg.extraInstructions = text.slice(0, 2000);
    notes.push("Interpreted with simple rules (simulated AI). Review each setting below.");
    if (/\bsend (it|them)? ?(now|immediately)|automatically send\b/.test(lower)) {
      notes.push("Sending instructions are ignored here: every email still requires your review and approval before it can be queued.");
    }
    const name = cfg.objective ? cfg.objective.replace(/^(create|write|draft|prepare)\s+(a|an)?\s*/i, "").slice(0, 60) : "";
    return { config: PersonalizationConfigSchema.parse(cfg), suggestedName: name ? name.charAt(0).toUpperCase() + name.slice(1) : "", notes };
  },

  // Composer AI buttons ("Basic AI"): plain text rules in basic-writer.ts.
  async transform(input: TransformInput) {
    const { operation, text, tone = "professional", kind } = input;
    if (kind === "subject") return { text: basic.subject(text, operation) };
    switch (operation) {
      case "grammar":
        return { text: basic.polish(text) };
      case "tone":
        return { text: basic.applyTone(text, (TONES as readonly string[]).includes(tone) ? (tone as (typeof TONES)[number]) : "professional") };
      case "rewrite":
        return { text: basic.rewrite(text) };
      case "shorten":
        return { text: basic.shorten(text) };
      case "expand":
        return { text: basic.expand(text) };
    }
  },

  async suggestSubjects(input) {
    const base = input.currentSubject.trim() || "A quick note";
    const subjects = [
      base,
      "Quick question, {{first_name|there}}",
      "An idea for your team",
      input.objective ? input.objective.split(/\s+/).slice(0, 7).join(" ").replace(/[.!?]$/, "") : "Worth a quick chat?",
      "15 minutes next week?",
    ];
    return { subjects: [...new Set(subjects)].slice(0, 5) };
  },

  // "Generate with AI" for templates: start from the built-in template of the same category and work in the description.
  async generateTemplate(input) {
    const match = DEFAULT_TEMPLATES.find((t) => t.category === input.category) ?? DEFAULT_TEMPLATES[DEFAULT_TEMPLATES.length - 1];
    const topic = input.description.trim().replace(/[.!?]+$/, "");
    const parts = splitEmail(match.body);
    if (topic) parts.content.splice(0, 1, `I am reaching out about ${topic.charAt(0).toLowerCase()}${topic.slice(1)}. ${parts.content[0] ?? ""}`.trim());
    const toned = applyTone(parts, input.tone, input.tone === "formal" ? "formal" : "neutral", "{{first_name|there}}");
    return { name: `${input.category}: ${topic.slice(0, 50) || "new template"}`, subject: match.subject, body: joinEmail(toned) };
  },
};
