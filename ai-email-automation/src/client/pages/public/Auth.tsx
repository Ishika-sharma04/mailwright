/** Auth.tsx — Sign-in and registration forms. */
import { useState, type FormEvent, type ReactNode } from "react";
import { BrandMark, Button, Callout, TextField } from "../../components/ui";
import { api, ApiError, errorMessage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { Link, navigate } from "../../lib/router";
import type { User } from "../../lib/types";
import { afterSignInPath } from "../../lib/try-draft";

function AuthCard({ title, children, footer }: { title: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="auth-wrap">
      <div className="panel auth-card stack">
        <Link to="/" className="brand" style={{ padding: 0 }}><BrandMark />Mailwright</Link>
        <h1 style={{ fontSize: "1.5rem" }}>{title}</h1>
        {children}
        <div className="small muted">{footer}</div>
      </div>
    </div>
  );
}

// Turn a 422 validation error from the server into { fieldName: message } so each
// message appears under the right input.
function fieldErrors(e: unknown): Record<string, string> {
  if (e instanceof ApiError && e.details && typeof e.details === "object" && "fields" in e.details) {
    return Object.fromEntries((e.details as { fields: { path: string; message: string }[] }).fields.map((f) => [f.path, f.message]));
  }
  return {};
}

export function Login() {
  const { setUser } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // On success the server sets an HttpOnly session cookie (JavaScript cannot read it);
      // we only store the returned user object for display.
      const { user } = await api.post<{ user: User }>("/api/auth/login", { email, password });
      setUser(user);
      navigate(afterSignInPath("/app"));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard title="Sign in" footer={<>No account yet? <Link to="/register">Create one</Link></>}>
      <form className="stack" onSubmit={submit} noValidate>
        {error && <Callout tone="err">{error}</Callout>}
        <TextField label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button variant="primary" type="submit" loading={busy}>Sign in</Button>
      </form>
    </AuthCard>
  );
}

export function Register() {
  const { setUser } = useAuth();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      // Send the browser's time zone so scheduled sends use the person's local time from day one.
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const { user } = await api.post<{ user: User }>("/api/auth/register", { ...form, timezone });
      setUser(user);
      navigate(afterSignInPath("/app?welcome=1"));
    } catch (err) {
      setFields(fieldErrors(err));
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard title="Create your account" footer={<>Already have an account? <Link to="/login">Sign in</Link></>}>
      <form className="stack" onSubmit={submit} noValidate>
        {error && <Callout tone="err">{error}</Callout>}
        <TextField label="Your name" autoComplete="name" value={form.name} error={fields.name} onChange={(e) => setForm({ ...form, name: e.target.value })} hint="Used to sign your emails." />
        <TextField label="Email" type="email" autoComplete="email" value={form.email} error={fields.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <TextField label="Password" type="password" autoComplete="new-password" value={form.password} error={fields.password} onChange={(e) => setForm({ ...form, password: e.target.value })} hint="At least 8 characters." />
        <Button variant="primary" type="submit" loading={busy}>Create account</Button>
        <p className="small muted" style={{ margin: 0 }}>By creating an account you agree to the <Link to="/terms">terms</Link> and <Link to="/privacy">privacy policy</Link>.</p>
      </form>
    </AuthCard>
  );
}
