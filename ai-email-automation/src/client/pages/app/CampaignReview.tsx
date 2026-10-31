/**
 * CampaignReview.tsx — Recipient-by-recipient review (mandatory before sending).
 *
 * Left: every recipient with a status dot. Right: "Recipient i of N" with the
 * exact email as it will be sent, what was personalised, quality warnings, and
 * actions: approve, edit, regenerate, skip, return to previous version, compare
 * with the original. Bulk approval only approves drafts that pass the checks.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { LuCheck, LuChevronLeft, LuChevronRight, LuGitCompare, LuPencil, LuRefreshCw, LuRotateCcw, LuSkipForward, LuX } from "react-icons/lu";
import { Letter } from "../../components/Letter";
import { Badge, Button, Callout, ErrorState, PageHead, SimulatedBadge, Skeleton, StatusBadge, TextArea, TextField, useConfirm, useToast } from "../../components/ui";
import { SendPanel } from "../../features/campaigns/SendPanel";
import { api, errorMessage } from "../../lib/api";
import { fullName } from "../../lib/format";
import { Link, navigate, useRoute } from "../../lib/router";
import { usePoll } from "../../lib/useAsync";
import type { Campaign, Draft } from "../../lib/types";
import { FIELD_LABELS } from "../../../shared/merge-fields";

// Which recipients the left-hand list shows. "blocked" = drafts with quality
// errors that must be fixed before they can be approved.
type Filter = "all" | "pending" | "approved" | "blocked" | "skipped";
interface StepSummary { step: number; total: number; approved: number; pending: number; skipped: number; invalid: number }

export function CampaignReview() {
  const { params } = useRoute();
  const toast = useToast();
  const confirm = useConfirm();
  // --- Page state ---------------------------------------------------------------
  // drafts:  the CURRENT version of each recipient's draft for the selected step
  // summary: approved/pending/skipped/invalid counts per step (initial + follow-ups)
  // step:    0 = initial email, 1+ = follow-up number
  // index:   position of the selected recipient within the filtered list
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [summary, setSummary] = useState<StepSummary[]>([]);
  const [step, setStep] = useState(0);
  const [index, setIndex] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ subject: string; body: string } | null>(null);
  const [compare, setCompare] = useState(false);
  const [regenNote, setRegenNote] = useState("");
  const [showRegen, setShowRegen] = useState(false);

  // Fetch the campaign, and (unless it is still generating) its drafts and counts.
  // While status is "generating" the drafts do not exist yet, so we only poll the
  // campaign to update the progress bar.
  const load = useCallback(async () => {
    try {
      const c = await api.get<Campaign>(`/api/campaigns/${params.id}`);
      setCampaign(c);
      if (c.status !== "generating") {
        const [d, s] = await Promise.all([api.get<Draft[]>(`/api/campaigns/${params.id}/drafts?step=${step}`), api.get<StepSummary[]>(`/api/campaigns/${params.id}/review-summary`)]);
        setDrafts(d);
        setSummary(s);
      }
      setError(null);
    } catch (e) { setError(errorMessage(e)); }
  }, [params.id, step]);
  useEffect(() => { void load(); }, [load]);
  // Poll once per second while the server is generating drafts; stops automatically afterwards.
  usePoll(load, 1000, campaign?.status === "generating");

  // Collapse a draft's approval status + quality result into one of the list filters.
  const status = (d: Draft): Filter => (d.approvalStatus === "skipped" ? "skipped" : d.approvalStatus === "approved" ? "approved" : d.hasBlockingIssues ? "blocked" : "pending");
  const shown = useMemo(() => drafts.filter((d) => filter === "all" || status(d) === filter), [drafts, filter]);
  // The draft shown on the right. The index is clamped so filtering never points past the end.
  const current = shown[Math.min(index, Math.max(0, shown.length - 1))];
  // Switching recipient closes the editor / compare / regenerate panels.
  useEffect(() => { setEditing(null); setCompare(false); setShowRegen(false); }, [current?.id]);

  // Edit, regenerate and revert return a NEW version of the draft. Swap it into the
  // list in place (matched by recipient + step) so the user stays on the same person.
  const replace = (d: Draft) => setDrafts((all) => all.map((x) => (x.recipientId === d.recipientId && x.stepNumber === d.stepNumber ? d : x)));
  // Run one draft action (approve, edit, skip…), update the draft in place, then refresh
  // the campaign and the counts — an action can change the campaign's status too
  // (e.g. editing an approved campaign sends it back to "awaiting review").
  const act = async (name: string, fn: () => Promise<Draft | void>, success?: string) => {
    setBusy(name);
    try {
      const d = await fn();
      if (d) replace(d);
      if (success) toast(success);
      const [c, s] = await Promise.all([api.get<Campaign>(`/api/campaigns/${params.id}`), api.get<StepSummary[]>(`/api/campaigns/${params.id}/review-summary`)]);
      setCampaign(c); setSummary(s);
    } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(null); }
  };

  // Approve the shown draft and jump to the next one, so reviewing 50 emails is a
  // quick read → approve → read → approve loop. The server refuses if the draft has errors.
  const approveAndNext = () => current && act("approve", async () => {
    const d = await api.post<Draft>(`/api/drafts/${current.id}/approve`);
    if (filter === "all" && index < shown.length - 1) setIndex(index + 1);
    return d;
  }, "Approved.");

  // Approve every pending draft that passes the quality check. Drafts with errors
  // are left pending and reported back, so nothing broken is approved in bulk.
  const bulkApprove = async () => {
    if (!(await confirm({ title: "Approve all drafts that pass the checks?", body: "Drafts with errors stay unapproved so you can fix them. You can still edit or unapprove any draft before sending.", confirmLabel: "Approve passing drafts" }))) return;
    setBusy("bulk");
    try {
      const r = await api.post<{ approved: number; blocked: { email: string }[] }>(`/api/campaigns/${params.id}/drafts/bulk-approve`, { step });
      toast(`Approved ${r.approved}. ${r.blocked.length ? `${r.blocked.length} need fixes first.` : ""}`);
      await load();
    } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(null); }
  };

  // Approve the campaign as a whole. The server re-checks every approved draft; if a
  // contact unsubscribed in the meantime, that draft goes back to pending.
  const approveCampaign = async () => {
    setBusy("campaign");
    try { setCampaign(await api.post<Campaign>(`/api/campaigns/${params.id}/approve`)); toast("Campaign approved. Choose when to send."); }
    catch (e) { toast(errorMessage(e), "err"); await load(); } finally { setBusy(null); }
  };

  // Return to the wizard. Drafts are discarded because they were generated from the old
  // message and would no longer match it.
  const backToEdit = async () => {
    if (!(await confirm({ title: "Go back to editing?", body: "The generated drafts will be discarded and created again from your updated message.", confirmLabel: "Discard drafts and edit", danger: true }))) return;
    try { await api.post(`/api/campaigns/${params.id}/back-to-edit`); navigate(`/app/campaigns/new?id=${params.id}`); } catch (e) { toast(errorMessage(e), "err"); }
  };

  if (error && !campaign) return <ErrorState message={error} onRetry={load} />;
  if (!campaign) return <Skeleton lines={8} />;

  // While generating: show a progress bar instead of the review screen.
  if (campaign.status === "generating") {
    const pct = campaign.generation.total ? Math.round((campaign.generation.progress / campaign.generation.total) * 100) : 0;
    return (
      <>
        <PageHead title={campaign.name} description="Preparing a personalised draft for each recipient. Nothing is sent." />
        <div className="panel panel-pad stack" aria-live="polite">
          <h2>Generating drafts… {campaign.generation.progress} of {campaign.generation.total}</h2>
          <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct}%` }} /></div>
          <p className="muted small" style={{ margin: 0 }}>You can leave this page; generation continues on the server.</p>
        </div>
      </>
    );
  }
  if (!["awaiting_review", "approved"].includes(campaign.status)) {
    return (
      <>
        <PageHead title={campaign.name} />
        <Callout tone="info">This campaign is <StatusBadge status={campaign.status} /> — review is not available in this state. <Link to={`/app/campaigns/${campaign.id}`}>Open campaign details</Link>.</Callout>
      </>
    );
  }

  const stepSummary = summary.find((s) => s.step === step);
  // Counts for the initial email drive the summary row and the "Approve campaign" button.
  const initial = summary.find((s) => s.step === 0);
  const pos = current ? shown.indexOf(current) : -1;
  // Split quality issues: errors block approval; warnings and info are advisory.
  const errors = current?.warnings.filter((w) => w.severity === "error") ?? [];
  const warnings = current?.warnings.filter((w) => w.severity !== "error") ?? [];

  return (
    <>
      <PageHead
        title={`Review: ${campaign.name}`}
        description="Read each email exactly as it will be sent. Only approved emails can be queued."
        actions={<>
          <StatusBadge status={campaign.status} />
          {campaign.allowedActions.includes("back_to_edit") && <Button onClick={backToEdit}>Back to editing</Button>}
          <Link className="btn" to={`/app/campaigns/${campaign.id}`}>Campaign details</Link>
        </>}
      />
      {campaign.lastError && <div style={{ marginBottom: 12 }}><Callout tone="warn">{campaign.lastError}</Callout></div>}

      <div className="ledger" style={{ marginBottom: 16 }}>
        <div><div className="num">{initial?.approved ?? 0}</div><div className="lbl">Approved</div></div>
        <div><div className="num">{initial?.pending ?? 0}</div><div className="lbl">Not yet approved</div></div>
        <div><div className="num">{initial?.skipped ?? 0}</div><div className="lbl">Skipped</div></div>
        <div><div className="num" style={{ color: initial?.invalid ? "var(--err)" : undefined }}>{initial?.invalid ?? 0}</div><div className="lbl">Need fixes</div></div>
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        {summary.length > 1 && (
          <div className="seg" role="group" aria-label="Which email">
            {summary.map((s) => <button key={s.step} type="button" aria-pressed={step === s.step} onClick={() => { setStep(s.step); setIndex(0); }}>{s.step === 0 ? "Initial email" : `Follow-up ${s.step}`} ({s.approved}/{s.total})</button>)}
          </div>
        )}
        <span style={{ flex: 1 }} />
        <Button icon={<LuCheck />} loading={busy === "bulk"} disabled={!stepSummary?.pending} onClick={bulkApprove}>Approve all passing{summary.length > 1 ? " (this email)" : ""}</Button>
        {campaign.status === "awaiting_review" && <Button variant="ok" loading={busy === "campaign"} disabled={!initial?.approved} onClick={approveCampaign}>Approve campaign</Button>}
      </div>

      {campaign.status === "approved" && <div style={{ marginBottom: 16 }}><SendPanel campaign={campaign} onQueued={() => navigate(`/app/campaigns/${campaign.id}`)} /></div>}

      <div className="review">
        <aside className="panel" aria-label="Recipients">
          <div className="panel-head" style={{ padding: "10px 14px" }}>
            <select className="select" aria-label="Show" value={filter} onChange={(e) => { setFilter(e.target.value as Filter); setIndex(0); }}>
              <option value="all">All recipients ({drafts.length})</option>
              <option value="pending">Not yet approved</option>
              <option value="blocked">Need fixes</option>
              <option value="approved">Approved</option>
              <option value="skipped">Skipped</option>
            </select>
          </div>
          <div className="recipient-list">
            {shown.length === 0 && <p className="muted small panel-pad">Nothing here.</p>}
            {shown.map((d, i) => (
              <button key={d.id} className={`recipient-item ${current?.id === d.id ? "sel" : ""}`} onClick={() => setIndex(i)} aria-current={current?.id === d.id || undefined}>
                <span className={`dot ${status(d)}`} aria-label={status(d)} />
                <span className="who"><div>{fullName(d.contact) || d.contact.email}</div><div className="small muted">{d.contact.company || d.contact.email}</div></span>
              </button>
            ))}
          </div>
        </aside>

        {current ? (
          <section className="stack" aria-label="Selected email">
            <div className="row">
              <Button size="sm" icon={<LuChevronLeft />} disabled={pos <= 0} onClick={() => setIndex(pos - 1)}>Previous</Button>
              <strong>Recipient {pos + 1} of {shown.length}</strong>
              <Button size="sm" disabled={pos >= shown.length - 1} onClick={() => setIndex(pos + 1)}>Next <LuChevronRight aria-hidden /></Button>
              <span style={{ flex: 1 }} />
              {current.isSimulatedAi && <SimulatedBadge label="Simulated AI" />}
              {current.generatedBy === "manual-edit" && <Badge>Edited by you</Badge>}
              <Badge>Version {current.version} of {current.versionCount}</Badge>
            </div>

            {editing ? (
              <div className="panel panel-pad stack">
                <TextField label="Subject" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />
                <TextArea label="Message" className="letter-input" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                <p className="small muted" style={{ margin: 0 }}>Saving creates a new version and resets approval for this email.</p>
                <div className="row">
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                  <Button variant="primary" loading={busy === "edit"} onClick={() => act("edit", async () => { const d = await api.put<Draft>(`/api/drafts/${current.id}`, editing); setEditing(null); return d; }, "Saved as a new version.")}>Save changes</Button>
                </div>
              </div>
            ) : compare ? (
              <div className="panel panel-pad">
                <div className="compare">
                  <div><h3 style={{ marginBottom: 8 }}>Your template (merge fields filled)</h3><pre><strong>{current.originalSubject}</strong>{"\n\n"}{current.originalBody}</pre></div>
                  <div><h3 style={{ marginBottom: 8 }}>Personalised version</h3><pre><strong>{current.subject}</strong>{"\n\n"}{current.body}</pre></div>
                </div>
              </div>
            ) : (
              <Letter to={`${fullName(current.contact) ? `${fullName(current.contact)} ` : ""}<${current.contact.email}>`} subject={current.subject} body={current.body}
                stamp={current.approvalStatus === "approved" ? "approved" : current.approvalStatus === "skipped" ? "skipped" : "pending"}
                footerNote="An unsubscribe link and your footer from Settings are added below this text when sent." />
            )}

            <div className="row">
              {current.approvalStatus === "approved" ? (
                <Button icon={<LuX />} loading={busy === "unapprove"} onClick={() => act("unapprove", () => api.post<Draft>(`/api/drafts/${current.id}/unapprove`), "Approval withdrawn.")}>Unapprove</Button>
              ) : current.approvalStatus === "skipped" ? (
                <Button loading={busy === "unskip"} onClick={() => act("unskip", () => api.post<Draft>(`/api/drafts/${current.id}/unskip`), "Recipient included again.")}>Include again</Button>
              ) : (
                <Button variant="ok" icon={<LuCheck />} loading={busy === "approve"} disabled={current.hasBlockingIssues} onClick={approveAndNext} title={current.hasBlockingIssues ? "Fix the errors below first" : undefined}>Approve{pos < shown.length - 1 ? " and next" : ""}</Button>
              )}
              <Button icon={<LuPencil />} disabled={!!editing} onClick={() => setEditing({ subject: current.subject, body: current.body })}>Edit</Button>
              <Button icon={<LuRefreshCw />} loading={busy === "regen"} onClick={() => setShowRegen(!showRegen)}>Regenerate</Button>
              {current.approvalStatus !== "skipped" && <Button icon={<LuSkipForward />} loading={busy === "skip"} onClick={() => act("skip", () => api.post<Draft>(`/api/drafts/${current.id}/skip`), current.stepNumber === 0 ? "Recipient skipped — nothing will be sent to them." : "Follow-up skipped.")}>Skip</Button>}
              {current.versionCount > 1 && <Button icon={<LuRotateCcw />} loading={busy === "revert"} onClick={() => act("revert", () => api.post<Draft>(`/api/drafts/${current.id}/revert`), "Restored the previous version.")}>Previous version</Button>}
              <Button variant="ghost" icon={<LuGitCompare />} aria-pressed={compare} onClick={() => setCompare(!compare)}>{compare ? "Show email" : "Compare with original"}</Button>
            </div>
            {showRegen && (
              <div className="panel panel-pad row">
                <input className="input" style={{ flex: 1 }} aria-label="Optional instruction for regeneration" placeholder="Optional: e.g. make it warmer, mention their website" value={regenNote} onChange={(e) => setRegenNote(e.target.value)} />
                <Button variant="primary" loading={busy === "regen"} onClick={() => act("regen", async () => { const d = await api.post<Draft>(`/api/drafts/${current.id}/regenerate`, { instruction: regenNote }); setShowRegen(false); setRegenNote(""); return d; }, "Regenerated. Review the new version.")}>Regenerate this email</Button>
              </div>
            )}

            <div className="grid-2">
              <div className="panel panel-pad">
                <h3 style={{ marginBottom: 8 }}>What was personalised</h3>
                <p className="small" style={{ margin: "0 0 8px" }}>{current.summary || "—"}</p>
                <div className="chips">{current.fieldsUsed.length ? current.fieldsUsed.map((f) => <span key={f} className="tag">{FIELD_LABELS[f] ?? f}</span>) : <span className="small muted">No recipient fields used.</span>}</div>
              </div>
              <div className="panel panel-pad">
                <h3 style={{ marginBottom: 8 }}>Quality check {errors.length ? <Badge tone="err">{errors.length} to fix</Badge> : <Badge tone="ok">No blocking issues</Badge>}</h3>
                {current.warnings.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No issues found.</p> : [...errors, ...warnings].map((w, i) => (
                  <div key={i} className={`issue ${w.severity}`}>{w.severity === "error" ? "✕" : w.severity === "warning" ? "!" : "i"}<span>{w.message}</span></div>
                ))}
                <p className="small muted" style={{ margin: "8px 0 0" }}>These checks catch common problems; they do not guarantee inbox placement.</p>
              </div>
            </div>
          </section>
        ) : <div className="panel"><p className="muted panel-pad">No drafts to show.</p></div>}
      </div>
    </>
  );
}
