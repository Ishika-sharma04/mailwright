/** Dashboard.tsx — Home after sign-in: what needs attention, key numbers, next steps. */
import { LuPlus, LuUpload } from "react-icons/lu";
import { Callout, ErrorState, PageHead, Skeleton, StatusBadge } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { relative } from "../../lib/format";
import { Link, useRoute } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { CampaignStatus } from "../../../shared/campaign-status";

interface Summary {
  totals: Record<string, number>;
  replies: { real: number; simulated: number };
  recent: { id: string; name: string; status: CampaignStatus; updatedAt: string }[];
  needsAttention: { id: string; name: string; status: CampaignStatus; reason: string }[];
}

export function Dashboard() {
  const { user } = useAuth();
  const { query } = useRoute();
  // One request returns everything on this page (totals, recent campaigns, items needing attention).
  const { data, error, loading, reload } = useAsync(() => api.get<Summary>("/api/dashboard"));
  if (loading && !data) return <Skeleton lines={6} />;
  if (error || !data) return <ErrorState message={error ?? "No data"} onRetry={() => reload()} />;
  const t = data.totals;
  // A brand-new account sees the "Get started" checklist instead of an empty-looking dashboard.
  const isNew = t.contacts === 0 && t.campaigns === 0;
  return (
    <>
      <PageHead
        title={`Welcome${query.get("welcome") ? "" : " back"}, ${user?.name.split(" ")[0] ?? ""}`}
        description="Your campaigns, what needs your attention, and the numbers from the last 30 days."
        actions={<Link to="/app/campaigns/new" className="btn btn-primary"><LuPlus /> New campaign</Link>}
      />
      {isNew && (
        <div className="panel panel-pad" style={{ marginBottom: 20 }}>
          <h2>Get started in three steps</h2>
          <ol style={{ margin: "12px 0 16px", paddingLeft: 20, lineHeight: 1.9 }}>
            <li><Link to="/app/senders">Connect your email</Link> — Gmail works with a 16-letter app password. Until then, emails stay in a test outbox.</li>
            <li><Link to="/app/contacts">Add contacts</Link> — type or paste addresses, or import a spreadsheet.</li>
            <li><Link to="/app/campaigns/new">Create a campaign</Link> — write once, check each person's email, then send.</li>
          </ol>
          <div className="actions">
            <Link to="/app/contacts?import=1" className="btn"><LuUpload /> Import contacts</Link>
            <Link to="/app/campaigns/new" className="btn btn-primary">Create a campaign</Link>
          </div>
        </div>
      )}
      {data.needsAttention.length > 0 && (
        <div className="stack" style={{ marginBottom: 20 }}>
          {data.needsAttention.map((c) => (
            <Callout key={c.id} tone={c.status === "failed" ? "err" : "warn"}>
              <strong><Link to={c.status === "awaiting_review" ? `/app/campaigns/${c.id}/review` : `/app/campaigns/${c.id}`}>{c.name}</Link></strong> — {c.reason}
            </Callout>
          ))}
        </div>
      )}
      <div className="ledger" style={{ marginBottom: 20 }}>
        <div><div className="num">{t.contacts}</div><div className="lbl">Contacts</div></div>
        <div><div className="num">{t.campaigns}</div><div className="lbl">Campaigns</div></div>
        <div><div className="num">{t.awaitingApproval}</div><div className="lbl">Emails awaiting approval</div></div>
        <div><div className="num">{t.queued}</div><div className="lbl">Queued to send</div></div>
        <div><div className="num">{t.sentReal}</div><div className="lbl">Sent (real)</div>{t.sentSimulated > 0 && <div className="note">+{t.sentSimulated} simulated</div>}</div>
        <div><div className="num">{t.failed}</div><div className="lbl">Failed</div></div>
        <div><div className="num">{data.replies.real}</div><div className="lbl">Replies</div>{data.replies.simulated > 0 && <div className="note">+{data.replies.simulated} simulated</div>}</div>
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Recent campaigns</h2><Link to="/app/campaigns" className="btn btn-sm">View all</Link></div>
        {data.recent.length === 0 ? (
          <p className="muted panel-pad" style={{ margin: 0 }}>No campaigns yet.</p>
        ) : (
          <table className="data">
            <tbody>
              {data.recent.map((c) => (
                <tr key={c.id}>
                  <td><Link className="row-link cell-strong" to={`/app/campaigns/${c.id}`}>{c.name}</Link></td>
                  <td><StatusBadge status={c.status} /></td>
                  <td className="muted num">Updated {relative(c.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
