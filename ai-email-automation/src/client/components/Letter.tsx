/**
 * Letter.tsx — Renders one email exactly as the recipient would read it.
 * The body is converted with textToSafeHtml (escapes everything) and then
 * passed through DOMPurify as a second safety layer before display.
 */
import DOMPurify from "dompurify";
import type { ReactNode } from "react";
import { textToSafeHtml } from "../../shared/email-html";

export function Letter({ to, from, subject, body, stamp, footerNote }: { to: string; from?: string; subject: string; body: string; stamp?: "approved" | "pending" | "skipped"; footerNote?: ReactNode }) {
  const html = DOMPurify.sanitize(textToSafeHtml(body), { ALLOWED_TAGS: ["p", "br", "a"], ALLOWED_ATTR: ["href", "rel"] });
  return (
    <article className="letter" aria-label={`Email to ${to}`}>
      {stamp && <span className={`letter-stamp stamp-${stamp}`}>{stamp === "approved" ? "Approved" : stamp === "pending" ? "Needs review" : "Skipped"}</span>}
      <dl className="letter-head">
        {from && (<><dt>From</dt><dd>{from}</dd></>)}
        <dt>To</dt><dd>{to}</dd>
        <dt>Subject</dt><dd className="subj">{subject || <span className="muted">(no subject)</span>}</dd>
      </dl>
      <div className="letter-body" dangerouslySetInnerHTML={{ __html: html }} />
      {footerNote && <div className="small muted" style={{ padding: "0 28px 18px" }}>{footerNote}</div>}
    </article>
  );
}
