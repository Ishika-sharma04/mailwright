/**
 * Analytics.tsx — Metrics from real records. Simulated sends are shown
 * separately; provider-reported events say "not reported" when absent; open
 * and click tracking is intentionally off and explained.
 */
import { useState } from "react";
import { Callout, ErrorState, PageHead, Skeleton, StatusBadge } from "../../components/ui";
import { api, qs } from "../../lib/api";
import { fmtDay } from "../../lib/format";
import { ChartCard, StackedBars } from "../../components/charts";
import { Link } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Campaign } from "../../lib/types";
import type { CampaignStatus } from "../../../shared/campaign-status";

interface Analytics {
  totals: Record<string, number>;
  providerEvents: { reported: boolean; delivered: number; bounced: number; complained: number; simulatedBounces: number };
  replies: { real: number; simulated: number };
  tracking: { explanation: string };
  series: { day: string; real: number; simulated: number }[];
  campaigns: { id: string; name: string; status: CampaignStatus; total: number; done: number; sent: number; simulated: number; failed: number; completion: number }[];
}

// Real = blue, simulated = orange: a colour pair checked for colour-blind readers.
const SEND_SERIES = [
  { key: "real", label: "Real", color: "var(--chart-1)" },
  { key: "simulated", label: "Simulated (not delivered)", color: "var(--chart-2)" },
];

export function AnalyticsPage() {
  const [range, setRange] = useState("30d");
  const [campaignId, setCampaignId] = useState("");
  // Metrics are computed on the server from real records for the chosen range/campaign.
  const data = useAsync(() => api.get<Analytics>(`/api/analytics${qs({ range, campaignId })}`), [range, campaignId]);
  const campaigns = useAsync(() => api.get<Campaign[]>("/api/campaigns"));
  const a = data.data;

  return (
    <>
      <PageHead title="Analytics" description="What actually happened to your emails. Numbers come from your sending records and provider reports — nothing is estimated."
        actions={<>
          <select className="select" style={{ width: "auto" }} aria-label="Campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">All campaigns</option>{(campaigns.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="seg" role="group" aria-label="Date range">
            {[["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["all", "All time"]].map(([v, l]) => <button key={v} type="button" aria-pressed={range === v} onClick={() => setRange(v)}>{l}</button>)}
          </div>
        </>} />
      {data.loading && !a ? <Skeleton lines={8} /> : data.error || !a ? <ErrorState message={data.error ?? "No data"} onRetry={() => data.reload()} /> : (
        <div className="stack">
          <div className="ledger">
            <div><div className="num">{a.totals.contacts}</div><div className="lbl">Total contacts</div></div>
            <div><div className="num">{a.totals.campaigns}</div><div className="lbl">Total campaigns</div></div>
            <div><div className="num">{a.totals.draftsGenerated}</div><div className="lbl">Drafts generated</div></div>
            <div><div className="num">{a.totals.awaitingApproval}</div><div className="lbl">Awaiting approval</div></div>
            <div><div className="num">{a.totals.queued}</div><div className="lbl">Queued</div></div>
            <div><div className="num">{a.totals.sentReal}</div><div className="lbl">Sent (accepted by provider)</div></div>
            <div><div className="num" style={{ color: "var(--sim)" }}>{a.totals.sentSimulated}</div><div className="lbl">Simulated sends</div><div className="note">Not delivered</div></div>
            <div><div className="num">{a.totals.failed}</div><div className="lbl">Failed</div></div>
            <div><div className="num">{a.totals.unknownOutcome}</div><div className="lbl">Unknown outcome</div></div>
            <div><div className="num">{a.replies.real}</div><div className="lbl">Replies</div>{a.replies.simulated > 0 && <div className="note">+{a.replies.simulated} simulated</div>}</div>
            <div><div className="num">{a.totals.unsubscribes}</div><div className="lbl">Unsubscribes</div></div>
          </div>

          <div className="grid-2">
            {/* Same chart component as the admin dashboard: legend, hover tooltip and a table view. */}
            <ChartCard
              title="Emails sent per day"
              subtitle="UTC · real and simulated, stacked"
              legend={SEND_SERIES}
              empty={a.series.every((s) => s.real + s.simulated === 0) && "Nothing sent in this period."}
              table={<table className="data"><thead><tr><th>Day</th><th className="num">Real</th><th className="num">Simulated</th></tr></thead>
                <tbody>{a.series.filter((s) => s.real + s.simulated > 0).map((s) => <tr key={s.day}><td>{fmtDay(s.day)}</td><td className="num">{s.real}</td><td className="num">{s.simulated}</td></tr>)}</tbody></table>}
            >
              <StackedBars data={a.series} series={SEND_SERIES} label="Emails sent per day" />
            </ChartCard>
            <div className="panel panel-pad stack">
              <h2>Delivery reports from providers</h2>
              {a.providerEvents.reported ? (
                <dl className="kv"><dt>Delivered</dt><dd>{a.providerEvents.delivered}</dd><dt>Bounced</dt><dd>{a.providerEvents.bounced}</dd><dt>Spam complaints</dt><dd>{a.providerEvents.complained}</dd></dl>
              ) : (
                <Callout tone="info">No delivery reports have been received. Delivery, bounce and complaint numbers appear here once a provider sends delivery webhooks (see Integrations). Until then they are unknown, not zero.</Callout>
              )}
              {a.providerEvents.simulatedBounces > 0 && <Callout tone="sim">{a.providerEvents.simulatedBounces} simulated bounce(s) from test addresses.</Callout>}
              <h3>Opens and clicks</h3>
              <p className="small muted" style={{ margin: 0 }}>Not tracked. {a.tracking.explanation}</p>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Campaign completion</h2></div>
            {a.campaigns.length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>No campaigns in this period.</p> : (
              <table className="data">
                <thead><tr><th>Campaign</th><th>Status</th><th className="num">Messages</th><th className="num">Sent</th><th className="num">Simulated</th><th className="num">Failed</th><th style={{ width: 180 }}>Completion</th></tr></thead>
                <tbody>{a.campaigns.map((c) => (
                  <tr key={c.id}>
                    <td><Link className="row-link" to={`/app/campaigns/${c.id}`}>{c.name}</Link></td><td><StatusBadge status={c.status} /></td>
                    <td className="num">{c.total}</td><td className="num">{c.sent}</td><td className="num">{c.simulated}</td><td className="num">{c.failed}</td>
                    <td><div className="row" style={{ flexWrap: "nowrap" }}><div className="progress" style={{ flex: 1 }}><div style={{ width: `${c.completion}%` }} /></div><span className="small">{c.completion}%</span></div></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </>
  );
}
