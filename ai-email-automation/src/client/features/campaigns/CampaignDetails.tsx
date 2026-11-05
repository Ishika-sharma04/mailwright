/**
 * CampaignDetails.tsx — Details a template asks for that are not on the contact
 * (e.g. the influencer onboarding confirmation):
 *   - DetailsForm:  fields entered ONCE for everyone (brand, deliverables, product)
 *                   and fields entered PER RECIPIENT (commercial).
 *   - DetailsCheck: the table shown before drafting so every name, deliverable,
 *                   product and commercial can be checked and approved.
 * Values live in the campaign's settings (config.fixedValues / config.recipientValues)
 * and are merged into each draft on the server (drafts.ts → buildDraft).
 */
import { Callout, TextArea, TextField } from "../../components/ui";
import { fullName } from "../../lib/format";
import type { Contact } from "../../lib/types";
import { FIELD_LABELS } from "../../../shared/merge-fields";
import type { PersonalizationConfig } from "../../../shared/personalization";

const HINTS: Record<string, { placeholder: string; hint?: string; long?: boolean }> = {
  brand: { placeholder: "e.g. Mamaearth" },
  deliverables: { placeholder: "e.g. 2 UGC videos and 2 months of ad rights on each", long: true },
  product: { placeholder: "e.g. Vitamin C face wash" },
  commercial: { placeholder: "e.g. 5000", hint: "Amount in INR" },
};
const label = (f: string) => FIELD_LABELS[f] ?? f;

export interface DetailFields { once: string[]; perRecipient: string[] }

/** Problems that must be fixed before moving on (empty list = all filled). */
export function missingDetails(fields: DetailFields, config: PersonalizationConfig, recipients: Contact[]): string[] {
  const problems = fields.once.filter((f) => !(config.fixedValues[f] ?? "").trim()).map((f) => `Fill in ${label(f).toLowerCase()}.`);
  for (const f of fields.perRecipient) {
    const missing = recipients.filter((c) => !(config.recipientValues[c.id]?.[f] ?? "").trim());
    if (missing.length) problems.push(`Add the ${label(f).toLowerCase()} for ${missing.length === 1 ? missing[0].email : `${missing.length} people`}.`);
  }
  return problems;
}

export function DetailsForm({ fields, config, onConfig, recipients }: {
  fields: DetailFields; config: PersonalizationConfig; onConfig: (c: PersonalizationConfig) => void; recipients: Contact[];
}) {
  const setOnce = (f: string, v: string) => onConfig({ ...config, fixedValues: { ...config.fixedValues, [f]: v } });
  const setFor = (id: string, f: string, v: string) =>
    onConfig({ ...config, recipientValues: { ...config.recipientValues, [id]: { ...config.recipientValues[id], [f]: v } } });

  return (
    <div className="stack">
      <Callout tone="info">This email is sent exactly as written. AI won't change any terms or amounts. Only the details below and each person's name are filled in.</Callout>

      {fields.once.length > 0 && (
        <div className="panel panel-pad stack">
          <h3>Campaign details <span className="muted small" style={{ fontWeight: 400 }}>— same for everyone</span></h3>
          <div className="details-once">
            {fields.once.map((f) => {
              const h = HINTS[f] ?? { placeholder: "" };
              const common = { label: label(f), required: true, placeholder: h.placeholder, hint: h.hint, value: config.fixedValues[f] ?? "" };
              return h.long
                ? <TextArea key={f} {...common} style={{ minHeight: 64 }} onChange={(e) => setOnce(f, e.target.value)} />
                : <TextField key={f} {...common} onChange={(e) => setOnce(f, e.target.value)} />;
            })}
          </div>
        </div>
      )}

      {fields.perRecipient.length > 0 && (
        <div className="panel">
          <div className="panel-head"><h3>{fields.perRecipient.map(label).join(", ")} for each person</h3></div>
          {recipients.length === 0 ? <div className="empty"><p>Choose recipients in step 1 first.</p></div> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Name</th><th>Email</th>{fields.perRecipient.map((f) => <th key={f}>{label(f)}{HINTS[f]?.hint ? ` (${HINTS[f].hint.replace("Amount in ", "")})` : ""}</th>)}</tr></thead>
                <tbody>
                  {recipients.map((c) => (
                    <tr key={c.id}>
                      <td>{fullName(c) || <em className="muted">No name</em>}</td>
                      <td>{c.email}</td>
                      {fields.perRecipient.map((f) => {
                        const v = config.recipientValues[c.id]?.[f] ?? "";
                        return (
                          <td key={f} style={{ width: 200 }}>
                            <input className={`input ${v.trim() ? "" : "needs-name"}`} aria-label={`${label(f)} for ${c.email}`} placeholder={HINTS[f]?.placeholder ?? ""}
                              value={v} onChange={(e) => setFor(c.id, f, e.target.value)} />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The cross-check table shown before drafting, with the approval tick box. */
export function DetailsCheck({ fields, config, recipients, approved, onApproved }: {
  fields: DetailFields; config: PersonalizationConfig; recipients: Contact[]; approved: boolean; onApproved: (v: boolean) => void;
}) {
  const once = fields.once.filter((f) => f !== "brand");
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Check before drafting{config.fixedValues.brand ? <span className="muted small" style={{ fontWeight: 400 }}> — {config.fixedValues.brand}</span> : null}</h3>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Name</th><th>Email</th>{once.map((f) => <th key={f}>{label(f)}</th>)}{fields.perRecipient.map((f) => <th key={f}>{label(f)}</th>)}</tr></thead>
          <tbody>
            {recipients.map((c) => (
              <tr key={c.id}>
                <td>{c.firstName || <em className="muted">"there" (no name)</em>}</td>
                <td>{c.email}</td>
                {once.map((f) => <td key={f}>{config.fixedValues[f]}</td>)}
                {fields.perRecipient.map((f) => <td key={f}><b>{config.recipientValues[c.id]?.[f]}{f === "commercial" ? " INR" : ""}</b></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel-pad">
        <label className="check">
          <input type="checkbox" checked={approved} onChange={(e) => onApproved(e.target.checked)} />
          I've checked every name, deliverable, product and commercial above. Prepare the drafts.
        </label>
      </div>
    </div>
  );
}
