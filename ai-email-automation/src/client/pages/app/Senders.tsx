/**
 * Senders.tsx — The email address(es) your campaigns are sent from.
 *
 * The main way to connect is an APP PASSWORD (Gmail's 16-letter code). We never
 * ask for the normal account password. The server logs in to the mail server to
 * check the app password BEFORE saving it, stores it encrypted, and never sends
 * it back to the browser (see server/modules/senders/senders.service.ts → connectSmtp).
 *
 * Kept deliberately simple for everyday users: one form, a short how-to, and the
 * list of connected addresses. Developer options (OAuth apps, Resend, extra test
 * senders) only appear when the server has them configured, or for the admin.
 */
import { useEffect, useState, type FormEvent } from "react";
import { LuCircleCheck, LuMail, LuTrash2 } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SimulatedBadge, Skeleton, TextField, useConfirm, useToast } from "../../components/ui";
import { api, ApiError, errorMessage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { navigate, useRoute } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { ProviderInfo, Sender } from "../../lib/types";

// Mail servers we know, so most people never see the server fields (mirrors SMTP_PRESETS on the server).
const KNOWN_DOMAINS = ["gmail.com", "googlemail.com", "yahoo.com", "zoho.com", "icloud.com", "me.com"];

export function Senders() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const { query } = useRoute();
  const data = useAsync(() => api.get<{ accounts: Sender[]; providers: ProviderInfo[] }>("/api/senders"));
  const [form, setForm] = useState({ email: "", appPassword: "", displayName: user?.name ?? "", host: "", port: "465" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (query.get("connected")) { toast("Account connected."); navigate("/app/senders", true); }
    if (query.get("error")) { toast(`Connection failed: ${query.get("error")}`, "err"); navigate("/app/senders", true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const domain = form.email.split("@")[1]?.toLowerCase() ?? "";
  const isGmail = domain === "gmail.com" || domain === "googlemail.com";
  // Unknown domains (e.g. a company address) need the mail server name.
  const needsServer = domain.includes(".") && !KNOWN_DOMAINS.includes(domain);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post("/api/senders/smtp", {
        email: form.email,
        appPassword: form.appPassword,
        displayName: form.displayName,
        ...(needsServer ? { host: form.host, port: Number(form.port) } : {}),
      });
      toast("Connected. Your campaigns will now send from this address.");
      setForm({ ...form, appPassword: "" }); // don't keep the secret in the page
      data.reload(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const update = async (s: Sender, patch: Record<string, unknown>) => {
    try { await api.patch(`/api/senders/${s.id}`, patch); toast("Saved."); data.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };
  const disconnect = async (s: Sender) => {
    if (!(await confirm({ title: `Remove ${s.email}?`, body: "The saved app password is deleted. Emails waiting to go out from this address are held until you pick another sender.", confirmLabel: "Remove", danger: true }))) return;
    try { await api.del(`/api/senders/${s.id}`); toast("Removed."); data.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };
  const connectOAuth = async (provider: string) => {
    try { const { url } = await api.post<{ url: string }>(`/api/senders/oauth/${provider}/start`); window.location.href = url; } catch (e) { toast(errorMessage(e), "err"); }
  };

  if (data.loading && !data.data) return <Skeleton />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? ""} onRetry={() => data.reload()} />;
  const { accounts, providers } = data.data;
  const hasReal = accounts.some((a) => !a.isSimulated && a.status === "connected");
  const oauth = providers.filter((p) => p.connectMethod === "oauth" && p.configured);

  return (
    <>
      <PageHead title="Sender accounts" description="The email address your campaigns are sent from." />
      <div className="stack">
        {!hasReal && (
          <Callout tone="info">You're in test mode: emails are saved in a test outbox and not delivered. Connect your email below to send for real.</Callout>
        )}

        <section className="panel">
          <div className="panel-head"><h2>Your addresses</h2></div>
          <div className="sender-list">
            {accounts.map((s) => (
              <div key={s.id} className="sender-row">
                <LuMail aria-hidden className="sender-icon" />
                <div className="sender-who">
                  <div className="cell-strong">{s.displayName || s.email}</div>
                  <div className="small muted">{s.email}</div>
                  {s.lastError && <div className="small" style={{ color: "var(--err)" }}>{s.lastError}</div>}
                </div>
                <div className="sender-badges">
                  {s.isSimulated ? <SimulatedBadge label="Test mode" /> : s.status === "connected" ? <Badge tone="ok"><LuCircleCheck aria-hidden /> Connected</Badge> : <Badge tone="err">Needs reconnecting</Badge>}
                  {s.isDefault && <Badge tone="accent">Default</Badge>}
                </div>
                <label className="small muted sender-limit">
                  Max per day
                  <input className="input" type="number" min={1} max={10000} aria-label={`Daily limit for ${s.email}`} defaultValue={s.dailyLimit} onBlur={(e) => Number(e.target.value) !== s.dailyLimit && update(s, { dailyLimit: Number(e.target.value) })} />
                </label>
                <div className="row" style={{ gap: 6 }}>
                  {!s.isDefault && <Button size="sm" onClick={() => update(s, { isDefault: true })}>Use by default</Button>}
                  <Button size="sm" variant="ghost" aria-label={`Remove ${s.email}`} onClick={() => disconnect(s)}><LuTrash2 /></Button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel panel-pad connect-card">
          <div>
            <h2>Connect your email</h2>
            <p className="muted" style={{ marginTop: 6 }}>Use an <b>app password</b> — a special 16-letter code from Google. It is <b>not</b> your Gmail password, and you can cancel it any time.</p>
            <details className="howto">
              <summary>How do I get an app password?</summary>
              <ol>
                <li>Turn on <b>2-Step Verification</b> in your Google Account (Security).</li>
                <li>Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>, type a name such as "Mailwright" and click <b>Create</b>.</li>
                <li>Copy the 16-letter code Google shows and paste it here. Google shows it only once.</li>
              </ol>
              <p className="small muted">Personal Gmail can send about 500 emails a day. Yahoo, Zoho and iCloud also offer app passwords and work the same way.</p>
            </details>
          </div>
          <form className="stack" onSubmit={connect} style={{ gap: 12 }}>
            <TextField label="Email address" type="email" autoComplete="email" required placeholder="you@gmail.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <TextField
              label="App password" type="password" autoComplete="off" required placeholder="abcd efgh ijkl mnop"
              hint={isGmail ? "16 letters from Google. Spaces are fine." : undefined}
              value={form.appPassword} onChange={(e) => setForm({ ...form, appPassword: e.target.value })}
            />
            <TextField label="Your name (shown to recipients)" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
            {needsServer && (
              <div className="grid-2" style={{ gap: 12 }}>
                <TextField label="Mail server" placeholder="smtp.gmail.com" hint="Google Workspace: smtp.gmail.com" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
                <TextField label="Port" value={form.port} hint="465 or 587" onChange={(e) => setForm({ ...form, port: e.target.value })} />
              </div>
            )}
            {error && <Callout tone="err">{error}</Callout>}
            <div><Button type="submit" variant="primary" loading={busy}>{busy ? "Checking…" : "Connect"}</Button></div>
          </form>
        </section>

        {/* Only shown when the server has these set up (the admin configures them in .env). */}
        {oauth.length > 0 && (
          <section className="panel panel-pad stack" style={{ gap: 10 }}>
            <h3>Or sign in with your provider</h3>
            <div className="row">
              {oauth.map((p) => <Button key={p.id} onClick={() => connectOAuth(p.id)}>Continue with {p.id === "gmail" ? "Google" : "Microsoft"}</Button>)}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
