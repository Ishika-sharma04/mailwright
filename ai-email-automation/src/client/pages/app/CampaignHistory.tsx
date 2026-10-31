/** CampaignHistory.tsx — All campaigns with status filter and search. */
import { useEffect, useState } from "react";
import { LuPlus, LuSearch } from "react-icons/lu";
import { EmptyState, ErrorState, PageHead, Skeleton, StatusBadge } from "../../components/ui";
import { api, qs } from "../../lib/api";
import { fmtDate } from "../../lib/format";
import { Link } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { Campaign } from "../../lib/types";
import { CAMPAIGN_STATUSES, STATUS_LABELS } from "../../../shared/campaign-status";

export function CampaignHistory() {
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  // Debounce the search box so we query the server only after typing pauses.
  useEffect(() => { const t = setTimeout(() => setQ(search), 250); return () => clearTimeout(t); }, [search]);
  const list = useAsync(() => api.get<Campaign[]>(`/api/campaigns${qs({ status, search: q })}`), [status, q]);
  return (
    <>
      <PageHead title="Campaigns" description="Every campaign you have created, newest activity first." actions={<Link to="/app/campaigns/new" className="btn btn-primary"><LuPlus /> New campaign</Link>} />
      <div className="panel">
        <div className="panel-head">
          <div className="row" style={{ flex: 1 }}><LuSearch className="muted" aria-hidden /><input className="input" style={{ flex: 1 }} aria-label="Search campaigns" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <select className="select" style={{ width: "auto" }} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>{CAMPAIGN_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
          </select>
        </div>
        {list.loading && !list.data ? <div className="panel-pad"><Skeleton /></div> : list.error ? <ErrorState message={list.error} onRetry={() => list.reload()} /> : (list.data ?? []).length === 0 ? (
          <EmptyState title={status || q ? "No campaigns match" : "No campaigns yet"} actions={<Link to="/app/campaigns/new" className="btn btn-primary">Create a campaign</Link>}>Campaigns take you from contacts to reviewed, personalised emails.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Name</th><th>Status</th><th className="num">Recipients</th><th className="num">Approved</th><th className="num">Sent</th><th className="num">Failed</th><th>Updated</th></tr></thead>
              <tbody>
                {(list.data ?? []).map((c) => (
                  <tr key={c.id}>
                    <td><Link className="row-link cell-strong" to={c.status === "awaiting_review" ? `/app/campaigns/${c.id}/review` : `/app/campaigns/${c.id}`}>{c.name}</Link></td>
                    <td><StatusBadge status={c.status} /></td>
                    <td className="num">{c.counts.recipients}</td>
                    <td className="num">{c.counts.drafts.approved}</td>
                    <td className="num">{c.counts.realSent}{c.counts.simulatedSent ? <span className="small" style={{ color: "var(--sim)" }}> +{c.counts.simulatedSent} sim.</span> : null}</td>
                    <td className="num">{c.counts.jobs.failed ?? 0}</td>
                    <td className="small muted">{fmtDate(c.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
