/**
 * CampaignDetail.tsx — Status, metrics, per-message queue, outbox (simulated
 * sends), activity log and the lifecycle actions the server says are allowed.
 */
import { useCallback, useMemo, useState } from "react";
import { LuBan, LuCopy, LuPause, LuPencil, LuPlay, LuReply, LuRotateCcw, LuSave, LuTrash2 } from "react-icons/lu";
import { Letter } from "../../components/Letter";
import { Badge, Button, Callout, Dialog, ErrorState, PageHead, SelectField, SimulatedBadge, Skeleton, StatusBadge, TextField, useConfirm, useToast } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { fmtDate, fullName } from "../../lib/format";
import { Link, navigate, useRoute } from "../../lib/router";
import { useAsync, usePoll } from "../../lib/useAsync";
import type { Campaign, Job } from "../../lib/types";
import { TEMPLATE_CATEGORIES, DAY_NAMES } from "../../../shared/constants";

// Badge colour for each email_jobs status. "unknown" = the provider may or may not have
// received the email (we never auto-retry those, to avoid duplicates).
const JOB_TONE: Record<string, "ok" | "err" | "warn" | "info" | "accent" | undefined> = { sent: "ok", failed: "err", unknown: "warn", blocked: "warn", queued: "accent", processing: "info", cancelled: undefined };
interface OutboxItem { id: string; toEmail: string; fromEmail: string; subject: string; textBody: string; createdAt: string }

