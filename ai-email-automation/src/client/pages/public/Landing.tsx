/** Landing.tsx — Public home page. The hero shows the product's core idea:
 *  one message, many personalised letters, each one reviewed. */
import { Letter } from "../../components/Letter";
import { PublicLayout } from "../../components/layout/PublicLayout";
import { Link } from "../../lib/router";
import { useEffect, useState } from "react";

const SAMPLE = [
  { to: "Mei Chen <mei.chen@example.com>", subject: "A quick idea for Harbor Dental Group", body: "Hi Mei,\n\nGiven your role as Practice Manager at Harbor Dental Group, I thought this might be relevant to you…" },
  { to: "Tom Becker <tom.becker@example.com>", subject: "A quick idea for Becker & Sons Builders", body: "Hi Tom,\n\nGiven your role as Managing Director at Becker & Sons Builders, I thought this might be relevant to you…" },
  {
    to: "Priya Sharma <priya.sharma@example.com>",
    subject: "A quick idea for Lotus Analytics",
    body: "Hi Priya,\n\nGiven your role as Head of Operations at Lotus Analytics, I thought this might be relevant to you. I work with teams like yours to take repetitive work off their plate.\n\nWould a 15-minute call next week be useful?\n\nBest regards,\nSam",
  },
];

// People the hero animation cycles through. Values are invented demo data.
const PEOPLE = [
  { first: "Mei", company: "Harbor Dental Group" },
  { first: "Tom", company: "Becker & Sons Builders" },
  { first: "Priya", company: "Lotus Analytics" },
  { first: "Diego", company: "Altamira Coffee" },
];

/**
 * A one-line demo of the core idea: a merge field ({{first_name}}) shown as a
 * token, then "typed out" as each recipient's real value. Under reduced motion it
 * simply swaps whole values every few seconds without the typing effect.
 */
function MergeDemo() {
  const [i, setI] = useState(0);
  const [typed, setTyped] = useState(0); // characters of the company name shown so far
  const p = PEOPLE[i];
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setTyped(p.company.length);
      const t = setTimeout(() => setI((v) => (v + 1) % PEOPLE.length), 3500);
      return () => clearTimeout(t);
    }
    if (typed < p.company.length) {
      const t = setTimeout(() => setTyped((n) => n + 1), typed === 0 ? 700 : 45);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => { setTyped(0); setI((v) => (v + 1) % PEOPLE.length); }, 2200);
    return () => clearTimeout(t);
  }, [typed, i, p.company.length]);

  return (
    <p className="merge-demo" aria-live="off">
      <span className="muted small">Template → recipient:&nbsp;</span>
      Hi <span key={`n${i}`} className="merge-live">{p.first}</span>, a quick idea for{" "}
      {typed === 0 ? <span className="merge-live token">{"{{company}}"}</span> : <span className="merge-live">{p.company.slice(0, typed)}{typed < p.company.length && <span className="caret" />}</span>}…
    </p>
  );
}

export function Landing() {
  return (
    <PublicLayout>
      <div className="public-wrap">
        <section className="hero">
          <div>
            <h1>Write one email. Send fifty that each sound written for one person.</h1>
            <p className="lede">
              Mailwright personalises your message for every contact using only the details you provide — then shows you each letter before anything is sent.
              Nothing leaves your outbox without your approval.
            </p>
            <div className="actions">
              <Link to="/register" className="btn btn-primary">Create a free account</Link>
              <Link to="/features" className="btn">See how it works</Link>
            </div>
            <MergeDemo />
            <p className="small muted" style={{ marginTop: 14 }}>Runs on your computer. Works in demo mode without any API keys.</p>
          </div>
          <div className="hero-stack" aria-label="Three personalised versions of the same email">
            {SAMPLE.map((s, i) => (
              <Letter key={s.to} to={s.to} subject={s.subject} body={s.body} stamp={i === 2 ? "approved" : undefined} />
            ))}
          </div>
        </section>
        <section className="flow" aria-label="How it works">
          <div><div className="n">1</div><h3>Bring your contacts</h3><p className="muted small">Paste addresses or import a spreadsheet. Problems are listed row by row — nothing is dropped silently.</p></div>
          <div><div className="n">2</div><h3>Describe the email</h3><p className="muted small">Pick a template or write your own, then say in plain words how it should sound.</p></div>
          <div><div className="n">3</div><h3>Review every letter</h3><p className="muted small">Read each recipient's version, edit or regenerate it, and approve the ones you like.</p></div>
          <div><div className="n">4</div><h3>Send or schedule</h3><p className="muted small">Approved emails go out within your sending hours and limits. Follow-ups stop when someone replies.</p></div>
        </section>
      </div>
    </PublicLayout>
  );
}
