/** Templates.tsx — Browse, search, preview, create, edit, duplicate, delete and AI-generate templates. */
import { useState } from "react";
import { LuCopy, LuPencil, LuPlus, LuSearch, LuSend, LuSparkles, LuTrash2 } from "react-icons/lu";
import { Badge, Button, Callout, Dialog, EmptyState, ErrorState, PageHead, SelectField, SimulatedBadge, Skeleton, TextArea, TextField, useConfirm, useToast } from "../../components/ui";
import { Letter } from "../../components/Letter";
import { Friendly, friendlyPlain } from "../../components/Friendly";
import { Composer } from "../../features/campaigns/Composer";
import { api, errorMessage, qs } from "../../lib/api";
import { navigate } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Campaign, Template } from "../../lib/types";
import { TEMPLATE_CATEGORIES } from "../../../shared/constants";
import { TONES } from "../../../shared/personalization";

interface Draft { id?: string; name: string; category: string; description: string; subject: string; body: string }
// A brand-new template starts empty: the boxes show grey hints instead of pre-filled {{codes}},
// and the user decides what to write and where to personalise.
const EMPTY: Draft = { name: "", category: "General", description: "", subject: "", body: "" };

export function Templates() {
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [previewing, setPreviewing] = useState<Template | null>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [genOpen, setGenOpen] = useState(false);
  const [gen, setGen] = useState({ description: "", category: "Sales outreach", tone: "professional" });
  const [genBusy, setGenBusy] = useState(false);
  const [genSimulated, setGenSimulated] = useState(false);
  // Search and category filtering happen on the server; built-in templates are included in the results.
  const list = useAsync(() => api.get<Template[]>(`/api/templates${qs({ search, category })}`), [search, category]);
  // Custom field names from your contacts, offered as merge-field chips in the composer.
  const customFields = useAsync(() => api.get<string[]>("/api/contacts/custom-fields"));

  // Create (POST) or update (PUT). The server rejects broken placeholder syntax and returns
  // warnings for unknown field names; if there are warnings we keep the dialog open so you see them.
  const save = async () => {
    if (!editing) return;
    setSaving(true); setEditorError(null);
    try {
      const body = { name: editing.name, category: editing.category, description: editing.description, subject: editing.subject, body: editing.body };
      const r = editing.id ? await api.put<{ warnings: string[] }>(`/api/templates/${editing.id}`, body) : await api.post<{ warnings: string[] }>("/api/templates", body);
      setWarnings(r.warnings);
      toast("Template saved.");
      if (!r.warnings.length) setEditing(null);
      list.reload(true);
    } catch (e) { setEditorError(errorMessage(e)); } finally { setSaving(false); }
  };
  // Built-in templates are read-only; duplicating creates your own editable copy.
  const duplicate = async (t: Template) => {
    try { await api.post(`/api/templates/${t.id}/duplicate`); toast(`Copied “${t.name}”.`); list.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };
  const remove = async (t: Template) => {
    if (!(await confirm({ title: `Delete “${t.name}”?`, body: "Campaigns that already used it keep their own copy of the message.", confirmLabel: "Delete template", danger: true }))) return;
    try { await api.del(`/api/templates/${t.id}`); toast("Template deleted."); list.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // "Use": create a draft campaign pre-filled with this template and open the wizard.
  const startCampaignFrom = async (t: Template) => {
    try { const c = await api.post<Campaign>("/api/campaigns", { name: t.name, templateId: t.id }); navigate(`/app/campaigns/new?id=${c.id}`); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Ask the AI for a new template. The result is NOT saved automatically — it opens in the
  // editor so you can review and edit it first.
  const generate = async () => {
    setGenBusy(true);
    try {
      const r = await api.post<{ name: string; subject: string; body: string; category: string; simulated: boolean }>("/api/templates/generate", gen);
      setGenSimulated(r.simulated);
      setGenOpen(false);
      setWarnings([]);
      setEditing({ name: r.name, category: r.category, description: gen.description.slice(0, 280), subject: r.subject, body: r.body });
    } catch (e) { toast(errorMessage(e), "err"); } finally { setGenBusy(false); }
  };

  return (
    <>
      <PageHead title="Templates" description="Reusable messages with merge fields. Built-in templates are read-only — duplicate one to make it yours."
        actions={<><Button icon={<LuSparkles />} onClick={() => setGenOpen(true)}>Generate with AI</Button><Button variant="primary" icon={<LuPlus />} onClick={() => { setWarnings([]); setGenSimulated(false); setEditing({ ...EMPTY }); }}>New template</Button></>} />
      <div className="row" style={{ marginBottom: 16 }}>
        <div className="row" style={{ flex: 1, minWidth: 220 }}>
          <LuSearch className="muted" aria-hidden />
          <input className="input" style={{ flex: 1 }} placeholder="Search templates…" aria-label="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="select" style={{ width: "auto" }} aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {TEMPLATE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>
      {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState message={list.error} onRetry={() => list.reload()} /> : (list.data ?? []).length === 0 ? (
        <div className="panel"><EmptyState title="No templates match" actions={<Button onClick={() => { setSearch(""); setCategory(""); }}>Clear search</Button>} /></div>
      ) : (
        <div className="grid-3">
          {(list.data ?? []).map((t) => (
            <div key={t.id} className="panel template-card">
              <div className="row" style={{ gap: 6 }}><Badge tone="accent">{t.category}</Badge>{t.isSystem ? <Badge>Built-in</Badge> : <Badge tone="ok">Yours</Badge>}</div>
              <h3>{t.name}</h3>
              <div className="small" style={{ fontWeight: 600 }}><Friendly text={t.subject} /></div>
              <div className="excerpt"><Friendly text={t.body} /></div>
              <div className="row" style={{ marginTop: "auto", gap: 6 }}>
                <Button size="sm" onClick={() => setPreviewing(t)}>Preview</Button>
                <Button size="sm" icon={<LuSend />} onClick={() => startCampaignFrom(t)}>Use</Button>
                <span style={{ flex: 1 }} />
                <Button size="sm" variant="ghost" aria-label={`Duplicate ${t.name}`} onClick={() => duplicate(t)}><LuCopy /></Button>
                {!t.isSystem && <Button size="sm" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => { setWarnings([]); setGenSimulated(false); setEditing({ id: t.id, name: t.name, category: t.category, description: t.description, subject: t.subject, body: t.body }); }}><LuPencil /></Button>}
                {!t.isSystem && <Button size="sm" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => remove(t)}><LuTrash2 /></Button>}
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={Boolean(previewing)} title={previewing?.name ?? ""} onClose={() => setPreviewing(null)} wide
        footer={<><Button onClick={() => previewing && duplicate(previewing)} icon={<LuCopy />}>Duplicate</Button><Button variant="primary" icon={<LuSend />} onClick={() => previewing && startCampaignFrom(previewing)}>Use in a campaign</Button></>}>
        {previewing && <><p className="muted">{previewing.description}</p><Letter to="[First name] [Last name]" subject={friendlyPlain(previewing.subject)} body={friendlyPlain(previewing.body)} /></>}
      </Dialog>

      <Dialog open={Boolean(editing)} title={editing?.id ? "Edit template" : "New template"} onClose={() => setEditing(null)} wide
        footer={<><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" loading={saving} disabled={!editing?.name.trim() || !editing?.subject.trim() || !editing?.body.trim()} onClick={save}>Save template</Button></>}>
        {editing && (
          <div className="stack">
            {genSimulated && <Callout tone="sim">Generated by simulated AI (no API key configured). Edit it freely before saving.</Callout>}
            {editorError && <Callout tone="err">{editorError}</Callout>}
            {warnings.length > 0 && <Callout tone="warn" title="Saved, with warnings">{warnings.map((w) => <p key={w}>{w}</p>)}</Callout>}
            <div className="grid-2">
              <TextField label="Name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              <SelectField label="Category" value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })}>
                {TEMPLATE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </SelectField>
            </div>
            <TextField label="Description (optional)" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            <Composer value={{ subject: editing.subject, body: editing.body }} onChange={(v) => setEditing((cur) => (cur ? { ...cur, ...v } : cur))} customFields={customFields.data ?? []} />
          </div>
        )}
      </Dialog>

      <Dialog open={genOpen} title="Generate a template with AI" onClose={() => setGenOpen(false)}
        footer={<><Button onClick={() => setGenOpen(false)}>Cancel</Button><Button variant="primary" loading={genBusy} disabled={gen.description.trim().length < 5} onClick={generate}>Generate draft</Button></>}>
        <div className="stack">
          <TextArea label="What should the email do?" value={gen.description} onChange={(e) => setGen({ ...gen, description: e.target.value })} placeholder="Invite local café owners to try our wholesale coffee subscription" style={{ minHeight: 90 }} />
          <div className="grid-2">
            <SelectField label="Category" value={gen.category} onChange={(e) => setGen({ ...gen, category: e.target.value })}>{TEMPLATE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</SelectField>
            <SelectField label="Tone" value={gen.tone} onChange={(e) => setGen({ ...gen, tone: e.target.value })}>{TONES.map((t) => <option key={t}>{t}</option>)}</SelectField>
          </div>
          <p className="small muted" style={{ margin: 0 }}>You'll review and edit the result before saving. {genSimulated && <SimulatedBadge />}</p>
        </div>
      </Dialog>
    </>
  );
}
