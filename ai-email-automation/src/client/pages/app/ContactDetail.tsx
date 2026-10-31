/** ContactDetail.tsx — One contact: details, edit, suppression state and message history. */
import { Fragment, useState } from "react";
import { LuPencil, LuTrash2, LuBan } from "react-icons/lu";
import { Badge, Button, Callout, Dialog, ErrorState, PageHead, SimulatedBadge, Skeleton, useConfirm, useToast } from "../../components/ui";
import { ContactForm } from "../../features/contacts/ContactForm";
import { api, errorMessage } from "../../lib/api";
import { fmtDate, fullName } from "../../lib/format";
import { Link, navigate, useRoute } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Contact } from "../../lib/types";

interface Detail {
  contact: Contact;
  history: { id: string; status: string; stepNumber: number; sentAt: string | null; isSimulated: number; lastError: string | null; runAt: string; campaignId: string; campaignName: string }[];
  replies: { id: string; campaignId: string; isSimulated: number; receivedAt: string }[];
}

export function ContactDetail() {
  const { params } = useRoute();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  // Contact + their message history across campaigns + any detected replies.
  const { data, error, loading, reload } = useAsync(() => api.get<Detail>(`/api/contacts/${params.id}`), [params.id]);
  if (loading && !data) return <Skeleton />;
  if (error || !data) return <ErrorState message={error ?? "Not found"} onRetry={() => reload()} />;
  const c = data.contact;

  const remove = async () => {
    if (!(await confirm({ title: "Delete this contact?", body: `${c.email} and their campaign history will be removed.`, confirmLabel: "Delete contact", danger: true }))) return;
    try { await api.del(`/api/contacts/${c.id}`); toast("Contact deleted."); navigate("/app/contacts"); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Adding to the suppression list also cancels any queued emails to this address (server side).
  const suppress = async () => {
    if (!(await confirm({ title: "Stop emailing this address?", body: "The address is added to your suppression list. Pending emails to it are cancelled.", confirmLabel: "Add to suppression list", danger: true }))) return;
    try { await api.post("/api/suppressions", { email: c.email, note: "Added from contact page" }); toast("Address suppressed."); reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };

  return (
    <>
      <PageHead
        title={fullName(c) || c.email}
        description={<>{c.email}{c.company && ` · ${c.company}`}</>}
        actions={<>
          {!c.suppressed && <Button icon={<LuBan />} onClick={suppress}>Suppress</Button>}
          <Button variant="danger" icon={<LuTrash2 />} onClick={remove}>Delete</Button>
          <Button variant="primary" icon={<LuPencil />} onClick={() => setEditing(true)}>Edit</Button>
        </>}
      />
      <div className="stack">
        {c.suppressed && <Callout tone="err">This address is on your suppression list. It will never be emailed.</Callout>}
        {c.status !== "active" && <Callout tone="warn">Status: {c.status}. This contact is excluded from campaigns.</Callout>}
        {c.isDemo && <Callout tone="sim">This is a demo contact using a reserved example.com address.</Callout>}
        <div className="grid-2">
          <div className="panel panel-pad">
            <h2 style={{ marginBottom: 12 }}>Details</h2>
            <dl className="kv">
              <dt>Email</dt><dd>{c.email}</dd>
              <dt>Name</dt><dd>{fullName(c) || <Badge tone="warn">Missing</Badge>}</dd>
              <dt>Company</dt><dd>{c.company || <Badge tone="warn">Missing</Badge>}</dd>
              <dt>Job title</dt><dd>{c.jobTitle || "—"}</dd>
              <dt>Industry</dt><dd>{c.industry || "—"}</dd>
              <dt>Website</dt><dd>{c.website || "—"}</dd>
              <dt>Tags</dt><dd>{c.tags.length ? c.tags.map((t) => <span key={t} className="tag">{t}</span>) : "—"}</dd>
              <dt>Lists</dt><dd>{c.lists.length ? c.lists.map((l) => <span key={l.id} className="tag">{l.name}</span>) : "—"}</dd>
              {Object.entries(c.customFields).map(([k, v]) => (<Fragment key={k}><dt><code>{`{{${k}}}`}</code></dt><dd>{v}</dd></Fragment>))}
              <dt>Source</dt><dd>{c.source}, added {fmtDate(c.createdAt)}</dd>
            </dl>
          </div>
          <div className="panel panel-pad">
            <h2 style={{ marginBottom: 12 }}>Notes and research</h2>
            {c.notes ? <p style={{ whiteSpace: "pre-wrap", fontFamily: "var(--serif)" }}>{c.notes}</p> : <p className="muted">No notes. Add research here to use research-assisted personalisation.</p>}
          </div>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Messages</h2></div>
          {data.history.length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>This contact has not been included in a sent campaign yet.</p> : (
            <table className="data">
              <thead><tr><th>Campaign</th><th>Email</th><th>Status</th><th>When</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td><Link className="row-link" to={`/app/campaigns/${h.campaignId}`}>{h.campaignName}</Link></td>
                    <td>{h.stepNumber === 0 ? "Initial" : `Follow-up ${h.stepNumber}`}</td>
                    <td><Badge tone={h.status === "sent" ? "ok" : h.status === "failed" ? "err" : undefined}>{h.status}</Badge> {h.isSimulated ? <SimulatedBadge /> : null}{h.lastError && <div className="small muted">{h.lastError}</div>}</td>
                    <td>{fmtDate(h.sentAt ?? h.runAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.replies.length > 0 && <div className="panel-pad"><Callout tone="ok">Replied {data.replies.length} time(s){data.replies.some((r) => r.isSimulated) ? " (simulated)" : ""}. Follow-ups to this contact were stopped.</Callout></div>}
        </div>
      </div>
      <Dialog open={editing} title="Edit contact" onClose={() => setEditing(false)}>
        <ContactForm contact={c} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); toast("Contact saved."); reload(true); }} />
      </Dialog>
    </>
  );
}