export function CampaignDetail() {
  const { params } = useRoute();
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState<"messages" | "outbox" | "activity">("messages");
  const [jobFilter, setJobFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saveTpl, setSaveTpl] = useState<{ name: string; category: string } | null>(null);
  const [viewing, setViewing] = useState<OutboxItem | null>(null);

  // Data for this page. The outbox and activity tabs only load when opened
  // (they return an empty list otherwise) to keep the first load fast.
  const campaign = useAsync(() => api.get<Campaign>(`/api/campaigns/${params.id}`), [params.id]);
  const jobs = useAsync(() => api.get<Job[]>(`/api/campaigns/${params.id}/jobs`), [params.id]);
  const recipients = useAsync(() => api.get<{ contactId: string; email: string; status: string; stopReason: string | null }[]>(`/api/campaigns/${params.id}/recipients`), [params.id]);
  const outbox = useAsync(() => (tab === "outbox" ? api.get<OutboxItem[]>(`/api/campaigns/${params.id}/outbox`) : Promise.resolve([] as OutboxItem[])), [params.id, tab]);
  const activity = useAsync(() => (tab === "activity" ? api.get<{ action: string; metadata: Record<string, unknown>; createdAt: string }[]>(`/api/campaigns/${params.id}/activity`) : Promise.resolve([])), [params.id, tab]);

  // Reload the parts that change while sending: campaign counts, the message list, recipient stop reasons.
  const refresh = useCallback(() => { campaign.reload(true); jobs.reload(true); recipients.reload(true); }, [campaign, jobs, recipients]);
  // While the campaign is actively scheduled/queued/sending, poll every 2 seconds so the
  // status and progress update without a manual refresh. The worker does the sending on the server.
  const live = ["scheduled", "queued", "sending", "generating"].includes(campaign.data?.status ?? "");
  usePoll(refresh, 2000, live);

  const filtered = useMemo(() => (jobs.data ?? []).filter((j) => !jobFilter || j.status === jobFilter), [jobs.data, jobFilter]);

  if (campaign.loading && !campaign.data) return <Skeleton lines={8} />;
  if (campaign.error || !campaign.data) return <ErrorState message={campaign.error ?? "Not found"} onRetry={() => campaign.reload()} />;
  const c = campaign.data;
  // The SERVER tells us which actions are allowed in the current status (allowedActions),
  // so buttons can never offer something the state machine would reject.
  const can = (a: string) => c.allowedActions.includes(a);
  const j = c.counts.jobs;
  const totalJobs = Object.values(j).reduce((a, b) => a + b, 0);
  // "Finished" = any final state. Used for the progress bar.
  const done = j.sent + j.failed + j.cancelled + j.unknown + j.blocked;
  const anySimulated = (jobs.data ?? []).some((x) => x.provider === "mock");

  // Shared helper for the header buttons (pause, resume, cancel, duplicate): optionally ask
  // for confirmation, POST to the endpoint, show a toast, then refresh.
  const action = async (path: string, ok: string, opts?: { confirm?: { title: string; body: string; label: string; danger?: boolean }; after?: (r: unknown) => void }) => {
    if (opts?.confirm && !(await confirm({ title: opts.confirm.title, body: opts.confirm.body, confirmLabel: opts.confirm.label, danger: opts.confirm.danger }))) return;
    try { const r = await api.post(path); toast(ok); opts?.after?.(r); refresh(); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Cancel only the ticked messages. The server cancels only jobs that have not started
  // sending yet ("queued"/"blocked"); anything already sent cannot be recalled.
  const cancelSelected = async () => {
    if (!(await confirm({ title: `Cancel ${selected.size} queued message(s)?`, body: "They will not be sent. Messages already sent cannot be recalled.", confirmLabel: "Cancel messages", danger: true }))) return;
    try { const r = await api.post<{ cancelled: number }>(`/api/campaigns/${c.id}/jobs/cancel`, { ids: [...selected] }); toast(`Cancelled ${r.cancelled}.`); setSelected(new Set()); refresh(); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Re-queue failed/held messages — only when the user explicitly asks. The worker never
  // retries "unknown" outcomes automatically.
  const retrySelected = async () => {
    try { const r = await api.post<{ retried: number }>(`/api/campaigns/${c.id}/jobs/retry`, { ids: [...selected] }); toast(`Re-queued ${r.retried}.`); setSelected(new Set()); refresh(); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Development helper for the simulated sender: drops a fake reply into the mock mailbox
  // so you can watch follow-ups stop. Not available for real mailboxes.
  const simulateReply = async (email: string) => {
    const r = (recipients.data ?? []).find((x) => x.email === email);
    if (!r) return;
    try { await api.post(`/api/campaigns/${c.id}/simulate-reply`, { contactId: r.contactId }); toast("Simulated reply stored. It will be detected within about 15 seconds.", "info"); } catch (e) { toast(errorMessage(e), "err"); }
  };
  const del = async () => {
    if (!(await confirm({ title: "Delete this campaign?", body: "Its drafts and history are removed permanently.", confirmLabel: "Delete campaign", danger: true }))) return;
    try { await api.del(`/api/campaigns/${c.id}`); toast("Campaign deleted."); navigate("/app/campaigns"); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Recipients whose follow-ups were stopped (replied, unsubscribed…) and why — shown next to their messages.
  const stoppedByEmail = new Map((recipients.data ?? []).filter((r) => r.status === "stopped").map((r) => [r.email, r.stopReason]));

  return (
    <>
      <PageHead
        title={c.name}
        description={<>Created {fmtDate(c.createdAt)} · Updated {fmtDate(c.updatedAt)}{c.completedAt && ` · Completed ${fmtDate(c.completedAt)}`}</>}
        actions={<>
          <StatusBadge status={c.status} />
          {can("edit") && <Link className="btn" to={`/app/campaigns/new?id=${c.id}`}><LuPencil /> {c.status === "failed" ? "Fix and retry" : "Continue editing"}</Link>}
          {can("review") && <Link className="btn btn-primary" to={`/app/campaigns/${c.id}/review`}>{c.status === "approved" ? "Send or schedule" : "Review drafts"}</Link>}
          {can("pause") && <Button icon={<LuPause />} onClick={() => action(`/api/campaigns/${c.id}/pause`, "Campaign paused.")}>Pause</Button>}
          {can("resume") && <Button variant="primary" icon={<LuPlay />} onClick={() => action(`/api/campaigns/${c.id}/resume`, "Campaign resumed.")}>Resume</Button>}
          {can("duplicate") && <Button icon={<LuCopy />} onClick={() => action(`/api/campaigns/${c.id}/duplicate`, "Copy created.", { after: (r) => navigate(`/app/campaigns/new?id=${(r as Campaign).id}`) })}>Duplicate</Button>}
          {can("save_as_template") && <Button icon={<LuSave />} onClick={() => setSaveTpl({ name: c.name, category: "General" })}>Save as template</Button>}
          {can("cancel") && <Button variant="danger" icon={<LuBan />} onClick={() => action(`/api/campaigns/${c.id}/cancel`, "Campaign cancelled.", { confirm: { title: "Cancel this campaign?", body: "All messages that have not started sending will be cancelled. This cannot be undone.", label: "Cancel campaign", danger: true } })}>Cancel campaign</Button>}
          {can("delete") && <Button variant="danger" icon={<LuTrash2 />} onClick={del}>Delete</Button>}
        </>}
      />
      <div className="stack">
        {c.lastError && <Callout tone={c.status === "failed" ? "err" : "warn"}>{c.lastError}</Callout>}
        {c.status === "draft" && <Callout tone="info">This campaign is a draft. <Link to={`/app/campaigns/new?id=${c.id}`}>Continue the setup</Link> to generate drafts for review.</Callout>}
        {anySimulated && <Callout tone="sim">Sent through the simulated sender: messages were stored in the local outbox and not delivered to anyone.</Callout>}

        <div className="ledger">
          <div><div className="num">{c.counts.recipients}</div><div className="lbl">Recipients</div></div>
          <div><div className="num">{c.counts.drafts.approved}</div><div className="lbl">Approved emails</div></div>
          <div><div className="num">{j.queued + j.processing}</div><div className="lbl">Queued</div></div>
          <div><div className="num">{c.counts.realSent}</div><div className="lbl">Sent (real)</div>{c.counts.simulatedSent > 0 && <div className="note">{c.counts.simulatedSent} simulated</div>}</div>
          <div><div className="num">{j.failed + j.unknown}</div><div className="lbl">Failed / unknown</div></div>
          <div><div className="num">{j.cancelled}</div><div className="lbl">Cancelled</div></div>
          <div><div className="num">{c.counts.replies}</div><div className="lbl">Replies detected</div></div>
        </div>
        {totalJobs > 0 && (
          <div className="panel panel-pad">
            <div className="row small" style={{ marginBottom: 6 }}><strong>Progress</strong><span className="muted">{done} of {totalJobs} messages finished</span></div>
            <div className="progress"><div style={{ width: `${Math.round((done / totalJobs) * 100)}%` }} /></div>
            {c.schedule.scheduledAt && <p className="small muted" style={{ margin: "8px 0 0" }}>Sending window: {c.schedule.sendDays.map((d) => DAY_NAMES[d]).join(", ")} {c.schedule.windowStart}–{c.schedule.windowEnd} ({c.schedule.timezone}), {c.schedule.delaySeconds}s between emails, max {c.schedule.maxPerDay}/day. First send {fmtDate(c.schedule.scheduledAt)}.</p>}
          </div>
        )}
        {c.workflow?.enabled && c.workflow.steps.length > 0 && (
          <div className="panel panel-pad small">
            <strong>Follow-ups:</strong> {c.workflow.steps.map((s) => `+${s.delayDays} days`).join(", then ")} {c.workflow.stopOnReply ? "— stop when a reply is detected." : "— replies are NOT checked."} <Link to="/app/automations">Manage follow-ups</Link>
          </div>
        )}

        <div className="panel">
          <div className="panel-head">
            <div className="seg" role="tablist" aria-label="Campaign sections">
              <button type="button" role="tab" aria-pressed={tab === "messages"} onClick={() => setTab("messages")}>Messages</button>
              <button type="button" role="tab" aria-pressed={tab === "outbox"} onClick={() => setTab("outbox")}>Simulated outbox</button>
              <button type="button" role="tab" aria-pressed={tab === "activity"} onClick={() => setTab("activity")}>Activity</button>
            </div>
            <span style={{ flex: 1 }} />
            {tab === "messages" && (
              <>
                <select className="select" style={{ width: "auto" }} aria-label="Filter messages" value={jobFilter} onChange={(e) => setJobFilter(e.target.value)}>
                  <option value="">All statuses</option>{["queued", "processing", "sent", "failed", "unknown", "blocked", "cancelled"].map((s) => <option key={s}>{s}</option>)}
                </select>
                {selected.size > 0 && <><Button size="sm" variant="danger" onClick={cancelSelected}>Cancel selected</Button><Button size="sm" icon={<LuRotateCcw />} onClick={retrySelected}>Retry selected</Button></>}
              </>
            )}
          </div>
          {tab === "messages" && (
            (jobs.data ?? []).length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>No messages have been queued yet. Approved emails appear here after you send or schedule the campaign.</p> : (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th style={{ width: 36 }}></th><th>Recipient</th><th>Email</th><th>Status</th><th>When</th><th>Attempts</th><th></th></tr></thead>
                  <tbody>
                    {filtered.map((m) => (
                      <tr key={m.id}>
                        <td>{["queued", "blocked", "failed"].includes(m.status) && <input type="checkbox" aria-label={`Select message to ${m.email}`} checked={selected.has(m.id)} onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(m.id); else n.delete(m.id); setSelected(n); }} />}</td>
                        <td><div className="cell-strong">{fullName(m) || m.email}</div><div className="small muted">{m.email}</div></td>
                        <td>{m.stepNumber === 0 ? "Initial" : `Follow-up ${m.stepNumber}`}<div className="small muted">{m.subject}</div></td>
                        <td>
                          <Badge tone={JOB_TONE[m.status]}>{m.status}</Badge> {m.isSimulated && <SimulatedBadge />}
                          {m.lastError && <div className="small muted" style={{ maxWidth: 320 }}>{m.lastError}</div>}
                          {stoppedByEmail.get(m.email) && <div className="small" style={{ color: "var(--ok)" }}>Follow-ups stopped: {stoppedByEmail.get(m.email)}</div>}
                        </td>
                        <td className="small">{m.sentAt ? `Sent ${fmtDate(m.sentAt)}` : `Due ${fmtDate(m.runAt)}`}</td>
                        <td className="num">{m.attempts}/{m.maxAttempts}</td>
                        <td>{m.status === "sent" && m.provider === "mock" && m.stepNumber === 0 && !stoppedByEmail.get(m.email) && <Button size="sm" variant="ghost" icon={<LuReply />} title="Development helper: pretend this recipient replied" onClick={() => simulateReply(m.email)}>Simulate reply</Button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
          {tab === "outbox" && (
            (outbox.data ?? []).length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>The simulated outbox is empty. Messages sent through the simulated sender appear here exactly as they would be delivered.</p> : (
              <table className="data"><tbody>{(outbox.data ?? []).map((o) => (
                <tr key={o.id}><td>{o.toEmail}</td><td>{o.subject}</td><td className="small muted">{fmtDate(o.createdAt)}</td><td><Button size="sm" onClick={() => setViewing(o)}>View</Button></td></tr>
              ))}</tbody></table>
            )
          )}
          {tab === "activity" && (
            <table className="data"><tbody>{(activity.data ?? []).map((a, i) => (
              <tr key={i}><td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(a.createdAt)}</td><td>{a.action.replace(/[._]/g, " ")}</td><td className="small muted">{Object.entries(a.metadata).map(([k, v]) => `${k}: ${String(v)}`).join(", ")}</td></tr>
            ))}</tbody></table>
          )}
        </div>
      </div>

      <Dialog open={Boolean(viewing)} title="Simulated message" onClose={() => setViewing(null)} wide>
        {viewing && <><Callout tone="sim">Stored locally by the simulated sender. This message was not delivered.</Callout><div style={{ marginTop: 12 }}><Letter from={viewing.fromEmail} to={viewing.toEmail} subject={viewing.subject} body={viewing.textBody} /></div></>}
      </Dialog>
      <Dialog open={Boolean(saveTpl)} title="Save message as a template" onClose={() => setSaveTpl(null)}
        footer={<><Button onClick={() => setSaveTpl(null)}>Cancel</Button><Button variant="primary" onClick={async () => { try { await api.post(`/api/campaigns/${c.id}/save-as-template`, saveTpl); toast("Template saved."); setSaveTpl(null); } catch (e) { toast(errorMessage(e), "err"); } }}>Save template</Button></>}>
        {saveTpl && <div className="stack"><TextField label="Template name" value={saveTpl.name} onChange={(e) => setSaveTpl({ ...saveTpl, name: e.target.value })} /><SelectField label="Category" value={saveTpl.category} onChange={(e) => setSaveTpl({ ...saveTpl, category: e.target.value })}>{TEMPLATE_CATEGORIES.map((x) => <option key={x}>{x}</option>)}</SelectField></div>}
      </Dialog>
    </>
  );
}
