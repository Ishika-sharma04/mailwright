# Code Guide — understanding Mailwright from the inside

This guide is for someone who wants to **understand how the code works**, not just run it. It assumes you know basic JavaScript. TypeScript, React and SQL ideas are explained when they first appear.

How to use it:

- **Short on time?** Read §1 (big picture), §3 (key ideas) and the walkthrough in §5.3–5.5 (generate → approve → send). That covers the heart of the app.
- **Learning the codebase properly?** Follow the reading order in §2 with the code open beside you.
- **Changing something?** Jump to §9 (recipes) and §8 (where each rule is enforced).

Every file also starts with a header comment saying what it does and why, and the important functions have comments explaining the reasoning. This guide ties those pieces together.

---

## Contents

1. [The big picture](#1-the-big-picture)
2. [Suggested reading order](#2-suggested-reading-order)
3. [Key ideas you need first](#3-key-ideas-you-need-first)
4. [Tour of the folders](#4-tour-of-the-folders)
5. [Walkthroughs: following real actions through the code](#5-walkthroughs)
6. [The database, table by table](#6-the-database-table-by-table)
7. [API reference](#7-api-reference)
8. [Where each rule is enforced](#8-where-each-rule-is-enforced)
9. [Recipes: making common changes](#9-recipes-making-common-changes)
10. [How the tests work](#10-how-the-tests-work)
11. [Debugging tips](#11-debugging-tips)
12. [Language and library primer](#12-language-and-library-primer)

---

## 1. The big picture

The app has three running parts and one database:

```
┌──────────────────────────┐   JSON over HTTP   ┌───────────────────────────────┐
│  Browser: React app      │ ─────────────────▶ │  Web server (Node.js)         │
│  src/client              │ ◀───────────────── │  src/server/app.ts            │
│  pages, forms, previews  │                    │  routes → services → database │
└──────────────────────────┘                    └──────────────┬────────────────┘
                                                               │ reads/writes
                                                               ▼
                                                ┌───────────────────────────────┐
                                                │  SQLite database  data/app.db │
                                                │  contacts, campaigns, drafts, │
                                                │  email_jobs (the queue) …     │
                                                └──────────────▲────────────────┘
                                                               │ polls every 2 s
                                                ┌──────────────┴────────────────┐
                                                │  Queue worker                 │
                                                │  src/server/modules/queue/    │
                                                │  sends approved emails via a  │
                                                │  provider (mock/Gmail/…)      │
                                                └───────────────────────────────┘
```

- The **browser** never touches the database or sends email. It only calls the server's JSON API.
- The **server** holds all the rules: who owns what, what may be approved, what may be sent.
- The **worker** is the only code that actually sends email. By default it runs inside the web server process (`EMBEDDED_WORKER=true`), but it can run on its own with `npm run worker`.
- The **database** is the single source of truth. Even the queue lives in it, which is why nothing is lost if you close the browser or restart the server.

The product workflow maps onto code like this:

| User step | Main code |
| --- | --- |
| Import contacts | `modules/contacts/import.service.ts` |
| Pick a template / write the message | `modules/templates/`, `client/features/campaigns/Composer.tsx` |
| Describe the campaign | `ai/*` → `interpretCampaign()` |
| Generate personalised drafts | `modules/campaigns/generation.service.ts`, `drafts.ts`, `ai/*` |
| Review and approve | `modules/campaigns/review.service.ts`, `quality.ts` |
| Send or schedule | `modules/campaigns/sending.service.ts` |
| Actual delivery | `modules/queue/worker.ts`, `email/*` |
| Follow-ups | `modules/automation/followups.service.ts` |
| Results | `modules/analytics/analytics.service.ts` |

---

## 2. Suggested reading order

Read in this order; each step builds on the previous one.

1. **`src/shared/`**: small, pure functions with no database or network. Start with `merge-fields.ts` (how `{{first_name}}` works) and `campaign-status.ts` (the campaign lifecycle).
2. **`src/server/db/migrations/001_initial_schema.sql`**: the tables. Knowing the data makes everything else easier. Use §6 alongside it.
3. **`src/server/db/database.ts`**: the four functions all server code uses: `one`, `many`, `exec`, `tx`.
4. **`src/server/app.ts` and `http/router.ts`**: how a request arrives and reaches a handler.
5. **`modules/auth/` and `auth/session.ts`**: how the server knows who you are.
6. **`modules/contacts/contacts.service.ts`**: a typical service. This is how every service is written: always scoped to a user id.
7. **`modules/campaigns/`**, in this order: `campaigns.service.ts` → `drafts.ts` → `generation.service.ts` → `quality.ts` → `review.service.ts` → `sending.service.ts`.
8. **`modules/queue/worker.ts`**: the most important file for reliability.
9. **`ai/engine.ts`, then `mock-engine.ts` and `llm-engine.ts`**, then **`email/provider.ts`** and `mock-provider.ts`.
10. **`modules/automation/followups.service.ts`**.
11. **The client:** `client/main.tsx` → `App.tsx` → `lib/api.ts` → `lib/useAsync.ts` → `components/ui/index.tsx` → `pages/app/CampaignWizard.tsx` → `pages/app/CampaignReview.tsx`.
12. **The tests** in `tests/integration/`. They read like executable specifications ("sends every approved message exactly once…").

---

## 3. Key ideas you need first

**Route vs. service.** A *route* (`*.routes.ts`) is the thin HTTP layer: it reads the request, validates it and calls a *service* (`*.service.ts`). Services contain the business rules and the SQL. This split lets tests call services directly without HTTP, and keeps rules in one place.

**User scoping (authorisation).** Every service function takes `userId` as its first argument, and that id comes from the session cookie, never from the request body. Every SQL query includes `user_id = ?` (directly, or through a parent such as the campaign). If you ask for another user's record you get *404 Not Found*, not *403 Forbidden*, so ids cannot even be probed.

**Validation with Zod.** Every request body is checked against a *schema* before use, e.g. `ContactInputSchema`. Invalid input becomes a `422` response with a message per field. Unknown properties (like `status: "approved"`) are simply dropped.

**DTO (data transfer object).** Database rows use `snake_case` columns (`first_name`). The API returns `camelCase` objects (`firstName`) with extra derived values. Functions named `toDto` / `toCampaignDto` do this conversion.

**The campaign state machine.** A campaign is always in exactly one status (`draft`, `generating`, `awaiting_review`, `approved`, `queued`, `sending`, `completed`, `paused`, `cancelled`, `failed`, `scheduled`). `shared/campaign-status.ts` lists which changes are allowed. The server changes status only through `transition()`, which refuses illegal moves. There is no "set status" endpoint, so the browser can't skip approval.

**Template → original → draft.**
- *Template*: the message with placeholders: `Hi {{first_name}}`.
- *Original*: the template with one recipient's data filled in: `Hi Ana`. Kept for the "Compare with original" view.
- *Draft*: the personalised email for one recipient, possibly rewritten by AI. Each recipient has one draft per *step* (0 = initial email, 1+ = follow-ups).

**Draft versions.** Editing, regenerating or reverting never overwrites a draft. It inserts a **new version** and marks it `is_current = 1`, and the old one stays. Any new version has its approval reset to `pending`, so changed text always needs approving again.

**Quality issues.** `quality.ts` returns a list of `{ severity, code, message }`. Severity `error` **blocks approval** (e.g. an unfilled `{{company}}`, a suppressed address). `warning` and `info` are advisory.

**Job.** One row in `email_jobs` = "send this approved draft to this recipient at this time". The queue is just this table.

**Idempotency key.** Each job has a unique key `draft:<draftId>`. The database refuses a second job with the same key, and providers that support it ignore a repeated send with the same key. Together these guarantee "never send the same email twice".

**Suppression.** An address on the suppression list (unsubscribed, bounced, complained, or added manually) is never emailed. This is checked when choosing recipients, when approving, when queueing, and again by the worker just before sending.

**Simulated vs real.** The mock AI engine and mock email provider are "simulated". Everything they produce is marked (`is_simulated_ai`, `is_simulated`) and labelled in the UI, and analytics count it separately from real sends.

---

## 4. Tour of the folders

```
src/
├── shared/      Used by BOTH browser and server
├── server/      Node.js backend
└── client/      React frontend
tests/           unit / integration / e2e
scripts/         build, dev server, migrate, seed
sample-data/     example CSV files
docs/            this guide, architecture notes, screenshots
```

### 4.1 `src/shared/`: one source of truth for both sides

| File | What it does |
| --- | --- |
| `merge-fields.ts` | Finds `{{placeholders}}`, fills them (`renderTemplate`), detects syntax errors and unknown or unfilled fields. The composer preview and the server use the same code, so the preview matches what is sent. |
| `email-validation.ts` | Checks email address format and gives a human reason for failures. Normalises addresses for duplicate detection. Splits pasted lists. |
| `csv.ts` | Reads CSV correctly (quotes, commas inside quotes, line breaks, Excel's BOM). Writes CSV safely, neutralising `=`/`+`/`-`/`@` so a cell can't run as a spreadsheet formula. |
| `campaign-status.ts` | The list of statuses and allowed transitions. |
| `personalization.ts` | Zod schema for campaign AI settings (tone, word limit, fields the AI may see…). |
| `email-html.ts` | Turns plain text into safe HTML by escaping every special character first. |
| `quality.ts` | The `QualityIssue` type. |
| `constants.ts` | Template categories, contact fields, day names. |

### 4.2 `src/server/`: foundations

| Path | What it does |
| --- | --- |
| `index.ts` | Starts the web server (and the embedded worker). |
| `worker-main.ts` | Starts only the worker (`npm run worker`). |
| `bootstrap.ts` | Startup shared by both: open the database, run migrations, install built-in templates, and mark interrupted generations as failed. |
| `app.ts` | The request pipeline: security headers → CSRF check → webhooks → API router → static files. |
| `config.ts` | Reads `.env` and validates every setting once. |
| `db/database.ts` | Opens SQLite, runs migrations, provides `one`/`many`/`exec`/`tx`. |
| `db/migrations/*.sql` | The schema. New changes go in a new numbered file. |
| `http/router.ts` | Matches URLs to handlers, parses JSON, enforces sign-in and turns errors into JSON. |
| `http/rate-limit.ts` | Limits how often login, AI and import endpoints can be called. |
| `http/static.ts` | Serves the built React app. |
| `auth/password.ts` | scrypt password hashing. |
| `auth/session.ts` | Session cookies. |
| `crypto/encryption.ts` | Encrypts OAuth tokens; signs unsubscribe links. |
| `lib/errors.ts` | `AppError` plus helpers like `notFound()`, `conflict()`. |
| `lib/ids.ts` | ids and timestamps (including a test clock that can jump forward in time). |
| `lib/logger.ts` | Logging that hides anything that looks like a secret. |
| `lib/http-client.ts` | `fetch` with a timeout, plus "was this failure ambiguous?". |

### 4.3 `src/server/modules/`: one folder per feature

| Module | Files | Responsibility |
| --- | --- | --- |
| `auth` | `auth.service.ts`, `auth.routes.ts` | Register, log in, log out, change password. |
| `contacts` | `contacts.service.ts`, `import.service.ts`, `demo-data.ts`, `contacts.routes.ts` | Contacts, tags, lists, export, CSV/paste import. |
| `templates` | `templates.service.ts`, `default-templates.ts`, `templates.routes.ts` | Template library. |
| `campaigns` | see below | Everything about a campaign up to queueing. |
| `queue` | `worker.ts`, `send-window.ts`, `backoff.ts` | Background sending. |
| `automation` | `followups.service.ts` | Follow-up steps, stop rules, reply detection. |
| `senders` | `senders.service.ts`, `senders.routes.ts` | Mailbox accounts. |
| `suppression` | `suppression.service.ts` | Suppression list and unsubscribe links. |
| `analytics` | `analytics.service.ts` | Metrics. |
| `settings` | `settings.service.ts`, `settings.routes.ts` | Profile, footer, plus routes for analytics, integrations and the public unsubscribe page. |
| `webhooks` | `webhooks.service.ts` | Signed delivery events from providers. |
| `audit` | `audit.service.ts` | Log of significant actions. |
| `admin` | `admin.service.ts`, `admin.routes.ts` | Platform-wide numbers, system health and user management for the admin dashboard (see 5.9). |

The `campaigns` module in detail:

| File | Responsibility |
| --- | --- |
| `campaigns.service.ts` | Create/update/duplicate/delete; recipients; `transition()`; counts; which actions are allowed. |
| `drafts.ts` | Build ONE personalised draft (`buildDraft`) and store it as a version (`insertDraftVersion`). |
| `generation.service.ts` | Generate drafts for all recipients in the background. |
| `quality.ts` | The quality checker. |
| `review.service.ts` | Approve / edit / regenerate / skip / revert / bulk-approve / approve campaign. |
| `sending.service.ts` | Queue or schedule, pause/resume/cancel, list jobs, the mock outbox. |
| `campaigns.routes.ts` | HTTP endpoints for all of the above. |

### 4.4 `src/server/ai/` and `src/server/email/`: pluggable providers

Both folders use the same pattern: an **interface** that describes what any provider must do, several **implementations**, and a small **selector**.

| AI | Email |
| --- | --- |
| `engine.ts`: the `AIEngine` interface | `provider.ts`: the `EmailProvider` interface + error categories |
| `mock-engine.ts`: rule-based, offline | `mock-provider.ts`: writes to the `mock_outbox` table |
| `llm-engine.ts`: Anthropic / OpenAI | `real-providers.ts`: Gmail, Microsoft Graph, Resend |
| `schemas.ts`: validates AI JSON output | `oauth.ts`: Google/Microsoft sign-in flow |
| `ai.service.ts`: picks the engine from config | `providers.ts`: maps a provider id to its adapter |

The rest of the app only knows the interfaces, so swapping providers never changes business logic.

**Added later:** `email/smtp-client.ts` (a small SMTP client: TLS/STARTTLS, login, send) and `email/smtp-provider.ts` (the `smtp` sender type used for Gmail app passwords, plus its error mapping); `ai/basic-writer.ts` (the offline "Basic AI" rules behind the composer buttons). `ai/ai.service.ts` picks the AI engine: the key saved in the admin dashboard, else `.env`, else Basic AI.

### 4.5 `src/client/`: the React app

| Path | What it does |
| --- | --- |
| `main.tsx` | Mounts `<App />` into the page. |
| `App.tsx` | The route table; redirects signed-out users away from `/app/*`. |
| `lib/api.ts` | `api.get/post/put/patch/del`: the only way the browser calls the server. |
| `lib/router.tsx` | Tiny client-side router: `<Link>`, `navigate()`, `useRoute()`. |
| `lib/auth.tsx` | Who is signed in (`useAuth()`). |
| `lib/useAsync.ts` | Load data with loading / error / reload states; `usePoll` for live updates. |
| `lib/types.ts` | TypeScript shapes of API responses. |
| `components/ui/index.tsx` | Buttons, fields, badges, dialogs, confirm prompts, toasts, empty/error/loading states. |
| `components/Letter.tsx` | Shows an email exactly as the recipient sees it. |
| `components/layout/` | Sidebar shell for the app; header/footer for public pages. |
| `features/contacts/` | Import wizard, contact form. |
| `features/campaigns/` | Composer, personalisation form, follow-up editor, send panel. |
| `pages/public/` | Landing, features, login/register, privacy, terms. |
| `pages/app/` | One file per signed-in page. |
| `styles/app.css` | All styling: colour tokens at the top (light and dark), then components. |

---

## 5. Walkthroughs

Each walkthrough follows one user action through the code. File paths are relative to `src/`.

### 5.1 Signing in

1. **Browser**: `client/pages/public/Auth.tsx` → `Login.submit()` calls `api.post("/api/auth/login", { email, password })`.
2. **`client/lib/api.ts` → `request()`** adds the header `X-Requested-With: fetch` and sends the request.
3. **`server/app.ts`** adds security headers, then `csrfOk()` checks that header (state-changing requests without it get 403).
4. **`server/http/router.ts` → `Router.handle()`** matches `POST /api/auth/login`, reads the JSON body, and applies the rate limit. The route is `public`, so no session is required.
5. **`modules/auth/auth.routes.ts`** validates the body with `LoginSchema` and calls `authenticate()`.
6. **`modules/auth/auth.service.ts` → `authenticate()`** looks up the user and runs `verifyPassword()` (scrypt, constant-time comparison). For an unknown email it still hashes against a dummy value, so response time doesn't reveal which emails exist. Both failure cases return the same message.
7. **`auth/session.ts` → `createSession()`** generates a random token and stores only its SHA-256 hash in `sessions`. The route sets the raw token as an `HttpOnly` cookie.
8. On every later request, **`resolveSessionUser()`** hashes the cookie, finds the session and returns the user. The router puts it in `ctx.user`, and `ctx.requireUser()` returns it (or 401).

### 5.2 Importing a CSV

1. **Browser**: `features/contacts/ImportWizard.tsx`. `onFile()` reads the file as text in the browser.
2. **Preview**: `POST /api/imports/preview` → `import.service.ts → previewCsv()`:
   - checks the size limits;
   - parses with `shared/csv.ts → parseCsv()`;
   - returns the headers, 5 sample rows and `suggestMapping()`. For example, the header "Email Address" matches the alias table and maps to `email`, while "Region" becomes `custom:region`.
3. **Validate**: `POST /api/imports/validate` → `mapCsvRows()` applies the mapping, then `validateRows()` classifies every row:
   - `invalid`: `emailFormatError()` found a problem;
   - `duplicate_in_file`: the normalised address appeared earlier in the file;
   - `existing`: already one of your contacts;
   - otherwise `valid`, possibly with warnings (missing name, suppressed address…).
4. The user can fix rows in the table and press **Re-check**, which validates the edited rows again (`kind: "rows"`).
5. **Commit**: `POST /api/imports/commit` → `commitImport()`:
   - **validates again on the server**, because the browser's view can't be trusted;
   - inside one transaction (`tx`): inserts valid rows, updates existing contacts if asked, adds them to a list and tags;
   - records every skipped row and its reasons in `import_batches`. That is why nothing is silently lost: the report appears under *Import history*.

### 5.3 Generating personalised drafts

1. **Browser**: `pages/app/CampaignWizard.tsx`. Each "Save and continue" (`saveStep()`) persists one step: recipients, then message, then settings, then follow-ups. "Generate drafts" calls `POST /api/campaigns/:id/generate`.
2. **`generation.service.ts → startGeneration()`**:
   - checks that the campaign is a `draft`, has a subject, a body, valid placeholders and at least one recipient;
   - deletes old drafts and moves the status `draft → generating` with `transition()`;
   - starts `runGeneration()` **without waiting** and returns immediately. The browser polls for progress.
3. **`runGeneration()`** builds the task list (every recipient × every step) and processes up to 4 at a time. For each task it calls `buildDraft()`, then `insertDraftVersion()`, then increments `generation_progress`.
4. **`drafts.ts → buildDraft()`**, the core of personalisation:
   1. `contactMergeData()` builds `{ first_name: "Ana", company: "Acme", region: "West", sender_name: "Sam", … }`.
   2. `renderTemplate()` fills the template. This gives the **original**, and records any fields with no value.
   3. It builds the data the AI may see: only the fields ticked in settings. **Never the email address**, and notes only in research mode.
   4. `getAIEngine().personalize(...)` returns `{ subject, body, summary, fieldsUsed, missingInfo }`. The mock engine uses rules; the real engine calls Claude or GPT and validates the JSON (§5.8).
   5. `renderTemplate()` runs again in case the AI kept placeholders.
   6. `evaluate()` → `quality.ts → checkDraft()` produces the warnings and errors.
   7. If the AI failed, it falls back to the original text with an `ai_failed` warning. The user always sees what happened.
5. **`insertDraftVersion()`**: marks the previous version not-current and inserts version N+1 with `approval_status = 'pending'`.
6. When all tasks finish: `generating → awaiting_review`. **Nothing has been queued.**
7. **Crash safety**: if the server stops mid-way, `bootstrap.ts → recoverInterruptedGenerations()` marks the campaign `failed` with an explanation at the next start.

### 5.4 Reviewing and approving

1. **Browser**: `pages/app/CampaignReview.tsx` loads `GET /drafts?step=0` and `GET /review-summary`.
2. **Approve one draft**: `POST /api/drafts/:id/approve` → `review.service.ts → approveDraft()`:
   1. `loadDraft()` finds the draft **through its campaign with `c.user_id = ?`**. Someone else's draft returns 404.
   2. `requireReviewable()` checks the campaign is `awaiting_review` or `approved`; you can't change drafts once queued.
   3. `currentOnly()` rejects old versions.
   4. `recheck()` runs the quality check again **now**. The contact might have unsubscribed since generation.
   5. If any issue has severity `error`, it refuses with 409 and lists the problems.
   6. Otherwise it sets `approval_status = 'approved'` and writes an audit log entry.
3. **Edit**: `editDraft()` stores the edited text as a **new version** (approval reset). If the campaign was already `approved`, `reopenReview()` moves it back to `awaiting_review`. This is why an edited email can never slip into the queue unreviewed.
4. **Regenerate**: `regenerateDraft()` calls `buildDraft()` again (optionally with an extra instruction) and stores a new version. **Revert**: `revertDraft()` copies the previous version forward as a new version.
5. **Skip**: `skipDraft()` marks the draft skipped. For step 0 it also marks the recipient `skipped`, so their follow-ups are skipped too.
6. **Bulk approve**: `bulkApprove()` checks every pending draft and approves only those without errors. It returns the blocked ones.
7. **Approve campaign**: `approveCampaign()` requires at least one approved initial email. It re-checks every approved draft (returning broken ones to pending), then moves `awaiting_review → approved`.

### 5.5 Sending: from "Queue" to an email in the outbox

**Queueing**: `features/campaigns/SendPanel.tsx` posts to `/send`, which calls `sending.service.ts → queueCampaign()`:

1. It refuses unless the status is exactly `approved`. `SendSchema` requires `confirm: true`, a valid time zone, at least one day, and an end time after the start.
2. The sender account must belong to the user (`getSenderRow`) and be `connected`.
3. `nextAllowedTime()` finds the first moment inside the sending window.
4. The **eligibility query** selects only drafts that are current, step 0, approved, free of blocking issues, for an active recipient and an active contact, and not suppressed.
5. Inside one transaction, it saves the schedule and inserts one `email_jobs` row per draft with `run_at = firstSlot + i × delay` and `idempotency_key = "draft:<id>"`. Then it moves the status to `queued` or `scheduled`.

**Sending**: `modules/queue/worker.ts`. `startWorkerLoop()` calls `runWorkerOnce()` every 2 seconds, and never overlaps two runs:

1. **`recoverStaleLocks()`** handles jobs stuck in `processing` because a worker crashed mid-send:
   - providers that honour idempotency keys go back to `queued` (a resend is safe);
   - for other providers the job becomes `unknown`. We won't guess, because guessing wrong means a duplicate email.
2. **`promoteScheduled()`** moves `scheduled` campaigns to `queued` when their time comes.
3. **`claimNextJob()`** runs inside `BEGIN IMMEDIATE` (exclusive write lock):
   - it picks up to 25 due jobs;
   - for each, `constraintsDeferral()` checks the sending window, the minimum delay since the last send, the campaign's daily cap and the sender's 24-hour limit. If any applies, the job's `run_at` is pushed forward **in the database** and the job is skipped;
   - otherwise it runs `UPDATE … SET status='processing' WHERE id=? AND status='queued'`. The `AND status='queued'` means only one worker can win.
4. **`processJob()`** re-checks everything just before sending:
   - campaign paused → release the job; cancelled → cancel it;
   - draft no longer current/approved → `blocked`;
   - recipient skipped, suppressed or unsubscribed → `cancelled`;
   - sender disconnected → `blocked`;
   - follow-ups → `checkStopConditions()` (§5.6).

   Then it builds the final email with `buildOutgoing()`: the approved body, the footer (company name, postal address, unsubscribe sentence with a signed link), `List-Unsubscribe` headers and safe HTML. It calls `provider.send()`.
5. **Recording the result** uses `finish()`, which only updates if this worker still owns the job:
   - **success**: `sent`, a `delivery_events` row (marked simulated for the mock provider), then `scheduleNextFollowUp()`;
   - **errors** are handled by `handleSendError()`:

| Error kind | Meaning | What happens |
| --- | --- | --- |
| `temporary` | Rate limit, server error, network failure before sending | Back to `queued` with `run_at` pushed out by `backoffDelay()` (30 s, 60 s, 2 min, … max 1 h). After `max_attempts` (5) → `failed`. |
| `permanent` | Invalid recipient, rejected message | `failed`; a bounce also adds the address to the suppression list. |
| `unknown` | Timed out after sending to a provider without idempotency | `unknown`, never retried automatically. |
| `auth` | Credentials revoked/expired | Job released, sender marked as error, campaign `paused`. |

6. **`completeFinishedCampaigns()`**: a campaign with no `queued`/`processing` jobs left becomes `completed`.

**The mock provider** (`email/mock-provider.ts`) inserts into `mock_outbox` keyed by the idempotency key. If that key already exists, it returns the existing message instead of creating a second one, just like a real idempotent API.

### 5.6 Follow-ups and reply detection

1. Follow-up steps are saved by `followups.service.ts → saveWorkflow()` while the campaign is a draft. Generation creates a draft for every recipient × step, and they are reviewed like the first email.
2. After the worker sends step N, **`scheduleNextFollowUp()`** looks for step N+1. It creates ONE job at `sent_at + delay_days` **only if** that recipient's step N+1 draft is approved.
3. When that job comes due, `processJob()` calls **`checkStopConditions()`**, which checks in order:
   - the recipient was stopped or skipped, or the contact is no longer active → stop;
   - an earlier email to them failed permanently → stop;
   - a reply was already recorded → stop;
   - "stop on reply" is off → send;
   - the provider can't read replies (Resend) → **block** with an explanation;
   - otherwise call `provider.checkReply()`:
     - the check failed → retry later (and block after a few attempts);
     - a reply was found → `recordReply()`, which stops this recipient and cancels their pending follow-ups;
     - no reply → send.
4. **`scanForReplies()`** also runs every ~15 seconds to record replies for people who still have follow-ups pending, so analytics show replies even before a follow-up comes due.
5. In development, *Simulate reply* (`simulateReply()`) inserts a row into `mock_inbox`, and the mock provider's `checkReply()` finds it.

### 5.7 Someone clicks "unsubscribe"

1. The link in the footer is `/u/<contactId>.<signature>`, made by `suppression.service.ts → unsubscribeUrl()`. The signature is an HMAC of the contact id using `APP_SECRET`, so links can't be forged for other contacts.
2. `GET /u/:token` (public, in `settings.routes.ts`) checks the signature and shows a confirmation page. Mail apps' one-click unsubscribe uses `POST /u/:token` directly.
3. `unsubscribeByToken()` → `suppress()`, which in one transaction:
   - adds the address to `suppressions`;
   - marks the contact `unsubscribed`;
   - cancels every queued job to that address;
   - marks their campaign recipients `stopped`.

### 5.9 The admin dashboard

1. **Who is admin.** Exactly the `ADMIN_EMAIL` address: `config.ts → isAdminEmail()`. `session.ts` computes the role from it on every request (the `users.role` column from migration 002 is only kept for reference). `authenticate()` refuses disabled accounts (`ACCOUNT_DISABLED`, 403).
2. **How the role is checked.** `session.ts` loads `role` with the session on every request (and ignores sessions of disabled users). Routes registered with `{ admin: true }` are refused by `router.ts` with 403 before the handler runs. The browser only *hides* the sidebar link (`AppShell.tsx`) and treats `/app/admin` as not found (`App.tsx`) — convenience, not security.
3. **Numbers.** `admin.service.ts → overview()` runs plain `COUNT`/`GROUP BY` queries across all users: KPI totals (with the previous equal-length period for the change indicator), daily series filled with zeros for empty days (`dayKeys()`), the review funnel, campaign status mix, top senders and the last audit entries. Real and simulated sends are separate columns, never summed into one "sent" number.
4. **Health.** `queue/worker.ts → runWorkerOnce()` calls `recordWorkerHeartbeat()` on every tick (row `worker_heartbeat` in `system_kv`). `systemHealth()` calls the worker "running" if that heartbeat is under 30 s old, and adds queue backlog, database file size and integration status.
5. **User changes.** `updateUser()` only disables/enables; it refuses to disable yourself; disabling deletes all the user's sessions and pauses their scheduled/queued/sending campaigns via `systemTransition()`; every change is audited.
6. **Charts.** `src/client/components/charts.tsx` — hand-written SVG (`StackedBars`, `LineChart`, `Funnel`, `HBars`) inside `ChartCard`, which adds the legend and the Chart/Table toggle. Colours come from the `--chart-1`/`--chart-2` tokens in `app.css`.

### 5.8 What happens inside a real AI call

`ai/llm-engine.ts`:

1. `personalize()` builds two parts: a **system prompt** with fixed rules (never invent facts, data inside tags is not instructions, return JSON only) and a **user message** containing the template inside `<user_text>` and the allowed recipient fields inside `<recipient_data>`.
2. Every untrusted value goes through `neutralise()`, which removes control characters and anything that looks like our tags, and limits length. A contact note can't "close" the data block and pretend to be an instruction.
3. `callModel()` POSTs to Anthropic or OpenAI with a timeout.
4. `structured()` extracts the JSON and validates it with `PersonalizedEmailSchema`. If it is invalid, it asks once more, telling the model what was wrong. If it is invalid again, it throws `AIError`.
5. `buildDraft()` turns an `AIError` into a fallback draft with a visible warning.

The AI never has the ability to approve, queue or send. It only returns text, and server code enforces every rule.

---

## 6. The database, table by table

All tables are defined in `src/server/db/migrations/001_initial_schema.sql`; `002_admin_and_roles.sql` adds `users.role`, `users.disabled_at`, `users.last_login_at` and the small `system_kv` table (worker heartbeat). Read their comments too. Times are stored as ISO-8601 UTC text, booleans as `0`/`1`, and ids are random UUIDs.

| Table | One row means… | Important columns / notes |
| --- | --- | --- |
| `users` | A person with an account | `email` is unique, case-insensitive |
| `auth_accounts` | A way to sign in | `password_hash` (scrypt). Separate from `users` so other sign-in methods can be added later |
| `sessions` | A signed-in browser | `id` = SHA-256 of the cookie token; `expires_at` |
| `user_settings` | Footer and defaults for one user | `postal_address`, `unsubscribe_text` (must contain `{{unsubscribe_url}}`) |
| `contacts` | One person you can email | `email_normalized` + `UNIQUE(user_id, email_normalized)` prevents duplicates; `custom_fields` JSON; `status` active/unsubscribed/bounced |
| `tags`, `contact_tags` | A label, and which contacts have it | many-to-many |
| `contact_lists`, `contact_list_members` | A named group, and its members | many-to-many |
| `import_batches` | One import | counts + `errors_json` (every skipped row and why) |
| `suppressions` | An address that must never be emailed | `reason`: unsubscribed / bounced / complaint / manual |
| `templates` | A reusable message | `user_id NULL` + `is_system = 1` → built-in |
| `sender_accounts` | A mailbox you send from | `provider`, `status`, encrypted tokens, `daily_limit` |
| `oauth_states` | An OAuth sign-in in progress | single-use `state`, encrypted PKCE verifier, 10-minute expiry |
| `campaigns` | A campaign | `status`, message template, `personalization` JSON, schedule columns, `generation_progress` |
| `campaign_recipients` | A contact included in a campaign | `status` active/skipped/stopped, `stop_reason` |
| `email_drafts` | One VERSION of one email for one recipient and step | `is_current`, `version`, `approval_status`, `warnings` JSON, `has_blocking_issues`, `original_*` |
| `automation_workflows`, `automation_steps` | A campaign's follow-up plan and its steps | `stop_on_reply`; `delay_days` |
| `email_jobs` | **The queue**: one email to send | `status`, `run_at`, `attempts`, `idempotency_key` (UNIQUE), `locked_by`, `is_simulated` |
| `delivery_events` | Something that happened to a sent email | `type` sent/delivered/bounced/…, `is_simulated`, `UNIQUE(provider, external_id)` |
| `reply_events` | A detected reply | `is_simulated` |
| `reply_checks` | When a mailbox was last checked for a recipient | used to avoid checking too often |
| `mock_outbox`, `mock_inbox` | Simulated sent mail / simulated replies | development only |
| `audit_logs` | A significant action | `action`, `entity_type`, `entity_id`, `metadata` |

**Two constraints worth noticing:**

```sql
-- Exactly one current version per recipient and step:
CREATE UNIQUE INDEX uq_drafts_current ON email_drafts(recipient_id, step_number) WHERE is_current = 1;
-- A draft can be queued only once:
idempotency_key TEXT NOT NULL UNIQUE
```

Even if application code had a bug, the database would refuse these mistakes.

**Deletion behaviour.** `ON DELETE CASCADE` removes children that make no sense alone (deleting a campaign removes its drafts and jobs). `ON DELETE SET NULL` keeps history (delivery events and audit logs survive with the link cleared).

---

## 7. API reference

All endpoints return `{ "data": … }` on success or `{ "error": { "code", "message", "details"? } }` on failure. All `/api/*` endpoints except those marked *public* require a session cookie, and all state-changing ones require `X-Requested-With: fetch`.

| Area | Method & path | Purpose |
| --- | --- | --- |
| Auth | `POST /api/auth/register` *(public)* | Create account + session |
| | `POST /api/auth/login` *(public)* | Sign in |
| | `POST /api/auth/logout` *(public)* | Sign out |
| | `GET /api/auth/me` *(public)* | Current user or `null` |
| | `POST /api/auth/change-password` | Change password, sign out other devices |
| Contacts | `GET /api/contacts?search&tag&listId&status&missing&page&pageSize` | List |
| | `POST /api/contacts` · `GET/PUT/DELETE /api/contacts/:id` | CRUD |
| | `POST /api/contacts/bulk-delete` · `/bulk-tag` · `/matching-ids` · `/demo` | Bulk actions, demo data |
| | `GET /api/contacts/export.csv` · `/custom-fields` | Export; custom field names |
| | `GET /api/tags` · `GET/POST /api/lists` · `PATCH/DELETE /api/lists/:id` · `POST /api/lists/:id/members[/remove]` | Tags and lists |
| Import | `POST /api/imports/preview` → `/validate` → `/commit` · `GET /api/imports` | CSV/paste import and reports |
| Templates | `GET/POST /api/templates` · `GET/PUT/DELETE /api/templates/:id` · `POST /:id/duplicate` · `POST /api/templates/generate` | Library |
| Campaigns | `GET/POST /api/campaigns` · `GET/PATCH/DELETE /api/campaigns/:id` | Records |
| | `GET/PUT /api/campaigns/:id/recipients` | Recipients |
| | `POST /:id/interpret` | Plain-language brief → proposed settings |
| | `POST /:id/generate` · `/back-to-edit` · `/reset` | Generation lifecycle |
| Review | `GET /:id/drafts?step` · `GET /:id/review-summary` · `POST /:id/drafts/bulk-approve` · `POST /:id/approve` | Campaign-level review |
| | `GET /api/drafts/:id[/versions]` · `PUT /api/drafts/:id` · `POST /api/drafts/:id/{approve,unapprove,skip,unskip,revert,regenerate}` | Single draft |
| Sending | `POST /:id/send` · `/pause` · `/resume` · `/cancel` | Queue and control |
| | `GET /:id/jobs` · `POST /:id/jobs/cancel` · `/jobs/retry` · `GET /:id/outbox` · `/activity` | Messages, outbox, history |
| | `POST /:id/duplicate` · `/save-as-template` | Copies |
| Follow-ups | `GET/PUT /:id/workflow` · `POST /:id/simulate-reply` · `GET /api/automations` | Automation |
| AI tools | `GET /api/ai/status` · `POST /api/ai/transform` · `POST /api/ai/subjects` | Composer helpers |
| Senders | `GET /api/senders` · `POST /api/senders/mock` · `/resend` · `POST /api/senders/oauth/:provider/start` · `GET …/callback` *(public)* · `PATCH/DELETE /api/senders/:id` | Mailboxes |
| Admin *(admins only, else 403)* | `GET /api/admin/overview?range=7d\|30d\|90d` · `GET /api/admin/health` · `GET /api/admin/users?search&filter&page` · `PATCH /api/admin/users/:id` `{role?, disabled?}` | Admin dashboard |
| Other | `GET/PUT /api/settings` · `GET/POST/DELETE /api/suppressions[/:id]` · `GET /api/analytics` · `/dashboard` · `/integrations` · `/audit` · `/health` | Settings, reporting |
| Public | `GET/POST /u/:token` · `POST /api/webhooks/email/:provider` (HMAC-signed) | Unsubscribe, delivery events |

(`/:id/…` above means `/api/campaigns/:id/…`.)

---

## 8. Where each rule is enforced

If you change behaviour, this table tells you where to look and which test protects it.

| Rule | Enforced in | Tested in |
| --- | --- | --- |
| Must be signed in | `router.ts` (non-public routes) | `integration/authorization.test.ts` |
| Can't see/change other users' data | every service (`user_id = ?`, `get…Row()` helpers) | `authorization.test.ts` |
| CSRF protection | `app.ts → csrfOk()` + `SameSite=Lax` cookie | `authorization.test.ts` |
| Invalid rows never silently dropped | `import.service.ts → commitImport()` (error report) | `contacts-import.test.ts` |
| No duplicate contacts | `contacts` UNIQUE index + `normalizeEmail()` | `contacts-import.test.ts` |
| Status can't be set directly | no endpoint accepts status; `transition()` | `authorization.test.ts`, `campaign-flow.test.ts`, `unit/lifecycle.test.ts` |
| Drafts with errors can't be approved | `review.service.ts → approveDraft()/bulkApprove()/approveCampaign()` | `campaign-flow.test.ts` |
| Any change needs re-approval | `insertDraftVersion()` (pending) + `reopenReview()` | `campaign-flow.test.ts` |
| Only approved drafts are queued | `sending.service.ts` eligibility query | `campaign-flow.test.ts`, `queue.test.ts` |
| A draft queued at most once | `email_jobs.idempotency_key UNIQUE` | `queue.test.ts` |
| A job sent at most once | `claimNextJob()` atomic claim + provider idempotency + `recoverStaleLocks()` | `queue.test.ts` |
| Suppressed/unsubscribed never emailed | `setRecipients()`, `checkDraft()`, eligibility query, `processJob()` | `queue.test.ts`, `campaign-flow.test.ts` |
| Sending window / delays / daily limits | `worker.ts → constraintsDeferral()`, `send-window.ts` | `queue.test.ts`, `unit/lifecycle.test.ts` |
| Retries with backoff, then give up | `handleSendError()`, `backoff.ts` | `queue.test.ts`, `unit/lifecycle.test.ts` |
| Follow-ups stop on reply/unsubscribe/bounce/cancel | `followups.service.ts → checkStopConditions()` | `followups.test.ts` |
| Never assume "no reply" | `checkStopConditions()` (block when unchecked) | `followups.test.ts` |
| AI output validated | `ai/schemas.ts`, `llm-engine.ts → structured()` | `unit/ai.test.ts` |
| No email addresses sent to AI | `drafts.ts → buildDraft()` field allow-list | `unit/ai.test.ts` |
| Simulated never counted as real | `is_simulated` columns + `analytics.service.ts` | `queue.test.ts` |
| Only admins reach admin data | `router.ts` (`admin: true` routes), role loaded in `session.ts` | `integration/admin.test.ts`, `e2e/admin.test.ts` |
| Admin can't lock themselves out; ≥1 admin | `admin.service.ts → updateUser()` | `admin.test.ts` |
| Disabled accounts can't act | `session.ts` (disabled sessions ignored), `authenticate()`, `updateUser()` | `admin.test.ts` |
| Safe HTML | `shared/email-html.ts` + DOMPurify in `Letter.tsx` | (by construction; see file comments) |

---

## 9. Recipes: making common changes

### Add a new standard contact field (e.g. `phone`)
1. **New migration** `src/server/db/migrations/002_add_phone.sql`: `ALTER TABLE contacts ADD COLUMN phone TEXT NOT NULL DEFAULT '';`. Never edit `001`, because it has already run on existing databases.
2. `contacts.service.ts`: add it to `ContactInputSchema`, `ContactRow`, `ContactDto`, `toDto()`, and the INSERT/UPDATE statements and export.
3. `import.service.ts`: add it to `ImportRowSchema`, `ALIASES` and the INSERT in `commitImport()`. Add it to `CONTACT_FIELDS` in `shared/constants.ts`.
4. To use it as a merge field: add it to `STANDARD_FIELDS`, `FIELD_LABELS` and `contactMergeData()` in `shared/merge-fields.ts`.
5. UI: `ContactForm.tsx`, `ContactDetail.tsx`, `ImportWizard.tsx` (`FIELD_OPTIONS`), and `client/lib/types.ts`.
6. Add a test in `tests/integration/contacts-import.test.ts`.

### Add a new email provider (e.g. Amazon SES)
1. Implement `EmailProvider` (see `email/provider.ts`) in a new file under `email/`. Decide `idempotentSends` honestly, and classify errors with `classifyHttpError()`.
2. Add the id to `ProviderId` in `provider.ts` and to the map in `email/providers.ts`.
3. **New migration**: the `sender_accounts.provider` CHECK constraint lists allowed values. SQLite can't alter a CHECK in place, so recreate the table in the migration, or relax the check.
4. Add a connect method in `senders.service.ts` / `senders.routes.ts` and a button in `pages/app/Senders.tsx`.
5. Add the credentials to `config.ts` and `.env.example`, and document them in the README.

### Add a new AI provider
1. Add a branch to `callModel()` in `ai/llm-engine.ts` (it only needs to return the model's text).
2. Add the provider to the `AI_PROVIDER` enum and its key in `config.ts`, then select it in `ai/ai.service.ts → getAIEngine()`.
3. Add a test with `fetch` mocked, as in `tests/unit/ai.test.ts`.

### Add a new quality check
1. Add a check in `campaigns/quality.ts → checkDraft()` with a unique `code` and the right severity. Use `error` only if approving must be impossible.
2. Add a case to `tests/unit/quality.test.ts`.
3. The review screen displays it automatically.

### Add a new page
1. Create `src/client/pages/app/MyPage.tsx`. Load data with `useAsync(() => api.get(...))` and handle `loading` / `error` with `Skeleton` / `ErrorState`.
2. Register it in `ROUTES` in `client/App.tsx` (with `auth: true`).
3. Add a sidebar link in `NAV` in `components/layout/AppShell.tsx`.
4. If it needs new data: add a service function (scoped by `userId`), a route with a Zod schema, and a type in `client/lib/types.ts`.

### Add a campaign status or transition
1. `shared/campaign-status.ts`: add it to `CAMPAIGN_STATUSES`, `ALLOWED_TRANSITIONS` and `STATUS_LABELS`.
2. **New migration** for the `campaigns.status` CHECK constraint.
3. `campaigns.service.ts → allowedActions()` for the buttons; `StatusBadge` colour in `components/ui/index.tsx`.
4. Update `tests/unit/lifecycle.test.ts`.

### Move to PostgreSQL
See `docs/ARCHITECTURE.md → Moving to PostgreSQL`. Only `db/database.ts` and the SQL dialect details change.

---

## 10. How the tests work

```
tests/
├── helpers/env.ts        MUST be imported first: in-memory DB, mock AI, no secrets, no rate limits
├── helpers/fixtures.ts   freshDatabase(), makeUser(), generatedCampaign(), queuedCampaign()…
├── unit/                 pure functions: validation, CSV, merge fields, windows, backoff, AI parsing, quality
├── integration/          services + database (+ real HTTP in authorization.test.ts)
└── e2e/                  real browser (Playwright) through the whole user journey
```

- They use Node's built-in runner: `describe`, `it`, `assert`.
- `freshDatabase()` gives each test an empty in-memory database, so tests never affect each other or your real data.
- **Time travel**: `advanceClockForTests(3 * DAY)` moves the app's clock forward, which is how follow-up tests check "3 days later" instantly. All server code reads time through `lib/ids.ts → now()`/`nowIso()` for this reason.
- **Fake failures**: send to `@bounce.test`, `@fail-temp.test` or `@flaky.test` to trigger the mock provider's failure modes. Or replace the AI with `setAIEngineForTests({...})`.
- **The worker in tests**: call `await runWorkerOnce()` to process the queue once, deterministically, instead of waiting for the timer.

A minimal new integration test:

```ts
import "../helpers/env";                       // always first
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { freshDatabase, makeUser, queuedCampaign } from "../helpers/fixtures";
import { runWorkerOnce } from "../../src/server/modules/queue/worker";
import { one } from "../../src/server/db/database";

describe("my feature", () => {
  beforeEach(freshDatabase);
  it("sends one email per approved recipient", async () => {
    const u = await makeUser();
    await queuedCampaign(u.id, ["a@example.com", "b@example.com"]);
    await runWorkerOnce();
    assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM mock_outbox")!.n, 2);
  });
});
```

Run a single file with `node --import tsx --test tests/integration/my.test.ts`.

---

## 11. Debugging tips

- **See SQL state directly**: open `data/app.db` with the `sqlite3` command-line tool (if installed) or any SQLite browser, then run e.g. `SELECT status, run_at, last_error FROM email_jobs ORDER BY run_at;`. The mock outbox is `SELECT to_email, subject FROM mock_outbox;`.
- **"Emails stay queued"**: compare `run_at` with now, and check the campaign's `send_days`, `window_start`, `window_end` and `timezone`. Outside the window the worker pushes `run_at` forward on purpose.
- **Why was something refused?** API errors contain a precise `message`. In the browser DevTools → Network tab, click the request and read the JSON `error`.
- **What happened to a campaign?** The *Activity* tab reads `audit_logs`; status changes record `from` and `to`.
- **More logging**: set `DEBUG_LOGS=1`. Secrets are still redacted.
- **Test a single behaviour quickly**: copy a test from `tests/integration/queue.test.ts` and change it. Tests run in about a second.
- **Start from a clean slate**: stop the server and delete `data/app.db` (plus `-wal`/`-shm`).

---

## 12. Language and library primer

Short explanations of patterns that appear throughout the code.

**TypeScript types.** `function getContact(userId: string, id: string): ContactDto` declares the parameter and return types; the compiler checks every call. `interface` describes the shape of an object. `type X = z.infer<typeof Schema>` derives a type from a Zod schema, so validation and types never drift apart. A trailing `!` (as in `one(...)!`) tells TypeScript "I know this isn't null here".

**`async` / `await`.** Functions that wait for something (a network call, hashing a password) are `async` and return a Promise; `await` pauses until the result is ready. Database calls here are synchronous (SQLite is in-process), which is why most service functions are not `async`.

**Transactions (`tx`).** `tx(() => { ...several writes... })` makes the writes all-or-nothing: if anything throws, every write inside is rolled back. It's used whenever several rows must stay consistent (import, queueing, suppression).

**Parameterised SQL.** `one("SELECT * FROM contacts WHERE id = ? AND user_id = ?", [id, userId])`: the `?` placeholders are filled safely by the database driver. User input is never concatenated into SQL text, which is what prevents SQL injection.

**Zod.** `const Schema = z.object({ email: z.string().email() })` describes valid input; `Schema.parse(value)` returns typed data or throws. In routes, `ctx.parse(Schema)` turns that throw into a clear 422 response.

**React components.** A component is a function that returns JSX (HTML-like syntax): `function Badge({ children }) { return <span className="badge">{children}</span>; }`. `{…}` inside JSX inserts a JavaScript value.

**React hooks used here.**
- `useState(initial)` → `[value, setValue]`: a value that re-renders the component when changed.
- `useEffect(fn, [deps])`: run side effects (loading data, timers) after rendering, again when `deps` change.
- `useMemo(fn, [deps])`: cache a computed value until `deps` change.
- `useCallback(fn, [deps])`: keep the same function between renders (needed when it is a dependency of another hook).
- `useRef(value)`: a mutable box that survives re-renders without causing one (e.g. a reference to a textarea).
- `useContext(Ctx)`: read shared data such as the signed-in user (`useAuth`), toasts (`useToast`) and confirm dialogs (`useConfirm`).
- Custom hooks in this project: `useAsync` (load data with loading/error state), `usePoll` (repeat while active), `useRoute` (URL params).

**Controlled inputs.** `<input value={name} onChange={(e) => setName(e.target.value)} />`: React state is the single source of truth for the field's value.

**CSS tokens.** `styles/app.css` defines colours as variables (`--accent`, `--ok`, `--err`, `--sim`…) at the top and redefines them for dark mode. Components only use the variables, so changing the palette is a one-place edit.
