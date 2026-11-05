/**
 * CampaignWizard.tsx — The primary user journey:
 *   1 Recipients → 2 Message → 3 Personalise → 4 Follow-ups → 5 Generate
 *
 * The campaign is saved on the server after each step (so a refresh never
 * loses work). Generating drafts never sends anything: it leads to the review
 * screen, where every email must be approved.
 */
import { useEffect, useMemo, useState } from "react";
import { LuArrowRight, LuChevronLeft, LuSearch, LuSparkles } from "react-icons/lu";
import { Badge, Button, Callout, ErrorState, PageHead, SelectField, SimulatedBadge, Skeleton, TextField, useToast } from "../../components/ui";
import { Composer, type ComposerValue } from "../../features/campaigns/Composer";
import { FollowUpEditor, type FollowUpState } from "../../features/campaigns/FollowUpEditor";
import { PersonalizationForm, QuickStyle } from "../../features/campaigns/PersonalizationForm";
import { api, errorMessage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fullName } from "../../lib/format";
import { Link, navigate, useRoute } from "../../lib/router";
import type { AiStatus, Campaign, Contact, ContactList, Sender, Template } from "../../lib/types";
import { clearTryDraft, loadTryDraft } from "../../lib/try-draft";
import { DEFAULT_PERSONALIZATION, type PersonalizationConfig } from "../../../shared/personalization";
import { campaignFieldsIn, placeholderSyntaxErrors, renderTemplate } from "../../../shared/merge-fields";
import { DetailsCheck, DetailsForm, missingDetails } from "../../features/campaigns/CampaignDetails";
import { emailFormatError, normalizeEmail, splitPastedEmails } from "../../../shared/email-validation";

// The five wizard steps, in order. `step` (below) is an index into this array.
// Kept short on purpose: tone and length are chosen with the message, and the detailed
// personalisation settings sit behind "More options" on that same step.
const STEPS = ["Recipients", "Message", "Follow-ups", "Generate"];

