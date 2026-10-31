/**
 * PersonalizationForm.tsx — The natural-language brief and the structured
 * settings it turns into. The AI only PROPOSES settings; the user sees and can
 * change every value before anything is generated.
 */
import { useState } from "react";
import { LuSparkles } from "react-icons/lu";
import { Button, Callout, SelectField, SimulatedBadge, TextArea, TextField, useToast } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { FIELD_LABELS, STANDARD_FIELDS } from "../../../shared/merge-fields";
import { MODE_LABELS, PERSONALIZATION_MODES, TONES, type PersonalizationConfig } from "../../../shared/personalization";

export function PersonalizationForm({ campaignId, instructions, onInstructions, config, onConfig, customFields }: {
  campaignId: string; instructions: string; onInstructions: (s: string) => void; config: PersonalizationConfig; onConfig: (c: PersonalizationConfig) => void; customFields: string[];
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [simulated, setSimulated] = useState(false);
  // Update one setting while keeping the others (typed so only valid keys/values compile).
  const set = <K extends keyof PersonalizationConfig>(k: K, v: PersonalizationConfig[K]) => onConfig({ ...config, [k]: v });

  // Send the plain-language brief to the AI, which returns PROPOSED settings. They are only
  // placed in the form — nothing is saved until "Save and continue", and the brief can never
  // change approval or sending rules.
  const interpret = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ config: PersonalizationConfig; notes: string[]; simulated: boolean }>(`/api/campaigns/${campaignId}/interpret`, { instructions });
      onConfig(r.config);
      setNotes(r.notes);
      setSimulated(r.simulated);
      toast("Settings filled in from your description — check them below.");
    } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(false); }
  };

  // Fields the user may allow the AI to see. Email is never offered: addresses are not shared with AI providers.
  const fieldChoices = [...STANDARD_FIELDS.filter((f) => f !== "email" && f !== "full_name"), ...customFields];
  return (
    <div className="stack">
      <div className="panel panel-pad stack">
        <TextArea label="Describe this campaign in your own words" value={instructions} onChange={(e) => onInstructions(e.target.value)}
          placeholder="Create a concise partnership introduction for these contacts. Use a professional but approachable tone. Personalise the opening using the company name and ask for a short call."
          hint="Optional. This fills in the settings below for you; you can also set them directly." style={{ minHeight: 96 }} />
        <div className="row">
          <Button icon={<LuSparkles />} loading={busy} disabled={instructions.trim().length < 3} onClick={interpret}>Turn into settings</Button>
          {simulated && <SimulatedBadge label="Interpreted by simulated AI" />}
        </div>
        {notes.map((n) => <Callout key={n} tone="info">{n}</Callout>)}
      </div>

      <div className="panel panel-pad stack">
        <h3>Personalisation settings</h3>
        <SelectField label="Mode" value={config.mode} onChange={(e) => set("mode", e.target.value as PersonalizationConfig["mode"])}>
          {PERSONALIZATION_MODES.map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
        </SelectField>
        {config.mode === "research" && <Callout tone="info">Research-assisted mode uses the notes stored on each contact. No external research service is connected, so nothing is looked up online.</Callout>}
        <div className="grid-3">
          <SelectField label="Tone" value={config.tone} onChange={(e) => set("tone", e.target.value as PersonalizationConfig["tone"])}>{TONES.map((t) => <option key={t}>{t}</option>)}</SelectField>
          <SelectField label="Formality" value={config.formality} onChange={(e) => set("formality", e.target.value as PersonalizationConfig["formality"])}>
            <option value="casual">Casual</option><option value="neutral">Neutral</option><option value="formal">Formal</option>
          </SelectField>
          <TextField label="Maximum words" type="number" min={30} max={600} value={config.maxWords} onChange={(e) => set("maxWords", Math.max(30, Math.min(600, Number(e.target.value) || 30)))} />
          <SelectField label="Personalisation intensity" value={config.intensity} onChange={(e) => set("intensity", e.target.value as PersonalizationConfig["intensity"])}>
            <option value="light">Light — greeting only</option><option value="medium">Medium — one tailored line</option><option value="high">High — tailored throughout</option>
          </SelectField>
          <SelectField label="Subject line" value={config.subjectStyle} onChange={(e) => set("subjectStyle", e.target.value as PersonalizationConfig["subjectStyle"])}>
            <option value="keep">Keep my subject</option><option value="short">Short</option><option value="question">Question</option><option value="benefit">Benefit-led</option><option value="personalized">Include their name</option>
          </SelectField>
          <TextField label="Call to action" value={config.callToAction} onChange={(e) => set("callToAction", e.target.value)} placeholder="Would you be open to a short call?" />
        </div>
        <TextArea label="Extra writing instructions" value={config.extraInstructions} onChange={(e) => set("extraInstructions", e.target.value)} style={{ minHeight: 70 }} />
        <TextField label="Words or claims to avoid" value={config.avoidPhrases.join(", ")} onChange={(e) => set("avoidPhrases", e.target.value.split(",").map((s) => s.trim()).filter(Boolean))} hint="Comma-separated. The quality check flags any that slip through." />
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">Recipient details the AI may use</legend>
          <div className="chips" style={{ marginTop: 6 }}>
            {fieldChoices.map((f) => (
              <label key={f} className="check" style={{ marginRight: 12 }}>
                <input type="checkbox" checked={config.fields.includes(f)} onChange={(e) => set("fields", e.target.checked ? [...config.fields, f] : config.fields.filter((x) => x !== f))} />
                {FIELD_LABELS[f] ?? f}
              </label>
            ))}
          </div>
          <span className="hint">Only these fields are shared with the AI provider. Email addresses are never shared.</span>
        </fieldset>
      </div>
    </div>
  );
}
