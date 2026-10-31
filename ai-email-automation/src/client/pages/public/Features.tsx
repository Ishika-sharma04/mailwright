/** Features.tsx — What the product does, in plain language. */
import { PublicLayout } from "../../components/layout/PublicLayout";
import { Link } from "../../lib/router";

const FEATURES: [string, string][] = [
  ["Personalisation without invention", "The AI adapts each email using the recipient's name, company, role, industry and your notes. It is instructed never to invent facts, and a quality check flags claims that are not in your data."],
  ["Recipient-by-recipient review", "Step through every generated email, compare it with your original, edit it, regenerate it or skip it. Only approved emails can be queued."],
  ["Contact import you can trust", "Map spreadsheet columns, see invalid addresses, duplicates and missing names before importing, and keep a full error report afterwards."],
  ["Templates and a composer", "Start from built-in templates or your own. Insert merge fields, and use AI to rewrite, shorten, expand, change tone or fix grammar — with undo."],
  ["Plain-language campaign setup", "Describe the campaign in a sentence. It becomes settings you can inspect and change: tone, length, call to action, words to avoid."],
  ["Scheduling with limits", "Choose days, hours and time zone, a delay between messages and daily caps. Sending happens in the background — you can close the browser."],
  ["Follow-ups that stop on replies", "Send approved follow-ups after a few days, but only when the mailbox confirms there is no reply. Unsubscribes and bounces stop everything."],
  ["Honest analytics", "Sent, failed, bounced and replied counts come from real records. Demo sends are labelled as simulated and never mixed in. No open tracking."],
];

export function Features() {
  return (
    <PublicLayout>
      <div className="public-wrap" style={{ paddingTop: 24, paddingBottom: 64 }}>
        <h1 style={{ maxWidth: "20ch" }}>Everything between your contact list and a reviewed outbox</h1>
        <p className="muted" style={{ maxWidth: "60ch", marginTop: 12 }}>Mailwright is built around one rule: you stay in control of what gets sent.</p>
        <div className="feature-list" style={{ marginTop: 28 }}>
          {FEATURES.map(([t, d]) => (
            <div key={t}><h3>{t}</h3><p className="muted" style={{ marginTop: 6 }}>{d}</p></div>
          ))}
        </div>
        <div className="actions" style={{ marginTop: 32 }}>
          <Link to="/register" className="btn btn-primary">Create a free account</Link>
        </div>
      </div>
    </PublicLayout>
  );
}
