/**
 * Composer.tsx — The email editor used by the campaign wizard, template
 * editor and draft review.
 *
 * Features: merge-field insertion at the cursor, AI rewrite / shorten /
 * expand / tone / grammar, subject suggestions, undo & redo (a history stack
 * of {subject, body} snapshots), live placeholder validation and a preview
 * rendered for a sample contact with the same merge logic the server uses.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { LuEye, LuPencil, LuRedo2, LuSparkles, LuUndo2, LuWandSparkles } from "react-icons/lu";
import { Button, Callout, SimulatedBadge, useToast } from "../../components/ui";
import { Letter } from "../../components/Letter";
import { api, errorMessage } from "../../lib/api";
import { contactMergeData, FIELD_LABELS, placeholderSyntaxErrors, renderTemplate, STANDARD_FIELDS, unknownPlaceholders } from "../../../shared/merge-fields";
import { TONES } from "../../../shared/personalization";
import { wordCount } from "../../../shared/email-html";

export interface ComposerValue { subject: string; body: string }
interface SampleContact { first_name: string; last_name: string; company: string; job_title: string; industry: string; email: string; custom_fields?: Record<string, string> }

// Personalise buttons: the common ones are always shown, the rest behind "More…".
const COMMON_FIELDS: string[] = ["first_name", "company", "job_title"];
const MORE_FIELDS: string[] = [...STANDARD_FIELDS.filter((f) => f !== "email" && !COMMON_FIELDS.includes(f)), "sender_name"];

// Used for the preview when no real recipient has been chosen yet.
const DEFAULT_SAMPLE: SampleContact = { first_name: "Alex", last_name: "Rivera", company: "Acme Studio", job_title: "Operations Lead", industry: "Design", email: "alex@example.com" };

export function Composer({ value, onChange, customFields = [], sample, senderName = "You", objective = "", onNeedAccount }: {
  value: ComposerValue; onChange: (v: ComposerValue) => void; customFields?: string[]; sample?: SampleContact | null; senderName?: string; objective?: string;
  /** Visitors without an account (the "Try it" page): AI buttons ask them to sign in instead of calling the server. */
  onNeedAccount?: () => void;
}) {
  const toast = useToast();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  // Remembers whether the subject or body had focus last, so merge-field chips insert in the right box.
  const lastFocus = useRef<"subject" | "body">("body");
  // Undo/redo: `history` is a list of {subject, body} snapshots and `pos` points at the current one.
  // Typing is snapshotted after a 600 ms pause; AI actions and field insertions snapshot immediately.
  const [history, setHistory] = useState<ComposerValue[]>([value]);
  const [pos, setPos] = useState(0);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState<string | null>(null);
  const [tone, setTone] = useState<string>("friendly");
  const [subjects, setSubjects] = useState<string[] | null>(null);
  const [aiSimulated, setAiSimulated] = useState(false);
  const [moreFields, setMoreFields] = useState(false);

  // Record a snapshot for undo after the user pauses typing.
  useEffect(() => {
    const t = setTimeout(() => {
      const cur = history[pos];
      if (cur && cur.subject === value.subject && cur.body === value.body) return;
      const next = [...history.slice(0, pos + 1), value].slice(-50);
      setHistory(next);
      setPos(next.length - 1);
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Apply a change AND record it in history (drops any "redo" entries after the current position).
  const apply = useCallback((v: ComposerValue) => {
    const next = [...history.slice(0, pos + 1), v].slice(-50);
    setHistory(next);
    setPos(next.length - 1);
    onChange(v);
  }, [history, pos, onChange]);

  const undo = () => { if (pos > 0) { setPos(pos - 1); onChange(history[pos - 1]); } };
  const redo = () => { if (pos < history.length - 1) { setPos(pos + 1); onChange(history[pos + 1]); } };

  // Insert {{field}} at the cursor (replacing any selected text), then put the cursor after it.
  const insertField = (field: string) => {
    const token = `{{${field}}}`;
    const el = lastFocus.current === "subject" ? subjectRef.current : bodyRef.current;
    const key = lastFocus.current;
    const text = value[key];
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    apply({ ...value, [key]: text.slice(0, start) + token + text.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); });
  };

  // AI helpers (rewrite / shorten / expand / tone / grammar). The server runs the active AI
  // engine; the result replaces the text and can be undone. Merge fields are preserved.
  const transform = async (operation: string, kind: "body" | "subject" = "body") => {
    const text = value[kind];
    if (!text.trim()) return toast("Write something first.", "err");
    if (onNeedAccount) return onNeedAccount();
    setBusy(operation);
    try {
      const r = await api.post<{ text: string; simulated: boolean }>("/api/ai/transform", { operation, text, tone, kind });
      setAiSimulated(r.simulated);
      if (r.text.trim() === text.trim()) return toast("Looks good already — nothing to change.", "info");
      apply({ ...value, [kind]: r.text });
      toast("Updated. Use Undo to go back.", "info");
    } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(null); }
  };
  const suggest = async () => {
    if (onNeedAccount) return onNeedAccount();
    setBusy("subjects");
    try {
      const r = await api.post<{ subjects: string[]; simulated: boolean }>("/api/ai/subjects", { body: value.body, currentSubject: value.subject, objective });
      setSubjects(r.subjects);
      setAiSimulated(r.simulated);
    } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(null); }
  };

  // Live validation using the SAME shared code the server uses, so problems show while typing.
  const syntax = [...placeholderSyntaxErrors(value.subject), ...placeholderSyntaxErrors(value.body)];
  const unknown = unknownPlaceholders(`${value.subject}\n${value.body}`, customFields);
  const s = sample ?? DEFAULT_SAMPLE;
  const data = contactMergeData({ ...s, custom_fields: s.custom_fields ?? {} }, senderName);
  // Preview = the template with merge fields filled for the sample contact. AI personalisation
  // is not applied here; it happens during generation.
  const preview = { subject: renderTemplate(value.subject, data), body: renderTemplate(value.body, data) };
  const missing = [...new Set([...preview.subject.missing, ...preview.body.missing])];

  return (
    <div className="stack">
      <div className="row">
        <div className="seg" role="group" aria-label="Editor mode">
          <button type="button" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}><LuPencil aria-hidden /> Write</button>
          <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}><LuEye aria-hidden /> Preview</button>
        </div>
        <span style={{ flex: 1 }} />
        <Button size="sm" variant="ghost" icon={<LuUndo2 />} disabled={pos === 0} onClick={undo} aria-label="Undo">Undo</Button>
        <Button size="sm" variant="ghost" icon={<LuRedo2 />} disabled={pos >= history.length - 1} onClick={redo} aria-label="Redo">Redo</Button>
      </div>

      {mode === "edit" ? (
        <>
          <label className="field">
            <span>Subject</span>
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input ref={subjectRef} className="input" value={value.subject} onFocus={() => (lastFocus.current = "subject")} onChange={(e) => onChange({ ...value, subject: e.target.value })} placeholder="Write a short subject" aria-label="Subject" />
              <Button type="button" size="sm" icon={<LuSparkles />} loading={busy === "subjects"} onClick={suggest}>Suggest</Button>
            </div>
          </label>
          {subjects && (
            <div className="panel panel-pad" style={{ padding: 12 }}>
              <div className="row small muted" style={{ marginBottom: 6 }}>Subject ideas {aiSimulated && <SimulatedBadge />}<span style={{ flex: 1 }} /><button className="btn btn-ghost btn-sm" onClick={() => setSubjects(null)}>Close</button></div>
              <div className="stack" style={{ gap: 4 }}>
                {subjects.map((sj) => <button key={sj} type="button" className="btn btn-ghost btn-sm" style={{ justifyContent: "flex-start" }} onClick={() => { apply({ ...value, subject: sj }); setSubjects(null); }}>{sj}</button>)}
              </div>
            </div>
          )}
          {/* Personalisation buttons: plain names on the buttons; the {{…}} code they insert is
              replaced with each recipient's details when the emails are prepared. */}
          <div className="field">
            <span>Personalise <span className="hint">— click to add the recipient's details where your cursor is</span></span>
            <div className="chips">
              {(moreFields ? [...COMMON_FIELDS, ...MORE_FIELDS, ...customFields] : COMMON_FIELDS).map((f) => (
                <button type="button" key={f} className="chip chip-friendly" title={`Adds {{${f}}} — replaced with each person's ${(FIELD_LABELS[f] ?? f).toLowerCase()}`} onClick={() => insertField(f)}>+ {FIELD_LABELS[f] ?? f}</button>
              ))}
              <button type="button" className="chip chip-more" onClick={() => setMoreFields(!moreFields)}>{moreFields ? "Fewer" : "More…"}</button>
            </div>
          </div>
          <label className="field">
            <span>Message</span>
            <textarea ref={bodyRef} className="textarea letter-input" value={value.body} onFocus={() => (lastFocus.current = "body")} onChange={(e) => onChange({ ...value, body: e.target.value })} aria-label="Message body" placeholder={"Write your message here.\n\nTip: use the Personalise buttons above to add each person's name."} />
            <span className="hint">{wordCount(value.body)} words</span>
          </label>
          <div className="row">
            <span className="small muted ai-label"><LuWandSparkles aria-hidden /> AI help</span>
            <Button type="button" size="sm" loading={busy === "rewrite"} onClick={() => transform("rewrite")}>Rewrite</Button>
            <Button type="button" size="sm" loading={busy === "shorten"} onClick={() => transform("shorten")}>Shorten</Button>
            <Button type="button" size="sm" loading={busy === "expand"} onClick={() => transform("expand")}>Expand</Button>
            <Button type="button" size="sm" loading={busy === "grammar"} onClick={() => transform("grammar")}>Fix grammar</Button>
            <select className="select select-sm" aria-label="Tone" value={tone} onChange={(e) => setTone(e.target.value)}>
              {TONES.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
            </select>
            <Button type="button" size="sm" loading={busy === "tone"} onClick={() => transform("tone")}>Apply tone</Button>
            {aiSimulated && <span title="Basic AI fixes grammar and adjusts greeting, opening and sign-off with simple rules. For full rewriting, the admin can add an AI key (Admin → System health)."><SimulatedBadge label="Basic AI" /></span>}
          </div>
        </>
      ) : (
        <>
          <p className="small muted" style={{ margin: 0 }}>Preview for {sample ? "your first recipient" : "a sample contact"} with merge fields filled. AI personalisation happens in the next steps.</p>
          <Letter to={`${[s.first_name, s.last_name].filter(Boolean).join(" ")} <${s.email}>`} from={senderName} subject={preview.subject.output} body={preview.body.output} />
        </>
      )}
      {syntax.map((e) => <Callout key={e} tone="err">{e}</Callout>)}
      {unknown.length > 0 && <Callout tone="warn">Unknown field{unknown.length > 1 ? "s" : ""}: {unknown.map((u) => `{{${u}}}`).join(", ")}. Import a column with that name or fix the spelling.</Callout>}
      {mode === "preview" && missing.length > 0 && <Callout tone="warn">This contact has no value for {missing.map((m) => `{{${m}}}`).join(", ")} — add a fallback like {`{{${missing[0]}|…}}`}.</Callout>}
    </div>
  );
}
