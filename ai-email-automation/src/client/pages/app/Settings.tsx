/** Settings.tsx — Profile, email footer/compliance details, password and suppression list. */
import { useEffect, useState } from "react";
import { LuTrash2 } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SelectField, Skeleton, TextArea, TextField, useConfirm, useToast } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate } from "../../lib/format";
import { useAsync } from "../../lib/useAsync";
import { TONES } from "../../../shared/personalization";

interface SettingsData { name: string; timezone: string; companyName: string; postalAddress: string; unsubscribeText: string; defaultTone: string }
// All IANA time-zone names the browser knows (falls back to UTC on very old browsers).
const zones = (() => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC"]; } })();

export function SettingsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { refresh } = useAuth();
  const settings = useAsync(() => api.get<SettingsData>("/api/settings"));
  const suppressions = useAsync(() => api.get<{ id: string; email: string; reason: string; note: string; createdAt: string }[]>("/api/suppressions"));
  const [form, setForm] = useState<SettingsData | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pw, setPw] = useState({ currentPassword: "", newPassword: "" });
  const [supp, setSupp] = useState({ email: "", note: "" });
  useEffect(() => { if (settings.data) setForm(settings.data); }, [settings.data]);

  if (settings.loading && !form) return <Skeleton />;
  if (settings.error || !form) return <ErrorState message={settings.error ?? ""} onRetry={() => settings.reload()} />;

  // Save profile + footer settings. The server requires {{unsubscribe_url}} in the unsubscribe
  // sentence, because every outgoing email must carry a working unsubscribe link.
  const save = async () => {
    setSaving(true); setError(null);
    try { setForm(await api.put<SettingsData>("/api/settings", form)); await refresh(); toast("Settings saved."); } catch (e) { setError(errorMessage(e)); } finally { setSaving(false); }
  };
  // Changing the password also signs out every other device (server side).
  const changePassword = async () => {
    try { await api.post("/api/auth/change-password", pw); setPw({ currentPassword: "", newPassword: "" }); toast("Password changed. Other devices were signed out."); } catch (e) { toast(errorMessage(e), "err"); }
  };
  const addSuppression = async () => {
    try { await api.post("/api/suppressions", supp); setSupp({ email: "", note: "" }); toast("Added to suppression list."); suppressions.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };
  // Only manually added addresses can be removed. Unsubscribes, bounces and complaints are
  // permanent — the server refuses to remove them.
  const removeSuppression = async (id: string, email: string) => {
    if (!(await confirm({ title: `Remove ${email}?`, body: "This address could be emailed again in future campaigns.", confirmLabel: "Remove", danger: true }))) return;
    try { await api.del(`/api/suppressions/${id}`); suppressions.reload(true); } catch (e) { toast(errorMessage(e), "err"); }
  };

  return (
    <>
      <PageHead title="Settings" description="Your profile, the footer added to every email, and addresses that must never be emailed." />
      <div className="stack">
        <div className="panel panel-pad stack">
          <h2>Profile</h2>
          {error && <Callout tone="err">{error}</Callout>}
          <div className="grid-3">
            <TextField label="Your name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} hint="Shown as the sender name on your emails." />
            <SelectField label="Time zone" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>{(zones.includes(form.timezone) ? zones : [form.timezone, ...zones]).map((z) => <option key={z}>{z}</option>)}</SelectField>
            <SelectField label="Default tone for new campaigns" value={form.defaultTone} onChange={(e) => setForm({ ...form, defaultTone: e.target.value })}>{TONES.map((t) => <option key={t}>{t}</option>)}</SelectField>
          </div>
          <h2 style={{ marginTop: 8 }}>Email footer and compliance</h2>
          <p className="small muted" style={{ margin: 0 }}>Added to the bottom of every email. Anti-spam laws require an unsubscribe link and, for business email, a postal address.</p>
          <div className="grid-2">
            <TextField label="Company or sender name" value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />
            <TextArea label="Postal address" value={form.postalAddress} onChange={(e) => setForm({ ...form, postalAddress: e.target.value })} style={{ minHeight: 70 }} />
          </div>
          <TextArea label="Unsubscribe sentence" value={form.unsubscribeText} onChange={(e) => setForm({ ...form, unsubscribeText: e.target.value })} hint="Keep {{unsubscribe_url}} — it becomes the unsubscribe link." style={{ minHeight: 60 }} />
          <div><Button variant="primary" loading={saving} onClick={save}>Save settings</Button></div>
        </div>

        <div className="panel panel-pad stack">
          <h2>Password</h2>
          <div className="grid-3">
            <TextField label="Current password" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
            <TextField label="New password" type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} hint="At least 8 characters." />
          </div>
          <div><Button disabled={!pw.currentPassword || pw.newPassword.length < 8} onClick={changePassword}>Change password</Button></div>
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Do-not-email list</h2><Badge>{suppressions.data?.length ?? 0}</Badge></div>
          <div className="panel-pad row">
            <input className="input" style={{ flex: 2, minWidth: 200 }} placeholder="address@example.com" aria-label="Address to suppress" value={supp.email} onChange={(e) => setSupp({ ...supp, email: e.target.value })} />
            <input className="input" style={{ flex: 2, minWidth: 160 }} placeholder="Reason (optional)" aria-label="Reason" value={supp.note} onChange={(e) => setSupp({ ...supp, note: e.target.value })} />
            <Button disabled={!supp.email.trim()} onClick={addSuppression}>Add address</Button>
          </div>
          {(suppressions.data ?? []).length === 0 ? <p className="muted panel-pad" style={{ margin: 0 }}>No suppressed addresses.</p> : (
            <table className="data">
              <thead><tr><th>Address</th><th>Reason</th><th>Added</th><th></th></tr></thead>
              <tbody>{(suppressions.data ?? []).map((s) => (
                <tr key={s.id}><td>{s.email}</td><td><Badge tone={s.reason === "manual" ? undefined : "err"}>{s.reason}</Badge> <span className="small muted">{s.note}</span></td><td className="small muted">{fmtDate(s.createdAt)}</td>
                  <td>{s.reason === "manual" ? <Button size="sm" variant="ghost" aria-label={`Remove ${s.email}`} onClick={() => removeSuppression(s.id, s.email)}><LuTrash2 /></Button> : <span className="small muted" title="Unsubscribes, bounces and complaints must be respected">Permanent</span>}</td></tr>
              ))}</tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}
