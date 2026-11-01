/**
 * Admin.tsx — The administrator dashboard at /app/admin.
 *
 * Three tabs:
 *   Overview — platform KPIs, sends per day (real vs simulated), sign-ups per day,
 *              the review funnel, campaigns by status, top senders, recent activity.
 *   Users    — search/filter accounts; disable or enable them.
 *              (The admin is fixed by ADMIN_EMAIL on the server; it can't be changed here.)
 *   System   — worker heartbeat, queue backlog, database size, integrations.
 *
 * SECURITY NOTE: hiding the sidebar link from non-admins is only cosmetic. The
 * server answers 403 to every /api/admin/* call from a non-admin, so this page
 * cannot show anything to someone who is not allowed to see it.
 */
import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import { LuActivity, LuCircleAlert, LuCircleCheck, LuCircleSlash, LuDatabase, LuSearch, LuShield, LuUserCheck, LuUserX } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SelectField, SimulatedBadge, Skeleton, StatusBadge, TextField, useConfirm, useToast } from "../../components/ui";
import { ChartCard, Funnel, HBars, LineChart, StackedBars, useCountUp } from "../../components/charts";
import { api, errorMessage, qs } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, relative } from "../../lib/format";
import { usePoll, useAsync } from "../../lib/useAsync";
import { STATUS_LABELS, type CampaignStatus } from "../../../shared/campaign-status";

// ----------------------------------------------------------------- types ---
interface Health {
  worker: "running" | "stopped" | "never"; workerLastSeenSec: number | null;
  queue: { queued: number; dueNow: number; processing: number; blocked: number; unknown: number; oldestDueSec: number | null };
  databaseBytes: number | null; uptimeSec: number; nodeVersion: string; environment: string; adminEmailConfigured: boolean;
  ai: { engine: string; label: string; simulated: boolean; problem: string | null };
  providers: { id: string; label: string; configured: boolean; simulated: boolean }[];
}
interface Overview {
  range: string;
  kpis: Record<string, number>;
  signups: { day: string; count: number }[];
  sends: { day: string; real: number; simulated: number }[];
  funnel: { stage: string; count: number }[];
  campaignStatus: { status: CampaignStatus; count: number }[];
  topSenders: { id: string; name: string; email: string; sent: number; simulated: number; campaigns: number }[];
  recentActivity: { action: string; entityType: string; at: string; userEmail: string | null; userName: string | null }[];
  health: Health;
}
interface AdminUser {
  id: string; name: string; email: string; role: "user" | "admin"; disabledAt: string | null; lastLoginAt: string | null; createdAt: string;
  contacts: number; campaigns: number; sentReal: number; sentSimulated: number;
}

// The two chart colours (validated pair, see charts.tsx). Real = blue, simulated = orange.
const SEND_SERIES = [
  { key: "real", label: "Real sends", color: "var(--chart-1)" },
  { key: "simulated", label: "Simulated (not delivered)", color: "var(--chart-2)" },
];

