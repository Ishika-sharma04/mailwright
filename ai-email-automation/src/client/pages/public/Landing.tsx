/** Landing.tsx — Public home page. A centred hero states the product's core idea
 *  (one message, many personalised letters, each one approved by you), followed by
 *  the product itself: letters being personalised, then how it works. */
import { LuCircleCheck, LuMail, LuShieldCheck, LuSparkles } from "react-icons/lu";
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

// What the product promises — stated plainly instead of ratings or customer counts.
const PROMISES = [
  { icon: <LuShieldCheck />, text: "Nothing sends without your approval" },
  { icon: <LuMail />, text: "Sends from your own Gmail" },
  { icon: <LuSparkles />, text: "AI that never invents facts" },
];

const STEPS: [string, string][] = [
  ["Bring your contacts", "Paste addresses or import a spreadsheet. Names are picked up from the address, and problems are listed row by row."],
  ["Describe the email", "Pick a template or write your own, then say in plain words how it should sound."],
  ["Review every letter", "Read each recipient's version, edit or regenerate it, and approve the ones you like."],
  ["Send or schedule", "Approved emails go out within your sending hours and limits. Follow-ups stop when someone replies."],
];

/**
 * A one-line demo of the core idea: a merge field ({{company}}) shown as a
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

/** A hand-drawn loop around the key phrase of the headline. */
function Circled({ children }: { children: string }) {
  return (
    <span className="circled">
      {children}
      <svg viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true">
        <path d="M30 70 C 30 20, 370 10, 385 55 C 398 100, 60 118, 22 82 C 5 64, 60 30, 150 22" />
      </svg>
    </span>
  );
}

export function Landing() {
  return (
    <PublicLayout>
      <section className="sky-hero">
        <div className="sky-inner">
          <h1>
            Personalised email campaigns,
            <br />
            <Circled>approved by you</Circled>
          </h1>
          <p className="lede">
            Write one message. Mailwright prepares a version for every contact using only the details you provide, and shows you each one before anything is sent.
          </p>
          <div className="hero-actions">
            <Link to="/register" className="btn btn-xl btn-ink">Start free — no credit card</Link>
            <a href="#how" className="btn btn-xl btn-outline">See how it works</a>
          </div>
          <ul className="promises" aria-label="What you can count on">
            {PROMISES.map((p) => <li key={p.text}>{p.icon}{p.text}</li>)}
          </ul>
        </div>
      </section>

      <div className="public-wrap">
        <section className="showcase" aria-label="Three personalised versions of the same email">
          <MergeDemo />
          <div className="hero-stack">
            {SAMPLE.map((s, i) => (
              <Letter key={s.to} to={s.to} subject={s.subject} body={s.body} stamp={i === 2 ? "approved" : undefined} />
            ))}
          </div>
        </section>

        <section id="how" className="how" aria-labelledby="how-title">
          <p className="eyebrow">How it works</p>
          <h2 id="how-title">From a contact list to a reviewed outbox in four steps</h2>
          <div className="how-grid">
            {STEPS.map(([title, body], i) => (
              <div key={title} className="how-card">
                <div className="n">{i + 1}</div>
                <h3>{title}</h3>
                <p className="muted small">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="cta-band">
          <h2>Ready to write your first campaign?</h2>
          <p>Free to start. Connect your Gmail in a few minutes and review every email before it goes out.</p>
          <div className="hero-actions">
            <Link to="/register" className="btn btn-xl btn-light">Create a free account</Link>
            <Link to="/features" className="btn btn-xl btn-ghost-light"><LuCircleCheck /> See all features</Link>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}
