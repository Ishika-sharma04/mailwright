/**
 * FollowUpEditor.tsx — Define follow-up steps ("if no reply after N days…").
 * Each step gets its own personalised, reviewable draft per recipient.
 */
import { LuPlus, LuTrash2 } from "react-icons/lu";
import { Button, Callout, TextArea, TextField } from "../../components/ui";
import type { Template } from "../../lib/types";

export interface FollowUpState { enabled: boolean; stopOnReply: boolean; steps: { delayDays: number; subject: string; body: string }[] }

export function FollowUpEditor({ value, onChange, templates, disabled }: { value: FollowUpState; onChange: (v: FollowUpState) => void; templates: Template[]; disabled?: boolean }) {
  const followUpTemplates = templates.filter((t) => t.category === "Follow-up");
  const update = (i: number, patch: Partial<FollowUpState["steps"][number]>) => onChange({ ...value, steps: value.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  // New steps are pre-filled from the built-in "Follow-up" templates; the user can edit them.
  const addStep = () => {
    const t = followUpTemplates[Math.min(value.steps.length, followUpTemplates.length - 1)];
    onChange({ ...value, enabled: true, steps: [...value.steps, { delayDays: value.steps.length ? 4 : 3, subject: t?.subject ?? "Following up", body: t?.body ?? "Hi {{first_name|there}},\n\nJust following up on my last email.\n\nBest,\n{{sender_name}}" }] });
  };
  let day = 1;
  return (
    <div className="stack">
      <label className="check"><input type="checkbox" disabled={disabled} checked={value.enabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} /> Send follow-ups to people who have not replied</label>
      {value.enabled && (
        <>
          <label className="check"><input type="checkbox" disabled={disabled} checked={value.stopOnReply} onChange={(e) => onChange({ ...value, stopOnReply: e.target.checked })} /> Stop when a reply is detected (recommended)</label>
          {!value.stopOnReply && <Callout tone="warn">Follow-ups will be sent without checking for replies. People who already answered may receive them.</Callout>}
          <Callout tone="info">Follow-ups also stop automatically on unsubscribe, suppression, a bounce, or when the campaign is cancelled. If the sender's mailbox cannot be checked for replies, the follow-up is held instead of sent.</Callout>
          <div className="panel panel-pad small"><strong>Day 1:</strong> the approved initial email.</div>
          {value.steps.map((s, i) => {
            day += s.delayDays;
            return (
              <div key={i} className="panel panel-pad stack">
                <div className="row">
                  <h3 style={{ flex: 1 }}>Follow-up {i + 1} <span className="muted small" style={{ fontFamily: "var(--sans)", fontWeight: 400 }}>— around day {day} if there is still no reply</span></h3>
                  <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Remove follow-up ${i + 1}`} onClick={() => onChange({ ...value, steps: value.steps.filter((_, j) => j !== i) })}><LuTrash2 /></Button>
                </div>
                <div className="grid-3">
                  <TextField label="Wait (days after previous email)" type="number" min={1} max={60} disabled={disabled} value={s.delayDays} onChange={(e) => update(i, { delayDays: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} />
                  <div style={{ gridColumn: "span 2" }}><TextField label="Subject" disabled={disabled} value={s.subject} onChange={(e) => update(i, { subject: e.target.value })} /></div>
                </div>
                <TextArea label="Message" className="letter-input" style={{ minHeight: 140 }} disabled={disabled} value={s.body} onChange={(e) => update(i, { body: e.target.value })} />
              </div>
            );
          })}
          {value.steps.length < 5 && <div><Button icon={<LuPlus />} disabled={disabled} onClick={addStep}>Add follow-up</Button></div>}
        </>
      )}
    </div>
  );
}
