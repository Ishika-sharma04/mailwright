/** Integrations.tsx — What is configured on this server (AI, email, webhooks, research) and how to set up the rest. */
import { useState } from "react";
import { LuCircleCheck, LuCircleX } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SimulatedBadge, Skeleton } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { Link } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { AiStatus, ProviderInfo } from "../../lib/types";

interface Integrations {
  ai: AiStatus & { requestedProvider: string };
  emailProviders: ProviderInfo[];
  webhooks: { enabled: boolean; endpoint: string };
  research: { configured: boolean; explanation: string };
}

export function IntegrationsPage() {
  const { data, error, loading, reload } = useAsync(() => api.get<Integrations>("/api/integrations"));
  if (loading && !data) return <Skeleton />;
  if (error || !data) return <ErrorState message={error ?? ""} onRetry={() => reload()} />;
  return (
    <>
      <PageHead title="Integrations" description="Services this installation can use. Secrets are configured on the server in the .env file — never in the browser." />
      <div className="stack">
        <div className="panel panel-pad stack">
          <div className="row"><h2 style={{ flex: 1 }}>AI writing</h2>{data.ai.simulated ? <SimulatedBadge label="Basic AI" /> : <Badge tone="ok">Connected</Badge>}</div>
          <p style={{ margin: 0 }}>Active engine: <strong>{data.ai.label}</strong></p>
          {data.ai.problem && <Callout tone="warn">{data.ai.problem}</Callout>}
          <p className="small muted" style={{ margin: 0 }}>Change it in <Link to="/app/admin">Admin → System health → AI writing</Link> (or with <code>AI_PROVIDER</code> and a key in .env).</p>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Email sending</h2><Link className="btn btn-sm" to="/app/senders">Manage senders</Link></div>
          <table className="data"><tbody>{data.emailProviders.map((p) => (
            <tr key={p.id}><td className="cell-strong">{p.label}</td><td>{p.simulated ? <SimulatedBadge /> : p.configured ? <Badge tone="ok">Configured</Badge> : <Badge>Not configured</Badge>}</td><td className="small muted">{p.setupHint}</td></tr>
          ))}</tbody></table>
        </div>
        <GoogleCheck />
        <div className="grid-2">
          <div className="panel panel-pad stack">
            <div className="row"><h2 style={{ flex: 1 }}>Delivery webhooks</h2>{data.webhooks.enabled ? <Badge tone="ok">Enabled</Badge> : <Badge>Not configured</Badge>}</div>
            <p className="small" style={{ margin: 0 }}>Provider-reported deliveries, bounces and complaints. Bounces and complaints add the address to your suppression list automatically.</p>
            <p className="small" style={{ margin: 0 }}>Endpoint: <code>{data.webhooks.endpoint}</code></p>
            {!data.webhooks.enabled && <p className="small muted" style={{ margin: 0 }}>Set <code>WEBHOOK_SECRET</code> to enable. Requests must be signed with HMAC-SHA256 (see README).</p>}
          </div>
          <div className="panel panel-pad stack">
            <div className="row"><h2 style={{ flex: 1 }}>Research</h2><Badge>Not configured</Badge></div>
            <p className="small" style={{ margin: 0 }}>{data.research.explanation}</p>
          </div>
          <div className="panel panel-pad stack">
            <div className="row"><h2 style={{ flex: 1 }}>Reply detection</h2></div>
            <p className="small" style={{ margin: 0 }}>Gmail/Microsoft accounts connected with “Continue with Google/Microsoft” are checked through their APIs; the test sender uses a local mock mailbox. App-password (SMTP) and Resend senders cannot read replies yet, so follow-ups that must stop on a reply are held for those.</p>
          </div>
          <div className="panel panel-pad stack">
            <div className="row"><h2 style={{ flex: 1 }}>Open & click tracking</h2><Badge>Off</Badge></div>
            <p className="small" style={{ margin: 0 }}>Deliberately not implemented: it needs tracking pixels and link rewriting, which reduce recipient privacy and are unreliable.</p>
          </div>
        </div>
      </div>
    </>
  );
}

interface GoogleCheckResult { ok: boolean; redirectUri: string; appUrl: string; clientIdPreview: string; steps: { name: string; ok: boolean; detail: string }[] }

/**
 * "Continue with Google" troubleshooting: asks Google (via the server) whether the
 * Client ID, secret and redirect URI on this server are accepted, and says which
 * one to fix. Nothing is signed in and no secret is shown.
 */
function GoogleCheck() {
  const [result, setResult] = useState<GoogleCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    try { setResult(await api.post<GoogleCheckResult>("/api/integrations/google-check")); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="panel panel-pad stack">
      <div className="row">
        <h2 style={{ flex: 1 }}>Continue with Google</h2>
        {result && (result.ok ? <Badge tone="ok">Working</Badge> : <Badge tone="err">Needs fixing</Badge>)}
        <Button size="sm" loading={busy} onClick={run}>Check Google sign-in</Button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Checks with Google that the Client ID, Client secret and redirect address on this server are accepted. Nobody is signed in and no secret is shown.</p>
      {error && <Callout tone="err">{error}</Callout>}
      {result && (
        <>
          <ul className="plain-list">
            {result.steps.map((s) => (
              <li key={s.name} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                {s.ok ? <LuCircleCheck style={{ color: "var(--ok)", flex: "none", marginTop: 3 }} aria-label="OK" /> : <LuCircleX style={{ color: "var(--err)", flex: "none", marginTop: 3 }} aria-label="Problem" />}
                <span><b>{s.name}:</b> {s.detail}</span>
              </li>
            ))}
          </ul>
          <p className="small" style={{ margin: 0 }}>In Google Cloud → Clients → your client → <b>Authorised redirect URIs</b>, this must be listed exactly:<br /><code>{result.redirectUri}</code></p>
          <p className="small muted" style={{ margin: 0 }}>Client ID on this server: <code>{result.clientIdPreview}</code> · APP_URL: <code>{result.appUrl}</code></p>
          {result.ok && <Callout tone="ok">Google accepts these settings. If a person still can't sign in, add their Gmail under Google Cloud → Audience → Test users, or click Publish app there.</Callout>}
        </>
      )}
    </div>
  );
}
