/**
 * basic-writer.ts — The "Basic AI" behind the composer buttons (Rewrite, Shorten,
 * Expand, Fix grammar, Apply tone) when no real AI key is set.
 *
 * WHY: before this, the offline engine only swapped an existing greeting and
 * sign-off. A message like "hi anurag its a trial email hope it gets delivered"
 * has neither, so every button returned the same text and looked broken.
 *
 * WHAT IT DOES (plain rules, no network, no invented facts):
 *   polish()  — capital letters, "i" → "I", common missing apostrophes (its a,
 *               dont, im…), text-speak (u, pls, thx), run-on "… email hope …",
 *               a full stop at the end, and "hi anurag ..." → "Hi Anurag," on its
 *               own line.
 *   tone      — greeting, a short opening line and a sign-off that match the
 *               tone; formal expands contractions, friendly uses them.
 *   shorten   — removes filler words and pleasantries, then the longest extra sentences.
 *   expand    — adds a polite opening and closing lines (never new facts).
 *   rewrite   — polish + a clear email shape (greeting / message / sign-off).
 *
 * A real model (Gemini, OpenAI or Claude — set by the admin) does much better;
 * the UI labels this mode "Basic AI".
 */
import { wordCount } from "../../shared/email-html";

type Tone = "professional" | "friendly" | "warm" | "direct" | "enthusiastic" | "formal";

const GREETING_LINE = /^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^\n.?]{0,50}[,!:]$/i;
const CLOSING = /^(best|best regards|kind regards|warm regards|regards|thanks|thank you|many thanks|cheers|sincerely|yours|all the best|looking forward)\b/i;

interface Parts { greeting: string | null; content: string[]; signoff: string | null }

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const isPlaceholder = (w: string) => w.startsWith("{{");

// Words people often type without the apostrophe. ("lets", "ill", "id" are real words, so not here.)
const APOSTROPHES: Record<string, string> = {
  dont: "don't", cant: "can't", wont: "won't", doesnt: "doesn't", isnt: "isn't", didnt: "didn't", wasnt: "wasn't",
  arent: "aren't", couldnt: "couldn't", wouldnt: "wouldn't", shouldnt: "shouldn't", havent: "haven't", hasnt: "hasn't",
  thats: "that's", whats: "what's", theres: "there's", im: "I'm", ive: "I've", youre: "you're", theyre: "they're",
};

/** Fix the most common typing slips. URLs and {{placeholders}} are left alone. */
function fixWords(line: string): string {
  if (/https?:\/\//.test(line)) return line.replace(/\bi\b(?=\s)/g, "I");
  return line
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])(?=\s|$)/g, "$1")
    .replace(/\bits (a|an|the|been|not|going|great|good|nice|just|ok|okay|fine)\b/gi, (_m, w: string) => `it's ${w}`)
    .replace(/\b[a-z]+\b/gi, (w: string) => {
      const fixed = APOSTROPHES[w.toLowerCase()];
      return fixed ? (w[0] === w[0].toUpperCase() ? cap(fixed) : fixed) : w;
    })
    .replace(/(^|\s)i(?=\s|'m|'ve|'d|'ll|[,.!?]|$)/g, "$1I")
    .replace(/\bu\b/g, "you")
    .replace(/\bur\b/g, "your")
    .replace(/\b(pls|plz)\b/gi, "please")
    .replace(/\b(thx|thnx|tnx)\b/gi, "thanks")
    .replace(/\b(\w+)\s+\1\b/gi, (m, w: string) => (/^\d+$/.test(w) ? m : w));
}

/** Add a full stop before a new thought that was typed without one ("… email hope it …"). */
function splitRunOns(p: string): string {
  return p.replace(/\b(?!(?:i|we|you|they|really|do|also|and|to|would|will|can|still)\b)([a-z]{3,}) (hope|let me know|please let me know|thanks|thank you|looking forward)\b/gi, (_m, w: string, next: string) => `${w}. ${cap(next)}`);
}

/** Capitalise sentence starts and end the paragraph with punctuation. */
function sentenceCase(p: string): string {
  let out = cap(p.trim()).replace(/([.!?]\s+)([a-z])/g, (_m, a: string, c: string) => a + c.toUpperCase());
  if (/[A-Za-z0-9)}]$/.test(out) && !CLOSING.test(out) && !/\{\{[^}]+\}\}$/.test(out)) out += ".";
  return out;
}

