/**
 * SendPanel.tsx — Queue or schedule an APPROVED campaign.
 * Shows exactly how many approved emails will be queued and requires an
 * explicit confirmation tick. The server re-checks every rule regardless.
 */
import { useEffect, useMemo, useState } from "react";
import { LuCalendar, LuSend } from "react-icons/lu";
import { Button, Callout, SelectField, TextField, useToast } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import type { Campaign, Sender } from "../../lib/types";
import { DAY_NAMES } from "../../../shared/constants";

// All IANA time-zone names known to the browser.
const zones = (() => {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC"]; }
})();

// Format a Date for <input type="datetime-local"> (YYYY-MM-DDTHH:MM in local time).
function localInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SendPanel({ campaign, onQueued }: { campaign: Campaign; onQueued: () => void }) {
  const toast = useToast();
  const [senders, setSenders] = useState<Sender[]>([]);
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [s, setS] = useState({
    mode: "now" as "now" | "schedule",
    when: localInputValue(new Date(Date.now() + 3600_000)),
    timezone: campaign.schedule.timezone !== "UTC" ? campaign.schedule.timezone : browserTz || "UTC",
    sendDays: campaign.schedule.sendDays,
    windowStart: campaign.schedule.windowStart,
    windowEnd: campaign.schedule.windowEnd,
    delaySeconds: campaign.schedule.delaySeconds,
    maxPerDay: campaign.schedule.maxPerDay,
    senderAccountId: campaign.senderAccountId ?? "",
    confirm: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ accounts: Sender[] }>("/api/senders").then((r) => {
      const ok = r.accounts.filter((a) => a.status === "connected");
      setSenders(ok);
      setS((cur) => ({ ...cur, senderAccountId: cur.senderAccountId || ok[0]?.id || "" }));
    }).catch(() => {});
  }, []);
  const sender = senders.find((x) => x.id === s.senderAccountId);
  const approved = campaign.counts.drafts.approved;
  // Rough sending speed shown under the delay field.
  const estimate = useMemo(() => {
    const perHour = s.delaySeconds > 0 ? Math.floor(3600 / s.delaySeconds) : Infinity;
    return perHour === Infinity ? "as fast as limits allow" : `about ${perHour} per hour`;
  }, [s.delaySeconds]);

  // Queue or schedule. The server re-checks everything: campaign is approved, sender is the
  // user's and is connected, the window is valid, and only approved/non-suppressed drafts are
  // queued. `confirm: true` must be sent — the checkbox exists so nothing is queued by accident.
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const scheduledAt = s.mode === "schedule" ? new Date(s.when).toISOString() : undefined;
      await api.post(`/api/campaigns/${campaign.id}/send`, {
        mode: s.mode, scheduledAt, timezone: s.timezone, sendDays: s.sendDays, windowStart: s.windowStart, windowEnd: s.windowEnd,
        delaySeconds: s.delaySeconds, maxPerDay: s.maxPerDay, senderAccountId: s.senderAccountId, confirm: s.confirm,
      });
      toast(s.mode === "now" ? `Queued ${approved} emails.` : `Scheduled ${approved} emails.`);
      onQueued();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-head"><h2>Send or schedule</h2></div>
      <div className="panel-pad stack">
        {error && <Callout tone="err">{error}</Callout>}
        <div className="seg" role="group" aria-label="When to send">
          <button type="button" aria-pressed={s.mode === "now"} onClick={() => setS({ ...s, mode: "now" })}>Start now</button>
          <button type="button" aria-pressed={s.mode === "schedule"} onClick={() => setS({ ...s, mode: "schedule" })}>Schedule</button>
        </div>
        <div className="grid-3">
          {s.mode === "schedule" && <TextField label="Start date and time" type="datetime-local" value={s.when} onChange={(e) => setS({ ...s, when: e.target.value })} hint="In your browser's local time." />}
          <SelectField label="Sending time zone" value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })}>
            {zones.map((z) => <option key={z}>{z}</option>)}
          </SelectField>
          <SelectField label="Send from" value={s.senderAccountId} onChange={(e) => setS({ ...s, senderAccountId: e.target.value })}>
            {senders.map((x) => <option key={x.id} value={x.id}>{x.email} — {x.providerLabel}</option>)}
          </SelectField>
        </div>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">Sending days</legend>
          <div className="row" style={{ marginTop: 6 }}>
            {DAY_NAMES.map((d, i) => (
              <label key={d} className="check"><input type="checkbox" checked={s.sendDays.includes(i)} onChange={(e) => setS({ ...s, sendDays: e.target.checked ? [...s.sendDays, i].sort() : s.sendDays.filter((x) => x !== i) })} />{d}</label>
            ))}
          </div>
        </fieldset>
        <div className="grid-3">
          <TextField label="Window starts" type="time" value={s.windowStart} onChange={(e) => setS({ ...s, windowStart: e.target.value })} />
          <TextField label="Window ends" type="time" value={s.windowEnd === "24:00" ? "23:59" : s.windowEnd} onChange={(e) => setS({ ...s, windowEnd: e.target.value })} />
          <TextField label="Seconds between emails" type="number" min={0} max={3600} value={s.delaySeconds} onChange={(e) => setS({ ...s, delaySeconds: Number(e.target.value) || 0 })} hint={estimate} />
          <TextField label="Maximum per day (this campaign)" type="number" min={1} max={2000} value={s.maxPerDay} onChange={(e) => setS({ ...s, maxPerDay: Number(e.target.value) || 1 })} />
          {sender && <div className="field"><span>Sender daily limit</span><div className="small muted" style={{ paddingTop: 8 }}>{sender.dailyLimit} emails / 24 h across all campaigns (change in Sender accounts).</div></div>}
        </div>
        {sender?.isSimulated && <Callout tone="sim">Simulated sender: emails are recorded in the local outbox only. Nothing is delivered.</Callout>}
        <label className="check"><input type="checkbox" checked={s.confirm} onChange={(e) => setS({ ...s, confirm: e.target.checked })} /> I have reviewed the {approved} approved email{approved === 1 ? "" : "s"} and want to queue them. Unapproved and skipped drafts will not be sent.</label>
        <div className="row">
          <Button variant="primary" icon={s.mode === "now" ? <LuSend /> : <LuCalendar />} loading={busy} disabled={!s.confirm || !s.senderAccountId || s.sendDays.length === 0} onClick={submit}>
            {s.mode === "now" ? `Queue ${approved} email${approved === 1 ? "" : "s"}` : `Schedule ${approved} email${approved === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
