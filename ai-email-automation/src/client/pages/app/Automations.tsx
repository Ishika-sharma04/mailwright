/** Automations.tsx — Follow-up workflows across campaigns, with reply-detection status. */
import { useState } from "react";
import { Badge, Button, Callout, EmptyState, ErrorState, PageHead, Skeleton, StatusBadge, useToast } from "../../components/ui";
import { FollowUpEditor, type FollowUpState } from "../../features/campaigns/FollowUpEditor";
import { api, errorMessage } from "../../lib/api";
import { Link } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Template, Workflow } from "../../lib/types";
import type { CampaignStatus } from "../../../shared/campaign-status";

interface Row {
  campaignId: string; campaignName: string; campaignStatus: CampaignStatus; workflow: Workflow | null;
  replyDetection: "available" | "simulated" | "unavailable" | "no_sender";
  followUpJobs: { waiting: number; sent: number; blocked: number; stopped: number }; replies: number;
}
// Whether each campaign's sender can check for replies. If it cannot ("unavailable"),
// follow-ups that should stop on reply are held instead of sent.
const DETECTION: Record<Row["replyDetection"], [string, "ok" | "sim" | "err" | "warn"]> = {
  available: ["Reply detection on", "ok"], simulated: ["Simulated mailbox", "sim"], unavailable: ["Replies cannot be checked", "err"], no_sender: ["No sender chosen", "warn"],
};

export function Automations() {
  const toast = useToast();
  const list = useAsync(() => api.get<Row[]>("/api/automations"));
  const templates = useAsync(() => api.get<Template[]>("/api/templates"));
  const [editing, setEditing] = useState<{ id: string; value: FollowUpState; editableSteps: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  // Save follow-up settings for one campaign (PUT /api/campaigns/:id/workflow).
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try { await api.put(`/api/campaigns/${editing.id}/workflow`, editing.value); toast("Follow-ups saved."); setEditing(null); list.reload(true); }
    catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHead title="Follow-ups" description="Automatic follow-ups for people who have not replied. Each follow-up is personalised and must be approved like the first email." />
      <div className="stack">
        <Callout tone="info">Follow-ups stop automatically when a reply is detected, the recipient unsubscribes or is suppressed, an email bounces, or the campaign is cancelled. If a mailbox cannot be checked, the follow-up is held — we never assume someone has not replied.</Callout>
        {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState message={list.error} onRetry={() => list.reload()} /> : (list.data ?? []).length === 0 ? (
          <div className="panel"><EmptyState title="No follow-up workflows yet" actions={<Link className="btn btn-primary" to="/app/campaigns/new">Create a campaign</Link>}>Add follow-ups in step 4 of the campaign wizard.</EmptyState></div>
        ) : (list.data ?? []).map((r) => {
          // Steps can only change while the campaign is a draft, because each step already has
          // personalised, reviewed drafts once generated. Enabled / stop-on-reply can change any time.
          const editableSteps = ["draft", "failed"].includes(r.campaignStatus);
          return (
            <div key={r.campaignId} className="panel">
              <div className="panel-head" style={{ flexWrap: "wrap" }}>
                <h3><Link className="row-link" to={`/app/campaigns/${r.campaignId}`}>{r.campaignName}</Link></h3>
                <StatusBadge status={r.campaignStatus} />
                <Badge tone={DETECTION[r.replyDetection][1]}>{DETECTION[r.replyDetection][0]}</Badge>
                {r.workflow && <Badge tone={r.workflow.enabled ? "ok" : undefined}>{r.workflow.enabled ? "Enabled" : "Disabled"}</Badge>}
                <Button size="sm" onClick={() => r.workflow && setEditing({ id: r.campaignId, editableSteps, value: { enabled: r.workflow.enabled, stopOnReply: r.workflow.stopOnReply, steps: r.workflow.steps.map(({ delayDays, subject, body }) => ({ delayDays, subject, body })) } })}>Edit</Button>
              </div>
              <div className="panel-pad">
                {r.workflow?.steps.length ? (
                  <p style={{ margin: 0 }}>Day 1 initial email{r.workflow.steps.map((s) => `, then +${s.delayDays} days “${s.subject}”`).join("")}. {r.workflow.stopOnReply ? "Stops on reply." : "Does not check for replies."}</p>
                ) : <p className="muted" style={{ margin: 0 }}>No steps defined.</p>}
                <p className="small muted" style={{ margin: "6px 0 0" }}>Waiting: {r.followUpJobs.waiting} · Sent: {r.followUpJobs.sent} · Held: {r.followUpJobs.blocked} · Stopped: {r.followUpJobs.stopped} · Replies: {r.replies}</p>
                {r.replyDetection === "unavailable" && r.workflow?.stopOnReply && <div style={{ marginTop: 8 }}><Callout tone="warn">This campaign's sender cannot read replies, so its follow-ups will be held rather than sent.</Callout></div>}
              </div>
            </div>
          );
        })}
      </div>
      {editing && (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setEditing(null)}>
          <div className="dialog wide" role="dialog" aria-modal="true" aria-label="Edit follow-ups">
            <div className="dialog-head"><h2>Edit follow-ups</h2></div>
            <div className="dialog-body">
              {!editing.editableSteps && <Callout tone="info">Drafts for this campaign already exist, so only “enabled” and “stop on reply” can change. Steps can be edited while the campaign is a draft.</Callout>}
              <div style={{ marginTop: 12 }}><FollowUpEditor value={editing.value} onChange={(v) => setEditing({ ...editing, value: editing.editableSteps ? v : { ...v, steps: editing.value.steps } })} templates={templates.data ?? []} /></div>
            </div>
            <div className="dialog-foot"><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save follow-ups</Button></div>
          </div>
        </div>
      )}
    </>
  );
}
