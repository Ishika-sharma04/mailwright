/**
 * ui/index.tsx — Reusable building blocks (button, fields, badges, dialog,
 * confirm, toasts, empty/error/loading states). Pages compose these instead
 * of re-styling elements, which keeps the interface consistent and accessible
 * (labels tied to inputs, focus management in dialogs, Esc to close).
 */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { LuCircleAlert, LuCircleCheck, LuFlaskConical, LuInfo, LuLoader, LuTriangleAlert, LuX } from "react-icons/lu";
import { STATUS_LABELS, type CampaignStatus } from "../../../shared/campaign-status";

// ---------------------------------------------------------------- Button ----
type Variant = "default" | "primary" | "ok" | "danger" | "danger-solid" | "ghost";
export function Button({ variant = "default", size, loading, icon, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm"; loading?: boolean; icon?: ReactNode }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} aria-busy={loading || undefined} className={`btn ${variant !== "default" ? `btn-${variant}` : ""} ${size === "sm" ? "btn-sm" : ""} ${className}`}>
      {loading ? <LuLoader className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- Fields ----
// The <label> holds only the label text; hints and errors are linked with
// aria-describedby so screen readers announce them without bloating the name.
interface FieldProps { label: string; hint?: ReactNode; error?: string | null }
function FieldShell({ id, label, hint, error, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <span id={`${id}-h`} className="hint">{hint}</span>}
      {error && <span id={`${id}-e`} className="error-text">{error}</span>}
    </div>
  );
}
const describedBy = (id: string, hint: unknown, error: unknown) => [hint ? `${id}-h` : "", error ? `${id}-e` : ""].filter(Boolean).join(" ") || undefined;

export function TextField({ label, hint, error, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error}>
      <input id={id} className="input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...rest} />
    </FieldShell>
  );
}
export function TextArea({ label, hint, error, className = "", ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error}>
      <textarea id={id} className={`textarea ${className}`} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...rest} />
    </FieldShell>
  );
}
export function SelectField({ label, hint, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint}>
      <select id={id} className="select" aria-describedby={describedBy(id, hint, null)} {...rest}>{children}</select>
    </FieldShell>
  );
}

// ---------------------------------------------------------------- Badges ----
export function Badge({ tone, children, title }: { tone?: "ok" | "warn" | "err" | "info" | "accent" | "sim"; children: ReactNode; title?: string }) {
  return <span className={`badge ${tone ? `badge-${tone}` : ""}`} title={title}>{children}</span>;
}
const STATUS_TONE: Record<CampaignStatus, "ok" | "warn" | "err" | "info" | "accent" | undefined> = {
  draft: undefined, generating: "info", awaiting_review: "warn", approved: "ok", scheduled: "accent", queued: "accent",
  sending: "accent", completed: "ok", paused: "warn", cancelled: undefined, failed: "err",
};
export const StatusBadge = ({ status }: { status: CampaignStatus }) => <Badge tone={STATUS_TONE[status]}>{STATUS_LABELS[status]}</Badge>;
export const SimulatedBadge = ({ label = "Simulated" }: { label?: string }) => (
  <Badge tone="sim" title="Produced by a mock provider — nothing was sent to a real mailbox or AI service."><LuFlaskConical aria-hidden /> {label}</Badge>
);

// -------------------------------------------------------------- Callouts ----
export function Callout({ tone = "info", children, title }: { tone?: "info" | "warn" | "err" | "ok" | "sim"; children: ReactNode; title?: string }) {
  const Icon = tone === "warn" ? LuTriangleAlert : tone === "err" ? LuCircleAlert : tone === "ok" ? LuCircleCheck : tone === "sim" ? LuFlaskConical : LuInfo;
  return (
    <div className={`callout callout-${tone}`} role={tone === "err" ? "alert" : undefined}>
      <Icon aria-hidden />
      <div>{title && <strong style={{ display: "block", marginBottom: 2 }}>{title}</strong>}{children}</div>
    </div>
  );
}

// ------------------------------------------------- Empty / error / loading --
export function EmptyState({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="panel panel-pad">
      <Callout tone="err" title="This page could not be loaded">
        <p>{message}</p>
        {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
      </Callout>
    </div>
  );
}
export function Skeleton({ lines = 4 }: { lines?: number }) {
  return (
    <div className="panel panel-pad stack" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 12}%` }} />)}
    </div>
  );
}

// ---------------------------------------------------------------- Dialog ----
export function Dialog({ open, title, onClose, children, footer, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Keep the latest onClose in a ref. Parents usually pass a NEW arrow function on
  // every render (onClose={() => setOpen(false)}). If the effect below depended on
  // onClose, it would re-run after every keystroke inside the dialog and move the
  // cursor back to the first control — which made it impossible to type into
  // fields such as "Paste addresses". The effect now runs only when `open` changes.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // Focus the first text field when the dialog opens (fall back to the first button).
    const first =
      ref.current?.querySelector<HTMLElement>("input:not([type=checkbox]):not([type=file]), textarea, select") ??
      ref.current?.querySelector<HTMLElement>("input, button:not([data-close])");
    first?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="dialog-head row">
          <h2 id={titleId} style={{ flex: 1 }}>{title}</h2>
          <button className="btn btn-ghost btn-icon" data-close aria-label="Close" onClick={onClose}><LuX /></button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Promise-based confirmation dialog: `if (await confirm({...})) doIt()` */
interface ConfirmOpts { title: string; body: ReactNode; confirmLabel: string; danger?: boolean }
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

// ---------------------------------------------------------------- Toasts ----
interface Toast { id: number; text: string; tone: "ok" | "err" | "info" }
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmState, setConfirmState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }].slice(-3)); // show at most three at once
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "err" ? 7000 : 4000);
  }, []);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setConfirmState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    confirmState?.resolve(v);
    setConfirmState(null);
  };
  return (
    <ToastCtx.Provider value={push}>
      <ConfirmCtx.Provider value={confirm}>
        {children}
        <Dialog
          open={Boolean(confirmState)}
          title={confirmState?.title ?? ""}
          onClose={() => close(false)}
          footer={
            <>
              <Button onClick={() => close(false)}>Cancel</Button>
              <Button variant={confirmState?.danger ? "danger-solid" : "primary"} onClick={() => close(true)}>{confirmState?.confirmLabel}</Button>
            </>
          }
        >
          <div>{confirmState?.body}</div>
        </Dialog>
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>
          ))}
        </div>
      </ConfirmCtx.Provider>
    </ToastCtx.Provider>
  );
}

// ------------------------------------------------------------ Page header ---
export function PageHead({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="titles">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

/** The product mark: an envelope drawn in the accent colour. */
export function BrandMark() {
  return (
    <svg className="brand-mark" width="30" height="22" viewBox="0 0 30 22" aria-hidden="true">
      <rect x="1.5" y="1.5" width="27" height="19" rx="3" fill="var(--accent-soft)" stroke="currentColor" strokeWidth="2" />
      <path d="M3 3.5l12 9 12-9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}