/** Split into greeting / content / sign-off. Also recognises "hi anurag its a…" on one line. */
function split(body: string): Parts {
  const paras = body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  let greeting: string | null = null;
  let signoff: string | null = null;
  if (paras[0]) {
    const firstLine = paras[0].split("\n")[0];
    if (GREETING_LINE.test(firstLine) && firstLine.length < 70) {
      greeting = firstLine;
      const rest = paras[0].split("\n").slice(1).join("\n").trim();
      if (rest) paras[0] = rest; else paras.shift();
    } else {
      // "hi anurag its a trial email…" → greeting "Hi Anurag," + the rest as the message.
      const m = paras[0].match(/^(hi|hello|hey|dear)\s+([A-Za-z][\w'-]*|\{\{[^}]+\}\})\s*[,!:-]?\s+([\s\S]+)$/i);
      if (m) {
        greeting = `${cap(m[1].toLowerCase())} ${isPlaceholder(m[2]) ? m[2] : cap(m[2])},`;
        paras[0] = m[3];
      }
    }
  }
  const last = paras[paras.length - 1];
  if (paras.length > 0 && last && CLOSING.test(last) && last.length < 120) signoff = paras.pop()!;
  return { greeting, content: paras, signoff };
}

const join = (p: Parts) => [p.greeting, ...p.content, p.signoff].filter(Boolean).join("\n\n");
const sentences = (p: string) => p.split(/(?<=[.!?])\s+(?=[A-Z0-9"“({])/).filter(Boolean);
const nameIn = (greeting: string | null) => greeting?.match(/^(?:hi|hello|hey|dear)\s+([^,!\s]+)/i)?.[1] ?? "";

/** Grammar, spelling slips and punctuation. Keeps the wording otherwise. */
export function polish(text: string): string {
  const parts = split(text);
  parts.content = parts.content.map((p) => p.split("\n").map((l) => sentenceCase(splitRunOns(fixWords(l)))).join("\n"));
  if (parts.greeting) parts.greeting = fixWords(parts.greeting).replace(/^(\w)/, (c) => c.toUpperCase());
  return join(parts);
}

const OPENERS: Record<Tone, string | null> = {
  professional: "I hope you're well.",
  friendly: "Hope you're doing well!",
  warm: "I hope you're having a lovely week.",
  enthusiastic: "I'm excited to reach out!",
  formal: "I hope this message finds you well.",
  direct: null,
};
const CLOSINGS: Record<Tone, string> = {
  professional: "Best regards,",
  friendly: "Cheers,",
  warm: "Warm regards,",
  enthusiastic: "Looking forward to hearing from you!",
  formal: "Kind regards,",
  direct: "Thanks,",
};
const ALL_OPENERS = Object.values(OPENERS).filter(Boolean) as string[];

function greetingFor(tone: Tone, name: string): string {
  if (tone === "formal") return name ? `Dear ${name},` : "Hello,";
  if (tone === "enthusiastic") return name ? `Hi ${name}!` : "Hi there!";
  if (tone === "friendly") return name ? `Hey ${name},` : "Hi there,";
  return name ? `Hi ${name},` : "Hello,";
}

// Short form ↔ long form. Formal tone uses the long forms, friendly tones the short ones.
const PAIRS: [string, string][] = [["I'm", "I am"], ["it's", "it is"], ["don't", "do not"], ["can't", "cannot"], ["won't", "will not"], ["I'd", "I would"], ["I'll", "I will"], ["we're", "we are"], ["you're", "you are"], ["that's", "that is"]];
/** Replace whole words, keeping a capital first letter ("It's" → "It is"). */
function swapWords(p: string, from: 0 | 1): string {
  return PAIRS.reduce((acc, pair) => {
    const [a, b] = from === 0 ? pair : [pair[1], pair[0]];
    return acc.replace(new RegExp(`\\b${a.replace("'", "'")}\\b`, "gi"), (m) => (m[0] === m[0].toUpperCase() ? cap(b) : b));
  }, p);
}

/** Greeting, opening line and sign-off in the requested tone. */
export function applyTone(text: string, tone: Tone): string {
  const parts = split(polish(text));
  const name = nameIn(parts.greeting);
  parts.greeting = greetingFor(tone, name);
  // Replace any opener we added before, then add the one for this tone.
  parts.content = parts.content.map((p) => sentences(p).filter((s) => !ALL_OPENERS.includes(s)).join(" ")).filter(Boolean);
  const opener = OPENERS[tone];
  if (opener) parts.content.unshift(opener);
  if (tone === "formal") parts.content = parts.content.map((p) => swapWords(p, 0));
  if (tone === "friendly" || tone === "enthusiastic" || tone === "warm") parts.content = parts.content.map((p) => swapWords(p, 1));
  // "Hope it arrives." reads as a fragment in a formal or professional email.
  if (tone === "formal" || tone === "professional") parts.content = parts.content.map((p) => p.replace(/(^|[.!?]\s+)Hope\b/g, "$1I hope"));
  if (tone === "enthusiastic" && parts.content.length > 1) {
    const i = parts.content.length - 1;
    parts.content[i] = parts.content[i].replace(/\.$/, "!");
  }
  const rest = parts.signoff ? parts.signoff.split("\n").slice(1).join("\n") : "{{sender_name}}";
  parts.signoff = `${CLOSINGS[tone]}\n${rest || "{{sender_name}}"}`;
  return join(parts);
}

const FILLER = /\b(just|really|very|actually|basically|simply|quite|totally|literally|honestly|kind of|sort of)\s+/gi;
// Sentences that are ONLY politeness (safe to drop when shortening).
const PLEASANTRY = /^(I hope (you're|you are) (well|doing well)[^.!?]*|Hope you're doing well|I hope this message finds you well|I hope you're having a lovely week|I'm excited to reach out)[.!?]$/i;
// Wordy lead-ins that can go without losing meaning.
const LEAD_INS = /\b(I (just )?wanted to (reach out|get in touch|write to you) (because|as|since) |I wanted to let you know that |I am writing to let you know that |I'm writing to let you know that )/gi;

/** About a third shorter: filler words, pleasantries, then the longest extra sentences. */
export function shorten(text: string): string {
  const parts = split(polish(text));
  parts.content = parts.content
    .map((p) => p.replace(LEAD_INS, "").replace(FILLER, ""))
    .map((p) => sentences(p).map(cap).filter((s) => !PLEASANTRY.test(s)).join(" "))
    .filter(Boolean);
  const target = Math.max(8, Math.round(wordCount(text) * 0.7));
  let guard = 30;
  while (wordCount(parts.content.join(" ")) > target && guard-- > 0) {
    const all = parts.content.flatMap((p, pi) => sentences(p).map((s, si) => ({ s, pi, si })));
    if (all.length <= 1) break;
    const longest = all.slice(1).sort((a, b) => b.s.length - a.s.length)[0]; // keep the first sentence
    const ss = sentences(parts.content[longest.pi]);
    ss.splice(longest.si, 1);
    parts.content[longest.pi] = ss.join(" ");
    parts.content = parts.content.filter(Boolean);
  }
  return join(parts);
}

/** A little longer and warmer — polite framing only, never new facts. */
export function expand(text: string): string {
  const parts = split(applyTone(text, "professional"));
  const extras = ["Please let me know if you have any questions.", "Thank you for your time."];
  const body = parts.content.join(" ");
  for (const e of extras) if (!body.includes(e)) parts.content.push(e);
  return join(parts);
}

/** Clear email shape with professional wording. */
export function rewrite(text: string): string {
  const toned = applyTone(text, "professional");
  // Break one long paragraph (4+ sentences) into two for readability.
  const parts = split(toned);
  parts.content = parts.content.flatMap((p) => {
    const ss = sentences(p);
    return ss.length >= 4 ? [ss.slice(0, Math.ceil(ss.length / 2)).join(" "), ss.slice(Math.ceil(ss.length / 2)).join(" ")] : [p];
  });
  return join(parts);
}

/** Subject lines: tidy capitalisation; "shorten" keeps the first six words. */
export function subject(text: string, op: string): string {
  const t = fixWords(text.trim()).replace(/[.]+$/, "");
  if (op === "shorten") return t.split(/\s+/).slice(0, 6).join(" ");
  return cap(t);
}
