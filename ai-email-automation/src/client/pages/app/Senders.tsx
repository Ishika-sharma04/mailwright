/**
 * Senders.tsx — The email address(es) your campaigns are sent from.
 *
 * The main way to connect is an APP PASSWORD (Gmail's 16-letter code). We never
 * ask for the normal account password. The server logs in to the mail server to
 * check the app password BEFORE saving it, stores it encrypted, and never sends
 * it back to the browser (see server/modules/senders/senders.service.ts → connectSmtp).
 *
 * Where mail ports are blocked (e.g. Render free plan), Gmail can instead be
 * connected through an Apps Script the user deploys (AppsScriptConnect below).
 *
 * Kept deliberately simple for everyday users: one form, a short how-to, and the
 * list of connected addresses. Developer options (OAuth apps, Resend, extra test
 * senders) only appear when the server has them configured, or for the admin.
 */
import { useEffect, useState, type FormEvent } from "react";
import { LuCircleCheck, LuCopy, LuMail, LuTrash2 } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SimulatedBadge, Skeleton, TextField, useConfirm, useToast } from "../../components/ui";
import { api, ApiError, errorMessage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { navigate, useRoute } from "../../lib/router";
import { useAsync } from "../../lib/useAsync";
import type { ProviderInfo, Sender } from "../../lib/types";
import { appsScriptSource } from "../../../shared/apps-script";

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
            <p className="small muted">Recipients see your account name: <b>{user?.name || "—"}</b>. Change it in Settings.</p>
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

        <AppsScriptConnect defaultName={user?.name ?? ""} onConnected={() => data.reload(true)} />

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

/** A random secret shared by the script and the server, kept in this browser so a reload does not change it. */
function scriptKey(): string {
  try {
    const saved = localStorage.getItem("mailwright.appsScriptKey");
    if (saved) return saved;
  } catch { /* storage blocked: a new key per visit is fine */ }
  const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
  try { localStorage.setItem("mailwright.appsScriptKey", key); } catch { /* ignore */ }
  return key;
}

/**
 * Gmail through Google Apps Script — for servers that cannot reach smtp.gmail.com
 * (Render's free plan blocks ports 465/587). The user pastes a script into their
 * own Google account and gives us the web-app link; the server calls the script
 * to check it before saving (see senders.service.ts → connectAppsScript).
 */
function AppsScriptConnect({ defaultName, onConnected }: { defaultName: string; onConnected: () => void }) {
  const toast = useToast();
  // Editable, so a script copied on one device can be connected from another:
  // paste the value of KEY from line 4 of the script.
  const [key, setKey] = useState(scriptKey);
  const changeKey = (v: string) => {
    // Accept the bare key, "…" with quotes, or the whole line `const KEY = "…";`.
    const k = v.trim().replace(/^const\s+KEY\s*=\s*/, "").replace(/^["']|["'];?$/g, "");
    setKey(k);
    try { localStorage.setItem("mailwright.appsScriptKey", k); } catch { /* not remembered */ }
  };
  const [form, setForm] = useState({ url: "", displayName: defaultName });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const code = appsScriptSource(key);

  const copy = async () => {
    try { await navigator.clipboard.writeText(code); toast("Script copied."); } catch { toast("Select the script and copy it with Ctrl+C.", "err"); }
  };

  async function connect(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post("/api/senders/apps-script", { url: form.url, key, displayName: form.displayName });
      toast("Connected. Your campaigns will now send from your Gmail.");
      setForm({ ...form, url: "" });
      onConnected();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel panel-pad connect-card">
      <div>
        <h2>Or connect Gmail with Apps Script</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          Use this if the app password shows <b>"Could not reach the mail server"</b> — some hosts block mail ports. Free, no Google Cloud account or card needed. Gmail allows about <b>100 emails a day</b> this way.
        </p>
        <details className="howto" open>
          <summary>How to set it up (5 minutes)</summary>
          <ol>
            <li>Open <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer">script.google.com</a> signed in to the Gmail you want to send from. A new project opens.</li>
            <li>Delete what is in the editor, click <b>Copy script</b> below, paste it, and click <b>Save</b>.</li>
            <li>Optional, recommended: <b>Services (+)</b> → <b>Gmail API</b> → <b>Add</b> (keeps the unsubscribe header).</li>
            <li><b>Deploy → New deployment</b> → gear icon → <b>Web app</b>. Execute as: <b>Me</b>. Who has access: <b>Anyone</b>. Click <b>Deploy</b>.</li>
            <li>Allow access. If Google says <i>"Google hasn't verified this app"</i>, click <b>Advanced → Go to … (unsafe)</b> — it is your own script.</li>
            <li>Copy the <b>Web app URL</b> (ends with <code>/exec</code>) and paste it here.</li>
          </ol>
          <p className="small muted">The script contains a secret key made for you, so only Mailwright can use it. Don't share the script, the key or the link. Connecting from a different device? Paste the key from line 4 of your script into <b>Secret key</b>.</p>
        </details>
      </div>
      <form className="stack" onSubmit={connect} style={{ gap: 12 }}>
        <div className="stack" style={{ gap: 6 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <b>Script</b>
            <Button type="button" size="sm" icon={<LuCopy />} onClick={copy}>Copy script</Button>
          </div>
          <textarea className="input" readOnly rows={6} value={code} aria-label="Apps Script code" style={{ fontFamily: "var(--mono)", fontSize: "0.8rem" }} onFocus={(e) => e.currentTarget.select()} />
        </div>
        <TextField label="Web app URL" required placeholder="https://script.google.com/macros/s/…/exec" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        <TextField label="Secret key" required value={key} onChange={(e) => changeKey(e.target.value)} style={{ fontFamily: "var(--mono)" }}
          hint={<>Must match line 4 of your script: <code>const KEY = "…";</code>. Set up the script on another device? Paste its key here.</>} />
        <p className="small muted">Recipients see your account name: <b>{defaultName || "—"}</b>. Change it in Settings.</p>
        {error && <Callout tone="err">{error}</Callout>}
        <div><Button type="submit" variant="primary" loading={busy}>{busy ? "Checking…" : "Connect"}</Button></div>
      </form>
    </section>
  );
}
