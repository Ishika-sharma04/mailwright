/**
 * Try.tsx — The public "Try it" page: build a campaign without an account.
 *
 * Visitors add recipients (first names are read from the addresses), write the
 * message and see each personalised version — all in the browser, nothing is
 * sent to the server. Generating real drafts and sending need an account, so
 * that is where we ask them to sign up or sign in. Their work is kept
 * (lib/try-draft.ts) and opens in the campaign wizard right after.
 */
import { useState } from "react";
import { LuArrowRight, LuChevronLeft, LuSparkles, LuX } from "react-icons/lu";
import { Letter } from "../../components/Letter";
import { PublicLayout } from "../../components/layout/PublicLayout";
import { Button, Callout, Dialog } from "../../components/ui";
import { Composer, type ComposerValue } from "../../features/campaigns/Composer";
import { QuickStyle } from "../../features/campaigns/PersonalizationForm";
import { Link } from "../../lib/router";
import { saveTryDraft } from "../../lib/try-draft";
import { emailFormatError, normalizeEmail, splitPastedEmails } from "../../../shared/email-validation";
import { contactMergeData, renderTemplate } from "../../../shared/merge-fields";
import { nameFromEmail } from "../../../shared/name-from-email";
import { DEFAULT_PERSONALIZATION, type PersonalizationConfig } from "../../../shared/personalization";

const STEPS = ["Recipients", "Message", "Preview"];

const STARTER: ComposerValue = {
  subject: "A quick idea for you, {{first_name|there}}",
  body: "Hi {{first_name|there}},\n\nI came across your work and thought this might be useful. I help teams like yours save a few hours a week on repetitive outreach.\n\nWould a 15-minute call next week be helpful?\n\nBest regards,\n{{sender_name}}",
};

interface Person { email: string; firstName: string }

export function TryPage() {
  const [step, setStep] = useState(0);
  const [people, setPeople] = useState<Person[]>([]);
  const [input, setInput] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [message, setMessage] = useState<ComposerValue>(STARTER);
  const [config, setConfig] = useState<PersonalizationConfig>(DEFAULT_PERSONALIZATION);
  const [askAccount, setAskAccount] = useState(false);

  // Add typed addresses; names come from the address (rahul.sharma@… → Rahul) when possible.
  const add = () => {
    const bad: string[] = [];
    const next = [...people];
    for (const email of splitPastedEmails(input)) {
      const err = emailFormatError(email);
      if (err) { bad.push(`${email}: ${err}`); continue; }
      if (next.some((p) => normalizeEmail(p.email) === normalizeEmail(email))) continue;
      next.push({ email, firstName: nameFromEmail(email).firstName });
    }
    setPeople(next.slice(0, 25));
    setProblems(bad);
    setInput(bad.length ? input : "");
  };
  const setName = (i: number, firstName: string) => setPeople(people.map((p, j) => (j === i ? { ...p, firstName } : p)));

  // Keep the visitor's work, then ask them to sign in to generate and send.
  const requireAccount = () => {
    saveTryDraft({
      name: "My first campaign",
      recipients: people,
      message,
      style: { tone: config.tone, maxWords: config.maxWords, extraInstructions: config.extraInstructions },
    });
    setAskAccount(true);
  };

  const preview = (p: Person) => {
    const data = contactMergeData({ first_name: p.firstName, email: p.email }, "You");
    return { subject: renderTemplate(message.subject, data).output, body: renderTemplate(message.body, data).output };
  };
  const canContinue = step === 0 ? people.length > 0 : step === 1 ? Boolean(message.subject.trim() && message.body.trim()) : true;

  return (
    <PublicLayout>
      <div className="public-wrap try-wrap">
        <p className="eyebrow">Try it — no account needed</p>
        <h1>Build a campaign in three steps</h1>
        <p className="muted try-lede">Add a few people, write one message, and see the version each person would get. You'll only need an account when you're ready to generate drafts and send.</p>

        <nav className="steps" aria-label="Steps">
          {STEPS.map((s, i) => (
            <button key={s} type="button" className={`step ${i === step ? "current" : i < step ? "done" : ""}`} aria-current={i === step ? "step" : undefined} disabled={i > step} onClick={() => i < step && setStep(i)}>
              <span className="n">{i + 1}</span>{s}
            </button>
          ))}
        </nav>

        {step === 0 && (
          <div className="panel panel-pad stack">
            <label className="field" htmlFor="try-emails"><span>Who should get it?</span></label>
            <div className="row" style={{ alignItems: "flex-start" }}>
              <textarea id="try-emails" className="textarea" style={{ flex: 1, minHeight: 44, height: 44 }} placeholder="rahul.sharma@company.com, priya@startup.io"
                value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } }} />
              <Button disabled={!input.trim()} onClick={add}>Add</Button>
            </div>
            <span className="hint small muted">Paste addresses separated by commas or new lines. We read first names from the address; you only fill in the ones we can't tell.</span>
            {problems.length > 0 && <Callout tone="warn" title="Some addresses were not added">{problems.map((p) => <div key={p}>{p}</div>)}</Callout>}
            {people.length > 0 && (
              <div className="try-people">
                {people.map((p, i) => (
                  <div key={p.email} className="try-person">
                    <span className="small">{p.email}</span>
                    <input className={`input ${p.firstName ? "" : "needs-name"}`} aria-label={`First name for ${p.email}`} placeholder="First name?" value={p.firstName} onChange={(e) => setName(i, e.target.value)} />
                    <Button size="sm" variant="ghost" aria-label={`Remove ${p.email}`} onClick={() => setPeople(people.filter((_, j) => j !== i))}><LuX /></Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="stack">
            <div className="panel panel-pad">
              <Composer value={message} onChange={setMessage} senderName="You" onNeedAccount={requireAccount}
                sample={people[0] ? { first_name: people[0].firstName, last_name: "", company: "", job_title: "", industry: "", email: people[0].email } : null} />
            </div>
            <div className="panel panel-pad"><QuickStyle config={config} onConfig={setConfig} /></div>
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <Callout tone="info">This is your message filled in for each person. With an account, AI also adapts each one in the tone and length you chose, and you approve every email before it's sent.</Callout>
            <div className="try-letters">
              {people.map((p) => { const v = preview(p); return <Letter key={p.email} to={p.firstName ? `${p.firstName} <${p.email}>` : p.email} subject={v.subject} body={v.body} />; })}
            </div>
          </div>
        )}

        <div className="row" style={{ marginTop: 20 }}>
          {step > 0 && <Button icon={<LuChevronLeft />} onClick={() => setStep(step - 1)}>Back</Button>}
          <span style={{ flex: 1 }} />
          {step < 2 && <Button variant="primary" disabled={!canContinue} onClick={() => setStep(step + 1)}>Continue <LuArrowRight aria-hidden /></Button>}
          {step === 2 && <Button variant="primary" icon={<LuSparkles />} onClick={requireAccount}>Generate personalised drafts</Button>}
        </div>
      </div>

      <Dialog open={askAccount} title="Sign in to continue" onClose={() => setAskAccount(false)}
        footer={<><Link to="/login" className="btn">Sign in</Link><Link to="/register" className="btn btn-primary">Create a free account</Link></>}>
        <p>Generating drafts, AI writing and sending need an account, so your emails go out from your own address.</p>
        <p className="muted small">Your recipients and message are saved in this tab and will be waiting for you right after you sign in.</p>
      </Dialog>
    </PublicLayout>
  );
}