export function AdminPage() {
  const [tab, setTab] = useState<"overview" | "users" | "system">("overview");
  return (
    <>
      <PageHead
        title="Admin"
        description="Everything happening across all accounts. Simulated sends are always counted separately from real ones."
      />
      <div className="tabs" role="tablist" aria-label="Admin sections">
        {([["overview", "Overview"], ["users", "Users"], ["system", "System health"]] as const).map(([k, l]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {/* key={tab} re-mounts the panel so its entrance animation plays on every switch. */}
      <div key={tab} className="tab-panel" role="tabpanel">
        {tab === "overview" ? <OverviewTab /> : tab === "users" ? <UsersTab /> : <SystemTab />}
      </div>
    </>
  );
}

// -------------------------------------------------------------- overview ---
function OverviewTab() {
  const [range, setRange] = useState<"7d" | "30d" | "90d">("30d");
  const data = useAsync(() => api.get<Overview>(`/api/admin/overview${qs({ range })}`), [range]);
  const o = data.data;
  const days = Number(range.replace("d", ""));

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span className="small muted">All dates in UTC. Comparisons are against the previous {days} days.</span>
        <div className="seg" role="group" aria-label="Date range">
          {([["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]] as const).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={range === v} onClick={() => setRange(v)}>{l}</button>
          ))}
        </div>
      </div>

      {data.loading && !o ? <Skeleton lines={10} /> : data.error || !o ? <ErrorState message={data.error ?? "No data"} onRetry={() => data.reload()} /> : (
        <>
          {o.health.worker !== "running" && (
            <Callout tone="warn" title="The sending worker is not running">
              Queued emails will wait until it starts. Run <code>npm start</code> (embedded worker) or <code>npm run worker</code>. See the System health tab.
            </Callout>
          )}
          <div className="kpis stagger">
            <Kpi label="Total users" value={o.kpis.users} foot={`${o.kpis.disabledUsers} disabled`} />
            <Kpi label="New sign-ups" value={o.kpis.newUsers} prev={o.kpis.newUsersPrev} />
            <Kpi label="Active (7 days)" value={o.kpis.activeUsers7d} foot="Signed in during the last week" />
            <Kpi label="Real emails sent" value={o.kpis.sentReal} prev={o.kpis.sentRealPrev} foot="Accepted by a real provider" />
            <Kpi label="Simulated sends" value={o.kpis.sentSimulated} sim foot="Not delivered to anyone" />
            <Kpi label="Failed / unknown" value={o.kpis.failed + o.kpis.unknownOutcome} tone={o.kpis.failed + o.kpis.unknownOutcome > 0 ? "warn" : undefined} foot={`${o.kpis.failed} failed · ${o.kpis.unknownOutcome} unknown`} />
            <Kpi label="Replies" value={o.kpis.repliesReal} foot={o.kpis.repliesSimulated ? `+${o.kpis.repliesSimulated} simulated` : "Real replies detected"} />
            <Kpi label="Unsubscribes" value={o.kpis.unsubscribes} foot={`${o.kpis.bouncesReal} reported bounces`} />
          </div>

          <div className="grid-2 stagger">
            <ChartCard
              title="Emails sent per day"
              subtitle="Real and simulated, stacked"
              legend={SEND_SERIES}
              empty={o.sends.every((s) => s.real + s.simulated === 0) && "Nothing was sent in this period."}
              table={<SimpleTable head={["Day", "Real", "Simulated"]} rows={o.sends.filter((s) => s.real + s.simulated > 0).map((s) => [s.day, s.real, s.simulated])} />}
            >
              <StackedBars data={o.sends} series={SEND_SERIES} label={`Emails sent per day over ${days} days`} />
            </ChartCard>
            <ChartCard
              title="New sign-ups per day"
              subtitle={`${o.kpis.newUsers} in the last ${days} days`}
              table={<SimpleTable head={["Day", "Sign-ups"]} rows={o.signups.filter((s) => s.count > 0).map((s) => [s.day, s.count])} />}
            >
              <LineChart data={o.signups} valueLabel="Sign-ups" label={`New sign-ups per day over ${days} days`} />
            </ChartCard>
          </div>

          <div className="grid-2 stagger">
            <ChartCard
              title="Review funnel"
              subtitle="First emails of campaigns created in this period"
              empty={o.funnel[0].count === 0 && "No drafts were generated in this period."}
              table={<SimpleTable head={["Stage", "Count"]} rows={o.funnel.map((f) => [f.stage, f.count])} />}
            >
              <Funnel stages={o.funnel} />
            </ChartCard>
            <ChartCard
              title="Campaigns by status"
              subtitle={`${o.kpis.campaigns} campaigns in total`}
              empty={o.campaignStatus.length === 0 && "No campaigns yet."}
              table={<SimpleTable head={["Status", "Campaigns"]} rows={o.campaignStatus.map((c) => [STATUS_LABELS[c.status] ?? c.status, c.count])} />}
            >
              <HBars rows={o.campaignStatus.map((c) => ({ key: c.status, label: <StatusBadge status={c.status} />, value: c.count }))} />
            </ChartCard>
          </div>

          <div className="grid-2 stagger">
            <section className="panel">
              <div className="panel-head"><h2>Top senders</h2><span className="small muted">this period</span></div>
              {o.topSenders.length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>No sends in this period.</p> : (
                <div className="table-wrap"><table className="data">
                  <thead><tr><th>Account</th><th className="num">Real</th><th className="num">Simulated</th><th className="num">Campaigns</th></tr></thead>
                  <tbody>{o.topSenders.map((s) => (
                    <tr key={s.id}><td><div style={{ fontWeight: 600 }}>{s.name}</div><div className="small muted">{s.email}</div></td><td className="num">{s.sent}</td><td className="num">{s.simulated}</td><td className="num">{s.campaigns}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </section>
            <section className="panel">
              <div className="panel-head"><h2>Recent activity</h2><span className="small muted">all accounts</span></div>
              <ul className="activity">
                {o.recentActivity.length === 0 && <li className="muted">Nothing yet.</li>}
                {o.recentActivity.map((a, i) => (
                  <li key={i}>
                    <LuActivity aria-hidden />
                    <div><div><b>{a.userName ?? "System"}</b> <span className="muted">{humanAction(a.action)}</span></div><div className="small muted">{a.userEmail ?? ""}</div></div>
                    <time className="small muted" dateTime={a.at} title={fmtDate(a.at)}>{relative(a.at)}</time>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/** KPI tile with an animated count-up and an honest change indicator (only when there is history). */
function Kpi({ label, value, prev, foot, sim, tone }: { label: string; value: number; prev?: number; foot?: string; sim?: boolean; tone?: "warn" }) {
  const shown = useCountUp(value);
  let delta: ReactNode = null;
  if (prev !== undefined) {
    if (prev === 0) delta = <span className="delta">{value > 0 ? "new this period" : "no change"}</span>;
    else {
      const pct = Math.round(((value - prev) / prev) * 100);
      delta = <span className={`delta ${pct > 0 ? "up" : pct < 0 ? "down" : ""}`}>{pct > 0 ? "▲" : pct < 0 ? "▼" : "■"} {Math.abs(pct)}% vs previous</span>;
    }
  }
  return (
    <div className={`kpi ${tone ?? ""}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-num">{shown.toLocaleString()}</div>
      {delta}
      {foot && <div className="kpi-foot">{foot}</div>}
      {sim && <div><SimulatedBadge label="Simulated" /></div>}
    </div>
  );
}

function SimpleTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  if (rows.length === 0) return <p className="muted">No rows.</p>;
  return (
    <table className="data">
      <thead><tr>{head.map((h, i) => <th key={h} className={i ? "num" : ""}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? "num" : ""}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

/** "campaign.queued" → "queued a campaign". Unknown actions are shown as-is. */
function humanAction(action: string): string {
  const map: Record<string, string> = {
    "user.registered": "created an account", "user.login": "signed in", "user.password_changed": "changed their password",
    "campaign.created": "created a campaign", "campaign.generation_started": "started generating drafts", "campaign.generation_finished": "finished generating drafts",
    "campaign.queued": "queued a campaign for sending", "campaign.status_changed": "changed a campaign's status", "campaign.cancelled": "cancelled a campaign",
    "campaign.deleted": "deleted a campaign", "campaign.duplicated": "duplicated a campaign",
    "draft.approved": "approved a draft", "drafts.bulk_approved": "approved drafts in bulk", "draft.edited": "edited a draft", "draft.regenerated": "regenerated a draft",
    "contacts.imported": "imported contacts", "contacts.deleted": "deleted contacts", "sender.connected": "connected a sender account", "sender.disconnected": "disconnected a sender account",
    "template.created": "created a template", "workflow.saved": "saved follow-ups", "reply.simulated": "simulated a reply",
    "admin.user_promoted": "made a user an admin", "admin.user_demoted": "removed an admin", "admin.user_disabled": "disabled an account", "admin.user_enabled": "re-enabled an account",
  };
  return map[action] ?? action.replace(/[._]/g, " ");
}

// ----------------------------------------------------------------- users ---
function UsersTab() {
  const { user: me } = useAuth();
  const confirm = useConfirm();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "disabled" | "inactive">("all");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const list = useAsync(() => api.get<{ items: AdminUser[]; total: number; page: number; pageSize: number }>(`/api/admin/users${qs({ search: query, filter, page })}`), [query, filter, page]);

  // Every change goes through a confirmation, and the server re-checks every safety rule.
  async function change(u: AdminUser, patch: { disabled: boolean }) {
    const what = patch.disabled ? { t: `Disable ${u.name}'s account?`, b: "They are signed out everywhere, cannot sign in, and their scheduled or sending campaigns are paused. Their data is kept.", l: "Disable account", danger: true }
      : { t: `Re-enable ${u.name}'s account?`, b: "They can sign in again. Paused campaigns stay paused until they resume them.", l: "Enable account", danger: false };
    if (!(await confirm({ title: what.t, body: what.b, confirmLabel: what.l, danger: what.danger }))) return;
    setBusy(u.id);
    try {
      await api.patch(`/api/admin/users/${u.id}`, patch);
      toast("Saved.");
      await list.reload(true);
    } catch (e) {
      toast(errorMessage(e), "err");
    } finally {
      setBusy(null);
    }
  }

  const l = list.data;
  const pages = l ? Math.max(1, Math.ceil(l.total / l.pageSize)) : 1;
  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()); }}>
        <div className="search-box">
          <LuSearch aria-hidden />
          <input className="input" type="search" placeholder="Search name or email" aria-label="Search users" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Button type="submit">Search</Button>
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Filter users">
          {([["all", "All"], ["inactive", "Inactive 30d"], ["disabled", "Disabled"]] as const).map(([v, t]) => (
            <button key={v} type="button" aria-pressed={filter === v} onClick={() => { setFilter(v); setPage(1); }}>{t}</button>
          ))}
        </div>
      </form>

      {list.loading && !l ? <Skeleton lines={8} /> : list.error || !l ? <ErrorState message={list.error ?? "No data"} onRetry={() => list.reload()} /> : (
        <section className="panel">
          <div className="panel-head"><h2>{l.total.toLocaleString()} account{l.total === 1 ? "" : "s"}</h2></div>
          {l.items.length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>No accounts match.</p> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Account</th><th>Role</th><th>Status</th><th>Last sign-in</th><th className="num">Contacts</th><th className="num">Campaigns</th><th className="num">Sent</th><th style={{ width: 1 }}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody className="stagger-rows">
                  {l.items.map((u) => {
                    const self = u.id === me?.id;
                    return (
                      <tr key={u.id}>
                        <td><div style={{ fontWeight: 600 }}>{u.name}{self && <span className="small muted"> (you)</span>}</div><div className="small muted">{u.email}</div></td>
                        <td>{u.role === "admin" ? <Badge tone="accent"><LuShield aria-hidden /> Admin</Badge> : <span className="small muted">User</span>}</td>
                        <td>{u.disabledAt ? <Badge tone="err"><LuCircleSlash aria-hidden /> Disabled</Badge> : <Badge tone="ok"><LuCircleCheck aria-hidden /> Active</Badge>}</td>
                        <td className="small" title={u.lastLoginAt ? fmtDate(u.lastLoginAt) : "Never"}>{u.lastLoginAt ? relative(u.lastLoginAt) : <span className="muted">Never</span>}</td>
                        <td className="num">{u.contacts}</td>
                        <td className="num">{u.campaigns}</td>
                        <td className="num">{u.sentReal}{u.sentSimulated > 0 && <div className="small" style={{ color: "var(--sim)", whiteSpace: "nowrap" }}>+{u.sentSimulated} simulated</div>}</td>
                        <td>
                          {self ? <span className="small muted">—</span> : (
                            <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
                              {u.disabledAt
                                ? <Button size="sm" icon={<LuUserCheck />} loading={busy === u.id} onClick={() => change(u, { disabled: false })}>Enable</Button>
                                : <Button size="sm" variant="danger" icon={<LuUserX />} loading={busy === u.id} onClick={() => change(u, { disabled: true })}>Disable</Button>}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="row panel-pad" style={{ justifyContent: "flex-end" }}>
              <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="small muted">Page {page} of {pages}</span>
              <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- system ---
const fmtBytes = (b: number | null) => (b === null ? "In memory" : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
const fmtDuration = (s: number | null) => {
  if (s === null) return "—";
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} days`;
};

function SystemTab() {
  const health = useAsync(() => api.get<Health>("/api/admin/health"));
  // Refresh every 10 s so the worker/queue status stays current while the tab is open.
  const refresh = useCallback(() => void health.reload(true), [health.reload]);
  usePoll(refresh, 10_000, true);
  const h = health.data;
  if (health.loading && !h) return <Skeleton lines={8} />;
  if (health.error || !h) return <ErrorState message={health.error ?? "No data"} onRetry={() => health.reload()} />;

  // Status always shows an icon AND a word, never colour alone.
  const worker = h.worker === "running"
    ? <Badge tone="ok"><LuCircleCheck aria-hidden /> Running</Badge>
    : <Badge tone="err"><LuCircleAlert aria-hidden /> {h.worker === "never" ? "Never started" : "Stopped"}</Badge>;
  const backlog = h.queue.oldestDueSec !== null && h.queue.oldestDueSec > 300;

  return (
    <div className="stack">
      {!h.adminEmailConfigured && (
        <Callout tone="warn" title="ADMIN_EMAIL is not set">
          Set <code>ADMIN_EMAIL=you@yourcompany.com</code> in your environment and restart. Only that address can open this dashboard.
        </Callout>
      )}
      {backlog && <Callout tone="warn" title="Queue is falling behind">The oldest due email has waited {fmtDuration(h.queue.oldestDueSec)}. Check the worker and sender daily limits.</Callout>}
      <div className="grid-3 stagger">
        <section className="panel panel-pad stack">
          <h2>Sending worker</h2>
          <div className="row">{worker}<span className={`pulse ${h.worker === "running" ? "on" : ""}`} aria-hidden /></div>
          <dl className="kv"><dt>Last heartbeat</dt><dd>{h.workerLastSeenSec === null ? "Never" : `${fmtDuration(h.workerLastSeenSec)} ago`}</dd><dt>Server uptime</dt><dd>{fmtDuration(h.uptimeSec)}</dd><dt>Environment</dt><dd>{h.environment}</dd><dt>Node.js</dt><dd>{h.nodeVersion}</dd></dl>
        </section>
        <section className="panel panel-pad stack">
          <h2>Queue</h2>
          <dl className="kv">
            <dt>Waiting</dt><dd>{h.queue.queued}</dd>
            <dt>Due now</dt><dd>{h.queue.dueNow}</dd>
            <dt>Sending now</dt><dd>{h.queue.processing}</dd>
            <dt>Blocked</dt><dd>{h.queue.blocked}</dd>
            <dt>Unknown outcome</dt><dd>{h.queue.unknown}</dd>
            <dt>Oldest due</dt><dd>{h.queue.oldestDueSec === null ? "Nothing due" : `${fmtDuration(h.queue.oldestDueSec)} waiting`}</dd>
          </dl>
        </section>
        <section className="panel panel-pad stack">
          <h2><LuDatabase aria-hidden style={{ verticalAlign: "-2px" }} /> Storage</h2>
          <dl className="kv"><dt>Database size</dt><dd>{fmtBytes(h.databaseBytes)}</dd></dl>
          <p className="small muted" style={{ margin: 0 }}>SQLite file. Back it up by copying it while the app is stopped (see docs/GO_LIVE.md).</p>
        </section>
      </div>
      <div className="grid-2 stagger">
        <AISettingsCard onSaved={refresh} />
        <section className="panel panel-pad stack">
          <h2>Email providers</h2>
          <ul className="plain-list">
            {h.providers.map((p) => (
              <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>{p.label}</span>
                {p.simulated ? <SimulatedBadge /> : p.id === "smtp" || p.id === "apps_script" ? <Badge tone="ok"><LuCircleCheck aria-hidden /> Ready — users add their own</Badge> : p.configured ? <Badge tone="ok"><LuCircleCheck aria-hidden /> Configured</Badge> : <Badge><LuCircleSlash aria-hidden /> Not configured</Badge>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ AI writing ---
interface AIInfo { provider: "basic" | "gemini" | "openai" | "anthropic"; label: string; simulated: boolean; source: string; model: string; baseUrl: string; problem: string | null; defaultModels: Record<string, string> }

/**
 * Paste an AI key here instead of editing .env. The server tests the key with a
 * tiny request before saving it, stores it encrypted, and never sends it back.
 */
function AISettingsCard({ onSaved }: { onSaved: () => void }) {
  const toast = useToast();
  const info = useAsync(() => api.get<AIInfo>("/api/admin/ai"));
  const [form, setForm] = useState<{ provider: AIInfo["provider"]; apiKey: string; model: string; baseUrl: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const i = info.data;
  if (!i) return <section className="panel panel-pad"><Skeleton lines={4} /></section>;
  const f = form ?? { provider: i.provider, apiKey: "", model: i.model, baseUrl: i.baseUrl };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.put("/api/admin/ai", f);
      toast(f.provider === "basic" ? "Switched to Basic AI." : "Key works and is saved. AI writing is on.");
      setForm(null);
      await info.reload(true);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel panel-pad stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>AI writing</h2>
        {i.simulated ? <SimulatedBadge label="Basic AI" /> : <Badge tone="ok"><LuCircleCheck aria-hidden /> {i.label}</Badge>}
      </div>
      {i.problem && <Callout tone="warn">{i.problem}</Callout>}
      <form className="stack" style={{ gap: 12 }} onSubmit={save}>
        <SelectField label="AI provider" value={f.provider} onChange={(e) => setForm({ ...f, provider: e.target.value as AIInfo["provider"], apiKey: "" })}>
          <option value="basic">Basic AI — built-in rules, free, no key</option>
          <option value="gemini">Google Gemini (free key available)</option>
          <option value="openai">OpenAI or compatible (Groq, OpenRouter, Ollama)</option>
          <option value="anthropic">Anthropic Claude</option>
        </SelectField>
        {f.provider !== "basic" && (
          <>
            <TextField
              label="API key" type="password" autoComplete="off"
              placeholder={i.provider === f.provider && !i.simulated ? "Saved — leave empty to keep it" : "Paste the key"}
              hint={f.provider === "gemini" ? <>Get one at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>.</> : undefined}
              value={f.apiKey} onChange={(e) => setForm({ ...f, apiKey: e.target.value })}
            />
            <TextField label="Model (optional)" placeholder={i.defaultModels[f.provider]} value={f.model} onChange={(e) => setForm({ ...f, model: e.target.value })} />
            {f.provider === "openai" && (
              <TextField label="Server URL (optional)" placeholder="https://api.openai.com/v1" hint="Only for OpenAI-compatible services, e.g. http://localhost:11434/v1 for Ollama." value={f.baseUrl} onChange={(e) => setForm({ ...f, baseUrl: e.target.value })} />
            )}
          </>
        )}
        {error && <Callout tone="err">{error}</Callout>}
        <div><Button type="submit" variant="primary" loading={busy} disabled={f.provider === "basic" && i.simulated}>{f.provider === "basic" ? "Use Basic AI" : busy ? "Testing key…" : "Test and save"}</Button></div>
      </form>
      <p className="small muted" style={{ margin: 0 }}>The key is checked with a tiny request, stored encrypted, and never shown again.</p>
    </section>
  );
}
