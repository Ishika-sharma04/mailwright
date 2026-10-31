/**
 * ImportWizard.tsx — Paste or upload contacts → map columns → review every
 * row → import. The server validates at each step and again on import; this
 * component only lets the user see and fix problems first.
 */
import { useMemo, useState } from "react";
import { Badge, Button, Callout, Dialog, SelectField, TextArea, TextField, useToast } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import type { ContactList } from "../../lib/types";

type Mapping = Record<string, string>;
interface Row {
  rowNumber: number;
  data: { email: string; first_name: string; last_name: string; company: string; job_title: string; industry: string; website: string; notes: string; custom_fields: Record<string, string> };
  status: "valid" | "invalid" | "duplicate_in_file" | "existing";
  errors: string[];
  warnings: string[];
}
interface Validation { rows: Row[]; summary: Record<string, number> }
interface CommitResult { total: number; imported: number; updated: number; skipped: number; errors: { rowNumber: number; email: string; reasons: string[] }[] }

// Contact fields a CSV column can be mapped to. Unmapped columns can become custom fields ({{column_name}}).
const FIELD_OPTIONS = [
  ["email", "Email (required)"], ["first_name", "First name"], ["last_name", "Last name"], ["company", "Company"],
  ["job_title", "Job title"], ["industry", "Industry"], ["website", "Website"], ["notes", "Notes / research"],
];
// How each row classification from the server is shown:
//  valid → "New", existing → already a contact, invalid → bad/missing email,
//  duplicate_in_file → the same address appears earlier in this file.
const STATUS_LABEL: Record<Row["status"], [string, "ok" | "err" | "warn" | "info"]> = {
  valid: ["New", "ok"], existing: ["Already a contact", "info"], invalid: ["Invalid", "err"], duplicate_in_file: ["Duplicate in file", "warn"],
};
// Same limit as the server's CSV_MAX_BYTES — checked here only to give instant feedback.
const MAX_BYTES = 2 * 1024 * 1024;

