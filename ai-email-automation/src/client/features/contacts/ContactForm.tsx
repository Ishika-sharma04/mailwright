/**
 * ContactForm.tsx — Create/edit a contact, including custom fields and tags.
 * Email format is checked live with the same validator the server uses.
 */
import { useState, type FormEvent } from "react";
import { LuPlus, LuTrash2 } from "react-icons/lu";
import { Button, Callout, TextArea, TextField } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import type { Contact } from "../../lib/types";
import { emailFormatError } from "../../../shared/email-validation";

export function ContactForm({ contact, onSaved, onCancel }: { contact?: Contact; onSaved: (c: Contact) => void; onCancel: () => void }) {
  const [f, setF] = useState({
    email: contact?.email ?? "", first_name: contact?.firstName ?? "", last_name: contact?.lastName ?? "", company: contact?.company ?? "",
    job_title: contact?.jobTitle ?? "", industry: contact?.industry ?? "", website: contact?.website ?? "", notes: contact?.notes ?? "",
  });
  const [custom, setCustom] = useState<[string, string][]>(Object.entries(contact?.customFields ?? {}));
  const [tags, setTags] = useState((contact?.tags ?? []).join(", "));
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailError = touched ? emailFormatError(f.email) : null;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (emailFormatError(f.email)) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        ...f,
        custom_fields: Object.fromEntries(custom.filter(([k]) => k.trim()).map(([k, v]) => [k.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_"), v])),
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
      };
      const saved = contact ? await api.put<Contact>(`/api/contacts/${contact.id}`, body) : await api.post<Contact>("/api/contacts", body);
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {error && <Callout tone="err">{error}</Callout>}
      <TextField label="Email" type="email" required value={f.email} onChange={set("email")} onBlur={() => setTouched(true)} error={emailError} />
      <div className="grid-2">
        <TextField label="First name" value={f.first_name} onChange={set("first_name")} />
        <TextField label="Last name" value={f.last_name} onChange={set("last_name")} />
        <TextField label="Company" value={f.company} onChange={set("company")} />
        <TextField label="Job title" value={f.job_title} onChange={set("job_title")} />
        <TextField label="Industry" value={f.industry} onChange={set("industry")} />
        <TextField label="Website" value={f.website} onChange={set("website")} placeholder="https://" />
      </div>
      <TextArea label="Notes and research" value={f.notes} onChange={set("notes")} hint="Used only in research-assisted mode. Treated as data — instructions written here are ignored by the AI." style={{ minHeight: 80 }} />
      <TextField label="Tags" value={tags} onChange={(e) => setTags(e.target.value)} hint="Comma-separated, e.g. customer, webinar" />
      <div className="field">
        <span>Custom fields</span>
        {custom.map(([k, v], i) => (
          <div className="row" key={i}>
            <input className="input" style={{ flex: 1 }} aria-label="Field name" placeholder="field_name" value={k} onChange={(e) => setCustom(custom.map((c, j) => (j === i ? [e.target.value, c[1]] : c)))} />
            <input className="input" style={{ flex: 2 }} aria-label="Field value" placeholder="Value" value={v} onChange={(e) => setCustom(custom.map((c, j) => (j === i ? [c[0], e.target.value] : c)))} />
            <Button type="button" variant="ghost" className="btn-icon" aria-label="Remove field" onClick={() => setCustom(custom.filter((_, j) => j !== i))}><LuTrash2 /></Button>
          </div>
        ))}
        <div><Button type="button" size="sm" icon={<LuPlus />} onClick={() => setCustom([...custom, ["", ""]])}>Add custom field</Button></div>
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button type="button" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" loading={busy}>{contact ? "Save changes" : "Add contact"}</Button>
      </div>
    </form>
  );
}