export function CampaignWizard() {
  const { query } = useRoute();
  const { user } = useAuth();
  const toast = useToast();
  // --- Page state -------------------------------------------------------------
  // campaignId is null for a brand-new campaign until the first "Save and continue"
  // creates it on the server. After that it is also kept in the URL (?id=…) so a
  // page refresh re-opens the same draft instead of starting over.
  const [campaignId, setCampaignId] = useState<string | null>(query.get("id"));
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state
  // --- Form state: what the user is editing in each step ---------------------
  // These are local copies. Nothing here is "real" until saveStep() sends it
  // to the server, which validates it again.
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<ComposerValue>({ subject: "", body: "" });
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [config, setConfig] = useState<PersonalizationConfig>(DEFAULT_PERSONALIZATION);
  const [followUps, setFollowUps] = useState<FollowUpState>({ enabled: false, stopOnReply: true, steps: [] });
  const [senderId, setSenderId] = useState("");
  const [excluded, setExcluded] = useState<{ email: string; reason: string }[]>([]);

  // Reference data
  // --- Reference data loaded once when the page opens -------------------------
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [lists, setLists] = useState<ContactList[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [senders, setSenders] = useState<Sender[]>([]);
  const [customFields, setCustomFields] = useState<string[]>([]);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [search, setSearch] = useState("");
  // "Add by email" box on step 1: lets users type any address (e.g. their own inbox
  // for a test send) without leaving the wizard to visit the Contacts page.
  const [quickEmails, setQuickEmails] = useState("");
  const [quickResult, setQuickResult] = useState<{ added: number; problems: string[] } | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);
  const [listFilter, setListFilter] = useState("");
  // Ticked on the last step after checking every name, deliverable, product and commercial.
  const [detailsApproved, setDetailsApproved] = useState(false);
  useEffect(() => setDetailsApproved(false), [step]);

  useEffect(() => {
    (async () => {
      try {
        // Load everything the wizard needs in parallel (faster than one request at a time).
        // Only connected sender accounts can be chosen, so the others are filtered out.
        const [c, l, t, s, cf, a] = await Promise.all([
          api.get<{ items: Contact[] }>("/api/contacts?pageSize=500"),
          api.get<ContactList[]>("/api/lists"),
          api.get<Template[]>("/api/templates"),
          api.get<{ accounts: Sender[] }>("/api/senders"),
          api.get<string[]>("/api/contacts/custom-fields"),
          api.get<AiStatus>("/api/ai/status"),
        ]);
        setContacts(c.items); setLists(l); setTemplates(t); setSenders(s.accounts.filter((x) => x.status === "connected")); setCustomFields(cf); setAi(a);
        if (campaignId) {
          // Re-opening an existing draft: copy the saved campaign back into the form.
          // A campaign that has already moved past "draft" (e.g. it is being reviewed or
          // sent) cannot be edited here, so we redirect to its details page instead.
          const camp = await api.get<Campaign>(`/api/campaigns/${campaignId}`);
          if (!["draft", "failed"].includes(camp.status)) { navigate(`/app/campaigns/${camp.id}`, true); return; }
          const recipients = await api.get<{ contactId: string }[]>(`/api/campaigns/${campaignId}/recipients`);
          setName(camp.name); setSelected(new Set(recipients.map((r) => r.contactId)));
          setMessage({ subject: camp.subjectTemplate, body: camp.bodyTemplate }); setTemplateId(camp.templateId);
          setInstructions(camp.instructions); setConfig(camp.personalization); setSenderId(camp.senderAccountId ?? s.accounts[0]?.id ?? "");
          if (camp.workflow) setFollowUps({ enabled: camp.workflow.enabled, stopOnReply: camp.workflow.stopOnReply, steps: camp.workflow.steps.map(({ delayDays, subject, body }) => ({ delayDays, subject, body })) });
          if (camp.status === "failed") setError(camp.lastError ?? "The last generation failed.");
        } else {
          setSenderId(s.accounts.find((x) => x.isDefault)?.id ?? s.accounts[0]?.id ?? "");
          // Coming from the public "Try it" page: turn what the visitor built into a real
          // campaign (contacts, recipients, message and style), then open the last step.
          const draft = query.get("from") === "try" ? loadTryDraft() : null;
          if (draft) {
            clearTryDraft();
            const known = new Map(c.items.map((x) => [normalizeEmail(x.email), x]));
            const people: Contact[] = [];
            for (const r of draft.recipients) {
              const existing = known.get(normalizeEmail(r.email));
              people.push(existing ?? await api.post<Contact>("/api/contacts", { email: r.email, first_name: r.firstName }));
            }
            const camp = await api.post<Campaign>("/api/campaigns", { name: draft.name });
            const personalization = { ...camp.personalization, ...draft.style };
            await api.put(`/api/campaigns/${camp.id}/recipients`, { contactIds: people.map((x) => x.id) });
            await api.patch(`/api/campaigns/${camp.id}`, { subjectTemplate: draft.message.subject, bodyTemplate: draft.message.body, personalization });
            history.replaceState(null, "", `/app/campaigns/new?id=${camp.id}`);
            setCampaignId(camp.id);
            setContacts([...people.filter((x) => !known.has(normalizeEmail(x.email))), ...c.items]);
            setSelected(new Set(people.map((x) => x.id)));
            setName(draft.name); setMessage(draft.message); setConfig(personalization);
            setStep(3);
            toast("Your campaign from the tour is ready. Choose who it's sent from and generate the drafts.", "info");
          }
        }
      } catch (e) { setLoadError(errorMessage(e)); } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Contacts shown in the recipient table after applying the search box and list filter.
  // useMemo avoids re-filtering on every keystroke elsewhere on the page.
  const visible = useMemo(() => {
    const q = search.toLowerCase();
    return contacts.filter((c) => (!listFilter || c.lists.some((l) => l.id === listFilter)) && (!q || `${c.email} ${fullName(c)} ${c.company}`.toLowerCase().includes(q)));
  }, [contacts, search, listFilter]);
  // Unsubscribed, bounced or suppressed contacts cannot be selected. (The server
  // also excludes them — this just makes the rule visible in the UI.)
  const eligible = (c: Contact) => c.status === "active" && !c.suppressed;
  // Used by the composer preview so you see the message filled in for a real recipient.
  const firstRecipient = contacts.find((c) => selected.has(c.id));
  // Details the message asks for that are not on the contact ({{brand}}, {{deliverables}},
  // {{product}} once; {{commercial}} per person). Such templates are sent exactly as written.
  const detailFields = useMemo(() => campaignFieldsIn(`${message.subject}
${message.body}`), [message]);
  const hasDetails = detailFields.once.length + detailFields.perRecipient.length > 0;
  const chosen = contacts.filter((c) => selected.has(c.id) && eligible(c) && !excluded.some((x) => normalizeEmail(x.email) === normalizeEmail(c.email)));

  // Wrapper for every server action on this page: shows a spinner (busy), clears
  // the previous error, and turns any thrown error into the red message at the top.
  /**
   * Add the typed addresses as contacts (or reuse existing ones) and select them.
   * Each address is validated with the same shared rule the server uses; invalid
   * ones are reported back instead of being silently dropped.
   */
  const addQuickEmails = async () => {
    const tokens = splitPastedEmails(quickEmails);
    if (tokens.length === 0) return;
    setQuickBusy(true);
    const problems: string[] = [];
    const added: Contact[] = [];
    for (const email of tokens) {
      const err = emailFormatError(email);
      if (err) { problems.push(`${email}: ${err}`); continue; }
      const existing = contacts.find((c) => normalizeEmail(c.email) === normalizeEmail(email));
      if (existing) { added.push(existing); continue; }
      try {
        added.push(await api.post<Contact>("/api/contacts", { email }));
      } catch (e) {
        problems.push(`${email}: ${errorMessage(e)}`);
      }
    }
    const blocked = added.filter((c) => !eligible(c));
    for (const c of blocked) problems.push(`${c.email}: ${c.suppressed ? "on your suppression list" : c.status} — cannot be emailed`);
    setContacts((cur) => [...added.filter((c) => !cur.some((x) => x.id === c.id)), ...cur]);
    setSelected((cur) => new Set([...cur, ...added.filter(eligible).map((c) => c.id)]));
    setQuickResult({ added: added.length - blocked.length, problems });
    setQuickEmails(problems.length ? quickEmails : "");
    setQuickBusy(false);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  // Make sure a campaign exists on the server and return its id.
  // First call: POST /api/campaigns creates a draft (the server attaches the user's
  // default sender and default tone). Later calls just save the name.
  const ensureCampaign = async (): Promise<string> => {
    if (campaignId) {
      await api.patch(`/api/campaigns/${campaignId}`, { name: name.trim() || "Untitled campaign" });
      return campaignId;
    }
    const c = await api.post<Campaign>("/api/campaigns", { name: name.trim() || "Untitled campaign" });
    setCampaignId(c.id);
    history.replaceState(null, "", `/app/campaigns/new?id=${c.id}`);
    setMessage({ subject: c.subjectTemplate, body: c.bodyTemplate });
    setConfig(c.personalization);
    return c.id;
  };

  // "Save and continue": persist ONLY the step the user is leaving, then move on.
  // Each step maps to one API call:
  //   step 0 → PUT  /recipients  (server skips suppressed/unsubscribed and reports them)
  //   step 1 → PATCH subject/body (placeholder syntax is checked first) + personalisation settings
  //   step 2 → PUT  /workflow    (follow-up steps)
  // A campaign whose last generation failed is first reset back to "draft".
  const saveStep = (target: number) => run(async () => {
    const id = await ensureCampaign();
    const current = await api.get<Campaign>(`/api/campaigns/${id}`);
    if (current.status === "failed") await api.post(`/api/campaigns/${id}/reset`);
    if (step === 0) {
      if (selected.size === 0) throw new Error("Choose at least one recipient.");
      const r = await api.put<{ added: number; excluded: { email: string; reason: string }[] }>(`/api/campaigns/${id}/recipients`, { contactIds: [...selected] });
      setExcluded(r.excluded);
      if (r.excluded.length) toast(`${r.excluded.length} recipient(s) excluded — see the note on this step.`, "info");
    }
    if (step === 1) {
      if (!message.subject.trim() || !message.body.trim()) throw new Error("Add a subject and a message.");
      const syntax = [...placeholderSyntaxErrors(message.subject), ...placeholderSyntaxErrors(message.body)];
      if (syntax.length) throw new Error(syntax[0]);
      if (hasDetails) {
        const problems = missingDetails(detailFields, config, chosen);
        if (problems.length) throw new Error(problems[0]);
      }
      // Keep values only for people still in the campaign; exact = no AI rewriting.
      const recipientValues = Object.fromEntries(Object.entries(config.recipientValues).filter(([cid]) => chosen.some((c) => c.id === cid)));
      const personalization = { ...config, exact: hasDetails, recipientValues };
      setConfig(personalization);
      await api.patch(`/api/campaigns/${id}`, { subjectTemplate: message.subject, bodyTemplate: message.body, templateId, instructions, personalization });
    }
    if (step === 2) await api.put(`/api/campaigns/${id}/workflow`, followUps.enabled || followUps.steps.length ? followUps : { enabled: false, stopOnReply: true, steps: [] });
    setStep(target);
  });

  // Choosing a template copies its subject and body into the editor. The campaign
  // keeps its own copy, so later edits to the template do not change this campaign.
  const pickTemplate = (id: string) => {
    const t = templates.find((x) => x.id === id);
    if (!t) { setTemplateId(null); return; }
    setTemplateId(t.id);
    setMessage({ subject: t.subject, body: t.body });
    if (!name.trim()) setName(t.name);
  };

  // Final step: save the chosen sender, then ask the server to generate drafts.
  // This only PREPARES drafts — nothing is queued or sent. We go straight to the
  // review page, which shows progress while generation runs on the server.
  const generate = () => run(async () => {
    const id = await ensureCampaign();
    if (senderId) await api.patch(`/api/campaigns/${id}`, { senderAccountId: senderId });
    await api.post(`/api/campaigns/${id}/generate`);
    toast("Generating personalised drafts…", "info");
    navigate(`/app/campaigns/${id}/review`);
  });

  if (loading) return <Skeleton lines={8} />;
  if (loadError) return <ErrorState message={loadError} />;

  const sender = senders.find((s) => s.id === senderId);
  return (
    <>
      <PageHead title={campaignId ? `Edit: ${name || "Untitled campaign"}` : "New campaign"} description="Choose recipients, write one message, and let AI prepare a personalised version for each person. You review everything before it can be sent." />
      <nav className="steps" aria-label="Campaign steps">
        {STEPS.map((s, i) => (
          <button key={s} type="button" className={`step ${i === step ? "current" : i < step ? "done" : ""}`} aria-current={i === step ? "step" : undefined} disabled={i > step || busy} onClick={() => i < step && setStep(i)}>
            <span className="n">{i + 1}</span>{s}
          </button>
        ))}
      </nav>
      {error && <div style={{ marginBottom: 16 }}><Callout tone="err">{error}</Callout></div>}

      {/* Step 1 — choose recipients */}
      {step === 0 && (
        <div className="stack">
          <div className="panel panel-pad"><TextField label="Campaign name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Q4 partnership outreach" hint="Only you see this." /></div>
          <div className="panel panel-pad stack">
            <label className="field" htmlFor="quick-emails">
              <span>Add people by email</span>
            </label>
            <div className="row" style={{ alignItems: "flex-start" }}>
              <textarea id="quick-emails" className="textarea" style={{ flex: 1, minHeight: 44, height: 44 }} placeholder="you@yourdomain.com, colleague@company.com" value={quickEmails}
                onChange={(e) => setQuickEmails(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void addQuickEmails(); } }} />
              <Button loading={quickBusy} disabled={!quickEmails.trim()} onClick={addQuickEmails}>Add and select</Button>
            </div>
            <span className="hint small muted">Type or paste one or more addresses, separated by commas or new lines. They are saved as contacts and selected below. To test with a real inbox, add your own address here.</span>
            {quickResult && quickResult.added > 0 && <Callout tone="ok">Added and selected {quickResult.added} {quickResult.added === 1 ? "person" : "people"}.</Callout>}
            {quickResult && quickResult.problems.length > 0 && <Callout tone="warn" title="Some addresses were not added">{quickResult.problems.map((p) => <div key={p}>{p}</div>)}</Callout>}
          </div>
          <div className="panel">
            <div className="panel-head" style={{ flexWrap: "wrap" }}>
              <h3>Recipients <Badge tone="accent">{selected.size} selected</Badge></h3>
              <div className="row"><LuSearch className="muted" aria-hidden /><input className="input" style={{ width: 220 }} placeholder="Search contacts" aria-label="Search contacts" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
              <select className="select" style={{ width: "auto" }} aria-label="Filter by list" value={listFilter} onChange={(e) => setListFilter(e.target.value)}>
                <option value="">All contacts</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}
              </select>
              <Button size="sm" onClick={() => setSelected(new Set([...selected, ...visible.filter(eligible).map((c) => c.id)]))}>Select all shown</Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            </div>
            {contacts.length === 0 ? (
              <div className="empty"><h3>You have no contacts yet</h3><p>Type addresses in the box above, or import a CSV — this draft is saved.</p><div className="actions"><Link className="btn btn-primary" to="/app/contacts?import=1">Import contacts</Link></div></div>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table className="data">
                  <thead><tr><th style={{ width: 36 }}></th><th>Name</th><th>Email</th><th>Company</th><th>Notes</th></tr></thead>
                  <tbody>
                    {visible.map((c) => (
                      <tr key={c.id}>
                        <td><input type="checkbox" aria-label={`Include ${c.email}`} disabled={!eligible(c)} checked={selected.has(c.id)} onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(c.id); else n.delete(c.id); setSelected(n); }} /></td>
                        <td>{fullName(c) || <em className="muted">No name</em>}</td>
                        <td>{c.email}</td>
                        <td>{c.company || <span className="muted">—</span>}</td>
                        <td>{!eligible(c) ? <Badge tone="err">{c.suppressed ? "Suppressed" : c.status}</Badge> : !c.firstName.trim() ? <Badge tone="warn">No first name</Badge> : null} {c.isDemo && <Badge tone="sim">Demo</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <NameAsk contacts={contacts.filter((c) => selected.has(c.id) && eligible(c) && !c.firstName.trim())} onSaved={(c) => setContacts((cur) => cur.map((x) => (x.id === c.id ? c : x)))} />
          {excluded.length > 0 && <Callout tone="warn" title="Some contacts were excluded">{excluded.map((x) => <div key={x.email}>{x.email}: {x.reason}</div>)}</Callout>}
        </div>
      )}

      {/* Step 2 — write the message (template + composer) */}
      {step === 1 && (
        <div className="stack">
          <div className="panel panel-pad">
            <SelectField label="Start from a template" value={templateId ?? ""} onChange={(e) => pickTemplate(e.target.value)} hint="Choosing a template replaces the subject and message below. You can edit freely afterwards.">
              <option value="">Write my own / keep current text</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.category} — {t.name}{t.isSystem ? "" : " (yours)"}</option>)}
            </SelectField>
          </div>
          <div className="panel panel-pad">
            <Composer value={message} onChange={setMessage} customFields={customFields} senderName={sender?.displayName || user?.name}
              sample={firstRecipient ? { first_name: firstRecipient.firstName, last_name: firstRecipient.lastName, company: firstRecipient.company, job_title: firstRecipient.jobTitle, industry: firstRecipient.industry, email: firstRecipient.email, custom_fields: firstRecipient.customFields } : null} />
          </div>
          {hasDetails && <DetailsForm fields={detailFields} config={config} onConfig={setConfig} recipients={chosen} />}
          {!hasDetails && <div className="panel panel-pad stack">
            <QuickStyle config={config} onConfig={setConfig} />
            {campaignId && (
              <details className="more-options">
                <summary>More options</summary>
                <PersonalizationForm campaignId={campaignId} instructions={instructions} onInstructions={setInstructions} config={config} onConfig={setConfig} customFields={customFields} />
              </details>
            )}
          </div>}
        </div>
      )}

      {/* Step 3 — optional follow-up emails */}
      {step === 2 && <div className="panel panel-pad"><FollowUpEditor value={followUps} onChange={setFollowUps} templates={templates} /></div>}

      {/* Step 4 — summary, sender choice and the Generate button */}
      {step === 3 && (
        <div className="stack">
          <div className="panel panel-pad">
            <h2 style={{ marginBottom: 12 }}>Ready to prepare drafts</h2>
            <dl className="kv">
              <dt>Campaign</dt><dd>{name || "Untitled campaign"}</dd>
              <dt>Recipients</dt><dd>{selected.size - excluded.length}</dd>
              <dt>Subject</dt><dd>{renderTemplate(message.subject, config.fixedValues).output}</dd>
              <dt>Style</dt><dd>{config.exact ? "Sent exactly as written (no AI changes)" : config.mode === "basic" ? "Basic (merge fields only)" : `${config.tone}, up to ${config.maxWords} words`}</dd>
              <dt>Follow-ups</dt><dd>{followUps.enabled && followUps.steps.length ? `${followUps.steps.length} step(s), ${followUps.stopOnReply ? "stop on reply" : "do not stop on reply"}` : "None"}</dd>
              <dt>Drafts to generate</dt><dd>{(selected.size - excluded.length) * (1 + (followUps.enabled ? followUps.steps.length : 0))}</dd>
            </dl>
          </div>
          {hasDetails && <DetailsCheck fields={detailFields} config={config} recipients={chosen} approved={detailsApproved} onApproved={setDetailsApproved} />}
          <div className="panel panel-pad">
            <SelectField label="Send from" value={senderId} onChange={(e) => setSenderId(e.target.value)} hint={<>Manage accounts in <Link to="/app/senders">Sender accounts</Link>.</>}>
              {senders.map((s) => <option key={s.id} value={s.id}>{s.displayName ? `${s.displayName} <${s.email}>` : s.email} — {s.providerLabel}</option>)}
            </SelectField>
            {sender?.isSimulated && <div style={{ marginTop: 10 }}><Callout tone="sim">This is the simulated sender: emails are stored in a local outbox and never delivered. Connect a real account to send.</Callout></div>}
          </div>
          {user?.role === "admin" && ai?.simulated && <Callout tone="sim" title="Demo mode">No AI API key is configured, so drafts are personalised by simple rules and labelled “Simulated AI”. Add a key in .env for real AI writing.</Callout>}
          <Callout tone="info">Generating drafts does <strong>not</strong> send anything. You'll review each recipient's email next and approve what should go out.</Callout>
        </div>
      )}

      <div className="row" style={{ marginTop: 20 }}>
        {step > 0 && <Button icon={<LuChevronLeft />} onClick={() => setStep(step - 1)} disabled={busy}>Back</Button>}
        <span style={{ flex: 1 }} />
        {step < 3 && <Button variant="primary" loading={busy} onClick={() => saveStep(step + 1)}>Save and continue <LuArrowRight aria-hidden /></Button>}
        {step === 3 && <Button variant="primary" icon={<LuSparkles />} loading={busy} disabled={!senderId || (hasDetails && !detailsApproved)} onClick={generate}>Generate drafts for review</Button>}
        {ai?.simulated && step === 3 && <SimulatedBadge />}
      </div>
    </>
  );
}

/**
 * First names are filled in from the email address automatically (rahul.sharma@… → Rahul).
 * Only when that is not possible (info@…, numbers-only addresses) does this ask for the
 * name. Leaving it empty is fine: those emails use a neutral greeting ("Hi there").
 */
function NameAsk({ contacts, onSaved }: { contacts: Contact[]; onSaved: (c: Contact) => void }) {
  const toast = useToast();
  const [names, setNames] = useState<Record<string, string>>({});
  if (contacts.length === 0) return null;
  const save = async (c: Contact) => {
    const first = (names[c.id] ?? "").trim();
    if (!first) return;
    try {
      const saved = await api.put<Contact>(`/api/contacts/${c.id}`, {
        email: c.email, first_name: first, last_name: c.lastName, company: c.company, job_title: c.jobTitle, industry: c.industry,
        website: c.website, notes: c.notes, custom_fields: c.customFields, tags: c.tags,
      });
      onSaved(saved);
    } catch (e) { toast(errorMessage(e), "err"); }
  };
  return (
    <Callout tone="info" title={contacts.length === 1 ? "What's their first name?" : "What are their first names?"}>
      <p className="small" style={{ marginTop: 2 }}>We couldn't tell from these addresses. Optional — without a name the email starts with "Hi there".</p>
      <div className="name-ask">
        {contacts.map((c) => (
          <div key={c.id} style={{ display: "contents" }}>
            <span className="small">{c.email}</span>
            <input className="input" aria-label={`First name for ${c.email}`} placeholder="First name" value={names[c.id] ?? ""}
              onChange={(e) => setNames({ ...names, [c.id]: e.target.value })} onBlur={() => save(c)} onKeyDown={(e) => { if (e.key === "Enter") void save(c); }} />
          </div>
        ))}
      </div>
    </Callout>
  );
}