export function ImportWizard({ open, onClose, onDone, lists }: { open: boolean; onClose: () => void; onDone: () => void; lists: ContactList[] }) {
  const toast = useToast();
  // The wizard moves through four screens:
  //   source → (CSV only) map → review → done
  // Each transition calls the server; the browser never decides on its own what is valid.
  const [step, setStep] = useState<"source" | "map" | "review" | "done">("source");
  const [source, setSource] = useState<"csv" | "paste">("csv");
  const [csvText, setCsvText] = useState("");
  const [filename, setFilename] = useState("");
  const [paste, setPaste] = useState("");
  const [preview, setPreview] = useState<{ headers: string[]; sampleRows: string[][]; totalRows: number } | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [validation, setValidation] = useState<Validation | null>(null);
  const [filter, setFilter] = useState<"all" | "problems">("all");
  const [existingStrategy, setExistingStrategy] = useState<"skip" | "update">("skip");
  const [listChoice, setListChoice] = useState("");
  const [newListName, setNewListName] = useState("");
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);

  const reset = () => {
    setStep("source"); setCsvText(""); setFilename(""); setPaste(""); setPreview(null); setMapping({}); setValidation(null);
    setError(null); setResult(null); setTags(""); setListChoice(""); setNewListName("");
  };
  const close = () => { reset(); onClose(); };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  // Read the chosen file as text in the browser. Nothing is uploaded yet — the text is
  // sent to /api/imports/preview when the user clicks Continue.
  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) { setError("This file is larger than 2 MB. Split it into smaller files."); return; }
    if (!/\.(csv|txt)$/i.test(file.name)) { setError("Choose a .csv file (export your spreadsheet as CSV)."); return; }
    const reader = new FileReader();
    reader.onload = () => { setCsvText(String(reader.result ?? "")); setFilename(file.name); setError(null); };
    reader.onerror = () => setError("The file could not be read.");
    reader.readAsText(file);
  };

  // Continue from the first screen:
  //  CSV   → preview: the server parses headers + sample rows and suggests a column mapping.
  //  Paste → straight to validation (pasted addresses have no columns to map).
  const next = () => run(async () => {
    if (source === "csv") {
      const p = await api.post<{ headers: string[]; sampleRows: string[][]; totalRows: number; suggestedMapping: Mapping }>("/api/imports/preview", { csvText });
      setPreview(p); setMapping(p.suggestedMapping); setStep("map");
    } else {
      setValidation(await api.post<Validation>("/api/imports/validate", { kind: "paste", text: paste })); setStep("review");
    }
  });

  // Apply the chosen mapping on the server and classify every row.
  const validateMapping = () => run(async () => {
    setValidation(await api.post<Validation>("/api/imports/validate", { kind: "csv", csvText, mapping })); setStep("review");
  });

  // Inline fixes in the review table update local state only…
  const editRow = (rowNumber: number, field: "email" | "first_name" | "company", value: string) => {
    if (!validation) return;
    setValidation({ ...validation, rows: validation.rows.map((r) => (r.rowNumber === rowNumber ? { ...r, data: { ...r.data, [field]: value } } : r)) });
  };
  // …until "Re-check edits" sends the edited rows back to the server for re-validation.
  const recheck = () => run(async () => {
    if (!validation) return;
    const v = await api.post<Validation>("/api/imports/validate", { kind: "rows", rows: validation.rows.map((r) => r.data) });
    setValidation(v);
    toast("Rows re-checked.");
  });

  // Import. The server RE-VALIDATES every row (it does not trust this screen), inserts the
  // valid ones, optionally updates existing contacts, adds list/tags, and saves a report
  // listing every row that was not imported and why.
  const commit = () => run(async () => {
    if (!validation) return;
    const res = await api.post<CommitResult>("/api/imports/commit", {
      source, filename, rows: validation.rows.map((r) => r.data), existingStrategy,
      listId: listChoice && listChoice !== "__new" ? listChoice : undefined,
      newListName: listChoice === "__new" ? newListName.trim() || undefined : undefined,
      tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
    });
    setResult(res); setStep("done"); onDone();
  });

  // "Needs attention" filter: rows with errors or warnings.
  const shown = useMemo(() => (validation?.rows ?? []).filter((r) => filter === "all" || r.status === "invalid" || r.status === "duplicate_in_file" || r.warnings.length > 0), [validation, filter]);
  const s = validation?.summary;
  // Number shown on the Import button: new rows, plus existing ones if "Update" is chosen.
  const importable = s ? s.valid + (existingStrategy === "update" ? s.existing : 0) : 0;

  return (
    <Dialog open={open} title="Import contacts" onClose={close} wide
      footer={
        step === "source" ? <><Button onClick={close}>Cancel</Button><Button variant="primary" loading={busy} disabled={source === "csv" ? !csvText : !paste.trim()} onClick={next}>Continue</Button></>
        : step === "map" ? <><Button onClick={() => setStep("source")}>Back</Button><Button variant="primary" loading={busy} disabled={!Object.values(mapping).includes("email")} onClick={validateMapping}>Check rows</Button></>
        : step === "review" ? <><Button onClick={() => setStep(source === "csv" ? "map" : "source")}>Back</Button><Button onClick={recheck} loading={busy}>Re-check edits</Button><Button variant="primary" loading={busy} disabled={importable === 0} onClick={commit}>Import {importable} contact{importable === 1 ? "" : "s"}</Button></>
        : <Button variant="primary" onClick={close}>Done</Button>
      }>
      <div className="stack">
        {error && <Callout tone="err">{error}</Callout>}

        {step === "source" && (
          <>
            <div className="seg" role="group" aria-label="Import source">
              <button type="button" aria-pressed={source === "csv"} onClick={() => setSource("csv")}>Upload CSV</button>
              <button type="button" aria-pressed={source === "paste"} onClick={() => setSource("paste")}>Paste addresses</button>
            </div>
            {source === "csv" ? (
              <label className="field">
                <span>CSV file</span>
                <input type="file" accept=".csv,text/csv" className="input" style={{ height: "auto", padding: 8 }} onChange={(e) => onFile(e.target.files?.[0])} data-testid="csv-file" />
                <span className="hint">Up to 2 MB and 5,000 rows. The first row must contain column names. {filename && <strong>Loaded: {filename}</strong>}</span>
              </label>
            ) : (
              <TextArea label="Email addresses" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"ana@example.com, ben@example.com\nCarla Diaz <carla@example.com>"} hint="Separate with commas, semicolons or new lines. You can add names later." />
            )}
          </>
        )}

        {step === "map" && preview && (
          <>
            <p className="muted" style={{ margin: 0 }}>{preview.totalRows} rows found. Tell us what each column contains. Columns you don't recognise become custom fields you can use as {"{{merge_fields}}"}.</p>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Column in your file</th><th>Import as</th><th>Example values</th></tr></thead>
                <tbody>
                  {preview.headers.map((h, i) => (
                    <tr key={h}>
                      <td className="cell-strong">{h || <em className="muted">(no header)</em>}</td>
                      <td style={{ minWidth: 200 }}>
                        <select className="select" aria-label={`Field for column ${h}`} value={mapping[h] ?? "ignore"} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}>
                          {FIELD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          <option value={`custom:${h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "field"}`}>Custom field</option>
                          <option value="ignore">Don't import</option>
                        </select>
                      </td>
                      <td className="muted small">{preview.sampleRows.map((r) => r[i]).filter(Boolean).slice(0, 3).join(" · ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!Object.values(mapping).includes("email") && <Callout tone="warn">Choose which column contains the email address.</Callout>}
          </>
        )}

        {step === "review" && validation && s && (
          <>
            <div className="row" aria-label="Import summary">
              <Badge tone="ok">{s.valid} new</Badge>
              <Badge tone="info">{s.existing} already contacts</Badge>
              <Badge tone="err">{s.invalid} invalid</Badge>
              <Badge tone="warn">{s.duplicates} duplicates in file</Badge>
              <Badge>{s.missingName} missing first name</Badge>
              <Badge>{s.missingCompany} missing company</Badge>
            </div>
            {(s.invalid > 0 || s.duplicates > 0) && (
              <Callout tone="warn">Invalid and duplicate rows will not be imported, but they are listed in the import report so nothing is lost. Fix an address below and choose <strong>Re-check edits</strong> to include it.</Callout>
            )}
            <div className="grid-3">
              <SelectField label="Existing contacts" value={existingStrategy} onChange={(e) => setExistingStrategy(e.target.value as "skip" | "update")}>
                <option value="skip">Skip them</option>
                <option value="update">Update with new details</option>
              </SelectField>
              <SelectField label="Add to list" value={listChoice} onChange={(e) => setListChoice(e.target.value)}>
                <option value="">No list</option>
                {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                <option value="__new">New list…</option>
              </SelectField>
              {listChoice === "__new" ? <TextField label="New list name" value={newListName} onChange={(e) => setNewListName(e.target.value)} /> : <TextField label="Tags (comma-separated)" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="webinar, q4" />}
            </div>
            <div className="row">
              <div className="seg" role="group" aria-label="Rows to show">
                <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All rows ({validation.rows.length})</button>
                <button type="button" aria-pressed={filter === "problems"} onClick={() => setFilter("problems")}>Needs attention</button>
              </div>
            </div>
            <div className="table-wrap" style={{ maxHeight: 340, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 8 }}>
              <table className="data">
                <thead><tr><th>Row</th><th>Email</th><th>First name</th><th>Company</th><th>Status</th><th>Notes</th></tr></thead>
                <tbody>
                  {shown.slice(0, 500).map((r) => (
                    <tr key={r.rowNumber}>
                      <td className="muted">{r.rowNumber}</td>
                      <td><input className="input" aria-label={`Email for row ${r.rowNumber}`} value={r.data.email} onChange={(e) => editRow(r.rowNumber, "email", e.target.value)} style={{ minWidth: 190 }} /></td>
                      <td><input className="input" aria-label={`First name for row ${r.rowNumber}`} value={r.data.first_name} onChange={(e) => editRow(r.rowNumber, "first_name", e.target.value)} /></td>
                      <td><input className="input" aria-label={`Company for row ${r.rowNumber}`} value={r.data.company} onChange={(e) => editRow(r.rowNumber, "company", e.target.value)} /></td>
                      <td><Badge tone={STATUS_LABEL[r.status][1]}>{STATUS_LABEL[r.status][0]}</Badge></td>
                      <td className="small">{[...r.errors.map((x) => <div key={x} style={{ color: "var(--err)" }}>{x}</div>), ...r.warnings.map((x) => <div key={x} className="muted">{x}</div>)]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length > 500 && <p className="small muted panel-pad">Showing the first 500 rows. All rows will be processed.</p>}
            </div>
          </>
        )}

        {step === "done" && result && (
          <>
            <Callout tone="ok" title="Import finished">
              {result.imported} added, {result.updated} updated, {result.skipped} not imported, out of {result.total} rows.
            </Callout>
            {result.errors.length > 0 && (
              <div className="table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
                <table className="data">
                  <thead><tr><th>Row</th><th>Email</th><th>Why it was not imported</th></tr></thead>
                  <tbody>{result.errors.map((e) => <tr key={e.rowNumber}><td>{e.rowNumber}</td><td>{e.email || <em className="muted">(empty)</em>}</td><td>{e.reasons.join(" ")}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            <p className="small muted" style={{ margin: 0 }}>This report is saved under Contacts → Import history.</p>
          </>
        )}
      </div>
    </Dialog>
  );
}
