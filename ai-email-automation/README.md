# Mailwright — AI-personalised email campaigns you approve

Write one email, let AI prepare a personalised version for every contact, review each one, approve, then send or schedule through a durable background queue. Nothing is ever sent without your approval.

```
IMPORT CONTACTS → SELECT TEMPLATE → WRITE INSTRUCTIONS → GENERATE DRAFTS → REVIEW → APPROVE → SEND / SCHEDULE → TRACK
```

It runs entirely on your computer. With no configuration it starts in **demo mode**: a rule-based *simulated AI* and a *simulated sender* that stores messages in a local outbox. Both are labelled "Simulated" everywhere in the UI, and simulated sends are never counted as real deliveries.

---

**New to the code?** Start with [`docs/CODE_GUIDE.md`](docs/CODE_GUIDE.md): a guided tour with a reading order, step-by-step walkthroughs of each feature through the code, a table-by-table database reference, the full API list, where every rule is enforced, and recipes for common changes.

Screenshots of the running app (captured by the end-to-end test) are in [`docs/screenshots/`](docs/screenshots/), and a short screen recording of the admin dashboard is in [`docs/preview/`](docs/preview/).

**Going live?** Follow [`docs/GO_LIVE.md`](docs/GO_LIVE.md) — three simple paths (Render, Railway, your own server with Docker + Caddy) using the included `Dockerfile`.

## Contents

1. [Quick start](#quick-start)
2. [Requirements](#requirements)
3. [Commands](#commands)
4. [Configuration (.env)](#configuration)
5. [AI providers](#ai-providers)
6. [Email providers](#email-providers)
7. [Demo mode — what is simulated](#demo-mode)
8. [Adding your own email addresses](#adding-your-own-email-addresses)
9. [Testing](#testing)
10. [Testing with real email (send to yourself)](#testing-with-real-email-send-to-yourself)
11. [Admin dashboard](#admin-dashboard)
12. [Making it live](#making-it-live)
13. [Project structure](#project-structure)
14. [How it works](#how-it-works)
15. [Security](#security)
16. [Troubleshooting](#troubleshooting)
17. [Technology choices](#technology-choices)

---

## Quick start

```bash
cd ai-email-automation
npm install
cp .env.example .env        # optional — the app runs without it
npm start                   # builds the web client and starts http://localhost:3000
```

Open <http://localhost:3000>, create an account, then:

1. Add recipients: type addresses in **New campaign → Add people by email**, or use **Contacts → Add contact / Import** (paste addresses or upload a CSV). **Load demo contacts** adds sample people at `example.com`, which cannot receive mail.
2. **New campaign** → select recipients → pick a template → describe the tone → *Generate drafts for review*.
3. Step through each recipient, edit/regenerate if needed, **Approve all passing**, **Approve campaign**.
4. In *Send or schedule*, tick the confirmation and **Queue**. Watch status on the campaign page; open the *Simulated outbox* to read exactly what would have been delivered.

Optional demo account: `npm run db:seed` creates `demo@example.com` / `demo-password` with labelled demo contacts.

Want to see the **admin dashboard** with data in it? `npm run db:seed:admin` adds a demo team (24 `@example.com` accounts, 6 campaigns sent through the *simulated* sender) and an admin login `admin@example.com` / `admin-password`. To see the dashboard, put `ADMIN_EMAIL=admin@example.com` in `.env` and restart (see [Admin dashboard](#admin-dashboard)).

## Requirements

- **Node.js 22.13 or newer** (uses the built-in `node:sqlite` module). Check with `node -v`.
- npm 10+.
- No database server, Redis, or paid service is needed.
- For end-to-end tests only: Playwright's Chromium (`npx playwright install chromium`).

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies (creates `package-lock.json`). |
| `npm start` | Build the client, run migrations, start the server **and** the embedded queue worker on `PORT` (default 3000). |
| `npm run dev` | Development mode: rebuilds the client on change and restarts the server on change. |
| `npm run build` | Build the browser bundle into `dist/` only. |
| `npm run worker` | Run the queue worker as a separate process (use with `EMBEDDED_WORKER=false`). |
| `npm run db:migrate` | Create/upgrade the SQLite schema (also done automatically at startup). |
| `npm run db:seed` | Create the demo account and demo contacts. |
| `npm run db:seed:admin` | Fill a local database with a demo team so the admin dashboard has charts (simulated sends only; refuses to run when `NODE_ENV=production`). |
| `npm run start:prod` | Start the server without rebuilding the client (used by the `Dockerfile`; run `npm run build` first). |
| `npm test` | Unit + integration tests (no browser needed). |
| `npm run test:e2e` | End-to-end browser test of the full user journey (Playwright). |
| `npm run test:all` | Everything. |
| `npm run typecheck` | TypeScript check of the whole project (server, shared, client, tests). |

The database lives in `./data/app.db` (configurable). Delete that file to start fresh.

## Configuration

All settings are environment variables, read and validated (with Zod) in `src/server/config.ts`. Put them in `.env` — see `.env.example` for every option with comments. The most important:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `APP_URL` | `http://localhost:3000` | Public base URL — used for OAuth redirect URIs and unsubscribe links. |
| `APP_SECRET` | *(ephemeral)* | 32+ random chars. Encrypts stored OAuth tokens (AES-256-GCM) and signs unsubscribe links. **Set it** — otherwise a random one is used per run, so connected mailboxes must be reconnected and earlier unsubscribe links stop working after a restart. |
| `DATABASE_PATH` | `./data/app.db` | SQLite file. |
| `AI_PROVIDER` | `mock` | `mock`, `anthropic` or `openai`. |
| `EMBEDDED_WORKER` | `true` | Run the sender inside the web server. |
| `ADMIN_EMAIL` | *(empty)* | The **one** email address that is the administrator. Nobody else can ever be admin. Empty = no admin dashboard. |
| `TRUST_PROXY` | `false` | `true` only behind your own reverse proxy (Caddy, Nginx, Render, Railway). |

Secrets are only ever read on the server. The browser never receives API keys or OAuth tokens.

## AI providers

The composer's AI buttons (Rewrite, Shorten, Expand, Fix grammar, Apply tone) and draft personalisation use the active AI engine:

| Engine | Cost | What it does |
| --- | --- | --- |
| **Basic AI** (default, no key) | free, offline | Built-in rules: fixes capitals, punctuation and missing apostrophes (`its a` → `it's a`, `dont` → `don't`), splits "hi anurag its…" into a proper greeting, and sets greeting / opening line / sign-off for the chosen tone. It never invents facts. Good for tidying; it does not truly rewrite. |
| **Google Gemini** | free tier with limits | Real rewriting and personalisation. Key from <https://aistudio.google.com/apikey>. |
| OpenAI, or any OpenAI-compatible server | paid / varies | e.g. Groq or OpenRouter, or a local **Ollama** (`http://localhost:11434/v1`, free and private). |
| Anthropic Claude | paid | |

**Easiest way to switch on real AI:** sign in as the admin → **Admin dashboard → System health → AI writing** → choose the provider, paste the key → **Test and save**. The key is tested with a tiny request first, stored encrypted, and never shown again; no restart needed.

Or set it in `.env` (used when nothing is saved in the dashboard):

```env
AI_PROVIDER=gemini            # or anthropic / openai
GEMINI_API_KEY=...            # or ANTHROPIC_API_KEY / OPENAI_API_KEY
AI_MODEL=                     # optional; defaults: gemini-3.6-flash, claude-sonnet-5-5, gpt-4.1-mini
OPENAI_BASE_URL=              # optional, for OpenAI-compatible servers
```

What is sent to the AI provider: the template, your instructions, and **only the recipient fields you tick** in *Personalise → Recipient details the AI may use*. Email addresses are never sent. Contact notes are sent only in *Research-assisted* mode. Every response must be valid JSON matching a Zod schema; invalid output is retried once, then the draft falls back to your template (clearly flagged).

> The real AI adapters (Gemini, OpenAI, Claude) are implemented against the providers' public HTTP APIs but were **not exercised against the live services** in the build environment (no API keys or internet access there). The adapter logic — retries, validation, error handling, and that no email address appears in a prompt — is covered by tests with `fetch` mocked.

## Email providers

Every account starts with a **test sender** (emails go to a local test outbox, never delivered). To send for real, each user connects their own mailbox in **Sender accounts**.

### Gmail with an app password (recommended — no setup on the server)
Every user can do this themselves; nothing has to be configured in `.env`.

1. In the Google Account: **Security → 2-Step Verification** → turn it on (app passwords need it).
2. Open <https://myaccount.google.com/apppasswords>, type a name (e.g. "Mailwright") → **Create**. Google shows a 16-letter code like `abcd efgh ijkl mnop` — once.
3. In Mailwright: **Sender accounts → Connect your email** → your Gmail address + that code → **Connect**.

What happens: the server logs in to `smtp.gmail.com` (port 465, encrypted) to check the code **before** saving it, stores it encrypted with `APP_SECRET`, and never sends it back to the browser. This is **not** the Gmail password; the owner can revoke it at any time in the Google account (and it stops working if they change their Google password). Personal Gmail allows about 500 emails per day; the app's per-sender daily limit defaults to 400. Yahoo, Zoho and iCloud work the same way; for other addresses (e.g. Google Workspace on your own domain) the form asks for the mail server (`smtp.gmail.com` for Workspace) and port (465 or 587).

Limits of this method: it can't read the inbox, so **follow-ups that must stop when someone replies are held** for app-password senders (use "Continue with Google" below if you need reply detection).

> The SMTP client is tested against a local test mail server (TLS, STARTTLS, both login methods, wrong password, unknown recipient, dropped connection). It could not be tried against the real smtp.gmail.com from the build environment (no internet there), so do one test send to yourself first.

### Gmail via Apps Script — when mail ports are blocked (e.g. Render free plan)
Some hosts block outgoing mail ports 465/587 (Render's free plan has done so since September 2025), so the app password shows *Could not reach the mail server*. This route needs no Google Cloud project, card or UPI — only the Gmail account:

1. **Sender accounts → Or connect Gmail with Apps Script → Copy script.** The script already contains a secret key made for you.
2. Open <https://script.google.com> (signed in to that Gmail) → new project → paste → **Save**. Optional but recommended: **Services (+) → Gmail API → Add**, so the exact message (with `List-Unsubscribe` headers) is sent.
3. **Deploy → New deployment → Web app**, Execute as **Me**, Who has access **Anyone** → **Deploy** → allow access (on "Google hasn't verified this app": *Advanced → Go to …*, it is your own script).
4. Paste the **Web app URL** (ends in `/exec`) → **Connect**.

The server calls the script before saving, uses the Gmail address the script runs as, and stores the link and key encrypted. Emails appear in your Gmail *Sent* folder; replies are detected, so follow-up stop rules work. Limit: about **100 emails per day** for a personal Gmail (the sender's daily limit defaults to 90). If you edit the script later, use **Deploy → Manage deployments → Edit → New version** so the link stays the same. Code: [`src/shared/apps-script.ts`](src/shared/apps-script.ts) (the script) and [`src/server/email/apps-script-provider.ts`](src/server/email/apps-script-provider.ts).

### Gmail via Google sign-in (OAuth) — optional, for reply detection
### Gmail (Google Workspace / Gmail)
1. Google Cloud Console → enable the **Gmail API**.
2. Credentials → *Create OAuth client ID* → *Web application*.
3. Authorised redirect URI: `{APP_URL}/api/senders/oauth/gmail/callback` (e.g. `http://localhost:3000/api/senders/oauth/gmail/callback`).
4. Scopes requested: `gmail.send` (sending) and `gmail.readonly` (reply detection).
5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, restart, then *Continue with Google* appears in Sender accounts.

### Microsoft 365 / Outlook (Microsoft Graph)
1. Azure portal → *App registrations* → New registration.
2. Redirect URI (Web): `{APP_URL}/api/senders/oauth/microsoft/callback`.
3. API permissions (delegated): `Mail.Send`, `Mail.Read`, `User.Read`, `offline_access`.
4. Create a client secret. Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (and `MICROSOFT_TENANT` if not `common`).

### Resend (transactional email API)
1. Verify your sending domain in Resend.
2. Set `RESEND_API_KEY`, restart, and *Add Resend sender* with an address on that domain.
3. Resend cannot read your inbox, so **follow-ups that require reply detection are held** for Resend senders.

An account is only marked *Connected & verified* after the provider confirms the mailbox (OAuth + profile lookup, or an API-key check for Resend). Tokens are stored encrypted and erased on disconnect.

> Like the AI adapters, the Gmail/Microsoft/Resend adapters are written to the documented APIs but **unverified end-to-end** here (no credentials in the build environment). Their error classification and the worker's handling of every error type are tested.

### Delivery webhooks (optional)
Set `WEBHOOK_SECRET`, then have your provider (or a tiny relay) POST to `{APP_URL}/api/webhooks/email/{gmail|microsoft|resend}`:

```json
{ "events": [ { "id": "evt_123", "type": "delivered", "messageId": "<provider message id>", "occurredAt": "2026-10-18T10:00:00Z" } ] }
```

with header `X-Webhook-Signature: sha256=<hex HMAC-SHA256 of the raw body using WEBHOOK_SECRET>`. Types: `delivered`, `bounced` (address is suppressed), `complained` (address is suppressed). Events are de-duplicated by `id`.

## Demo mode

| Part | In demo mode | Labelled as |
| --- | --- | --- |
| AI | Deterministic rules (`ai/mock-engine.ts`): fills merge fields, adjusts greeting/sign-off for tone, adds one opener built **only** from supplied fields, adds your call to action, trims to the word limit, removes avoided phrases. It never invents facts. | "Simulated AI" |
| Sending | `email/mock-provider.ts` writes to the `mock_outbox` table. Nothing leaves your machine. | "Simulated" badge, separate counts in analytics |
| Replies | A local mock mailbox. Use *Simulate reply* on a sent message to test follow-up stop rules. | "Simulated reply" |
| Demo contacts | Use `example.com` (cannot receive email), tagged `demo`. | "Demo" badge |

Test addresses for the simulated sender: `anything@bounce.test` (hard bounce → suppressed), `anything@fail-temp.test` (always temporary failure → retries then fails), `anything@flaky.test` (fails once, then succeeds). See `sample-data/contacts-test-failures.csv`.

## Adding your own email addresses

There are three ways to put real addresses into the app, and all of them check the format and report bad addresses instead of dropping them:

| Where | Best for | How |
| --- | --- | --- |
| **New campaign → step 1 → Add people by email** | A few addresses, e.g. your own inbox for a test | Type or paste addresses separated by commas or new lines, then **Add and select**. They are saved as contacts and ticked as recipients. |
| **Contacts → Add contact** | One person with full details (name, company, notes, custom fields) | Fill in the form and save. |
| **Contacts → Import** | Many people | **Paste addresses**, or **Upload CSV** and map the columns. Review every row, fix mistakes inline, then import. |

Addresses on your suppression list (unsubscribed, bounced or added in Settings) can never be selected.

## Testing

```bash
npm test                 # 110 unit + integration tests, ~5 s, no browser
npx playwright install chromium   # once
npm run test:e2e         # 16 browser tests, ~35 s
```

- **Unit** (`tests/unit`): email validation, CSV parsing/export, merge fields & missing placeholders, campaign state machine, time-zone sending windows (incl. DST), exponential backoff, provider error classification, AI response validation, mock-engine no-invention rule, prompt-injection neutralisation, LLM adapter retries/errors (fetch mocked), quality checker.
- **Integration** (`tests/integration`, in-memory database): CSV import pipeline and error reports; HTTP authorisation (cross-user isolation, CSRF, cookies, webhook signatures); generation, editing/versioning, regeneration, approval rules, skip, suppression, state transitions; queue — only approved messages, exactly-once sending, unique idempotency keys, racing claims, crash recovery without duplicates, retries/backoff, retry limit, bounces, cancellation, pause/resume, last-moment suppression checks, draft-changed-after-queueing, delay and daily caps, sending windows; follow-ups — scheduling, stop on reply/unsubscribe/suppression/bounce/cancel, unapproved follow-ups never sent, held when replies cannot be checked.
- **End-to-end** (`tests/e2e/main-journey.test.ts`): register → add contact → import CSV (with invalid/duplicate rows) → template → natural-language settings → generate → preview/compare → edit → bulk approve → approve campaign → queue via mock provider → status → cancel queued messages → simulated outbox → analytics. Screenshots go to `tests/e2e/screenshots/`.
- **Typing** (`tests/e2e/typing.test.ts`): types one key at a time (as people do) into the paste box, the import review table, the new-list and template dialogs, and the wizard's *Add people by email* box, so input bugs can't hide behind tests that paste whole values.
- **Admin** (`tests/integration/admin.test.ts`, `tests/e2e/admin.test.ts`): only the `ADMIN_EMAIL` account is admin and there is no way to grant admin rights in the app; every admin endpoint returns 403 to normal users and 401 when signed out; the admin can't disable themselves; changing `ADMIN_EMAIL` takes effect on the next request; the AI key is tested before saving, stored encrypted and never returned; disabling signs the user out, blocks sign-in and pauses their campaigns; overview counts simulated sends separately (never as real); worker heartbeat; in the browser, normal users can't see the admin area, charts switch to table view, and disabling goes through a confirmation dialog.
- **App-password sending** (`tests/integration/smtp.test.ts`): runs against a local fake mail server with a test certificate — TLS and STARTTLS, AUTH PLAIN/LOGIN, refuses untrusted certificates, Gmail 16-letter check, password verified before saving and stored encrypted, real (non-simulated) sends through the worker, bounces suppressed, Gmail daily-limit retry, and *no* automatic retry when the connection drops after the message was handed over.
- **Basic AI** (`tests/e2e/typing.test.ts`): "hi anurag its a trial email…" becomes "Hi Anurag, / It's a trial email. Hope it gets delivered.", and formal tone gives "Dear Anurag" and "It is".

Tests set `AI_PROVIDER=mock`, use an in-memory database and only ever connect the mock email provider, so they cannot send real email.

## Testing with real email (send to yourself)

The simulated sender never delivers anything. To see a real email arrive, connect a real sender and send a small campaign **only to addresses you own**. Pick one option.

### Option A — Resend test mode (fastest, about 10 minutes, no domain needed)

Resend's shared test address `onboarding@resend.dev` can only deliver to **the email address you signed up to Resend with**; any other recipient is refused with a 403 error ([Resend docs](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)). That makes it a safe sandbox.

1. Create a free account at resend.com and create an API key with **Full access**. The app checks the key by listing your domains, which a "Sending access" key cannot do.
2. In `.env`: `RESEND_API_KEY=re_...` and a fixed `APP_SECRET` (32+ random characters). Restart `npm start`.
3. **Sender accounts → Resend → Add Resend sender**, From address `onboarding@resend.dev`.
4. **New campaign → Add people by email**: your Resend sign-up address. Write the message, generate, approve.
5. **Send or schedule**: choose the Resend sender, tick every day, set the window to 00:00–23:59 so it sends now, and set the delay to 0. Queue it.
6. Check your inbox (and spam). The campaign page shows the job as **sent**, without the "Simulated" badge.

Limits: Resend cannot read your inbox, so follow-ups that wait for "no reply" are held (shown as *blocked*), by design.

### Option B — your own Gmail account (also tests reply detection)

1. [Google Cloud Console](https://console.cloud.google.com/) → create a project → **APIs & Services → Library** → enable **Gmail API**.
2. **OAuth consent screen**: user type **External**, publishing status **Testing**, and add your Gmail address under **Test users**.
3. **Credentials → Create credentials → OAuth client ID → Web application**. Authorised redirect URI: `http://localhost:3000/api/senders/oauth/gmail/callback`.
4. In `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a fixed `APP_SECRET`. Restart.
5. **Sender accounts → Connect with Google**. Google warns that the app is unverified; as a test user you can continue. The account shows **Connected & verified** only after the app has read your mailbox address.
6. Send a campaign to your own address (and to a second address you own). Reply to it from that inbox. The worker checks mailboxes for replies about every 5 minutes, so within a few minutes the campaign shows **Replies detected: 1**; follow-ups always check again right before sending, so a follow-up is never sent after a reply.

Notes: in Testing mode Google expires refresh tokens after 7 days, so reconnect if sending starts to fail with an authorization error (the campaign pauses itself and says so). Gmail also applies its own daily sending limits, so keep the sender's **Daily limit** (in Sender accounts) low.

### Option C — Microsoft 365 / Outlook

Register an app in the Azure portal (**App registrations**) with redirect URI `http://localhost:3000/api/senders/oauth/microsoft/callback` and delegated permissions `Mail.Send`, `Mail.Read`, `User.Read`, `offline_access`. Create a client secret, set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (and `MICROSOFT_TENANT`), restart, then **Connect with Microsoft**. For personal Outlook.com accounts, choose an account type that includes personal Microsoft accounts and keep `MICROSOFT_TENANT=common`.

### What to check in a real test

- [ ] Set a postal address in **Settings** (otherwise each draft warns about it).
- [ ] The email arrives, the subject and body match the approved draft, and the footer has your company name, address and an unsubscribe link.
- [ ] Clicking the unsubscribe link (on the same computer, since `APP_URL` is `localhost` while testing) shows the confirmation page. After confirming, the address appears in **Settings → Suppression list**.
- [ ] The campaign and analytics count it under **Sent (real)**, not "Simulated".
- [ ] Gmail/Microsoft only: replying stops the follow-ups for that person.

## Admin dashboard

Admins get an extra **Admin → Admin dashboard** link in the sidebar (`/app/admin`) with three tabs:

| Tab | What it shows / does |
| --- | --- |
| **Overview** | KPI tiles (users, sign-ups with change vs the previous period, active users, real sends, simulated sends, failures, replies, unsubscribes), **emails sent per day** (real vs simulated, stacked), **sign-ups per day**, the **review funnel** (drafts → approved → queued → sent), **campaigns by status**, top senders and recent activity across all accounts. Range: 7 / 30 / 90 days. Every chart has hover tooltips and a **Table** view with the exact numbers. |
| **Users** | Search and filter accounts (inactive 30 days, disabled); see contacts, campaigns and sends per account; **Disable / Enable**. Disabling signs the person out everywhere, blocks sign-in and pauses their scheduled or sending campaigns; their data is kept. |
| **System health** | Whether the sending worker is running (heartbeat), queue backlog, database size, uptime, Node version, which email providers are configured — and the **AI writing** form where the admin pastes an AI key. Refreshes every 10 seconds. |

**Who is the admin?** Exactly one address: `ADMIN_EMAIL` in `.env` (e.g. `ADMIN_EMAIL=you@company.com`). The server compares the signed-in email with it on every request, so there is no "make admin" button and nobody can promote themselves. Change it by editing `.env` and restarting. Empty = no admin dashboard.

**Safety rules (enforced on the server, not just hidden in the UI):** every `/api/admin/*` route returns **403** for non-admins, and the role is re-read from the database on every request; the admin cannot disable their own account. Admins see account-level facts only — never anyone's contacts, email bodies or mailbox tokens. Simulated sends are always shown separately from real ones.

Code: `src/server/modules/admin/` (service + routes), `src/client/pages/app/Admin.tsx`, charts in `src/client/components/charts.tsx`, tests in `tests/integration/admin.test.ts` and `tests/e2e/admin.test.ts`.

## Making it live

**The simple step-by-step version is [`docs/GO_LIVE.md`](docs/GO_LIVE.md)** (Render, Railway, or your own server with the included `Dockerfile` + Caddy). The section below is the detailed reference behind it.

**1. A server, a domain and HTTPS**
- Any always-on Linux machine or VPS with **Node.js 22.13+**, a persistent disk and a domain such as `mail.yourcompany.com`.
- Put a reverse proxy with HTTPS in front of the app, e.g. Caddy (automatic certificates) or Nginx with Let's Encrypt, forwarding to the app's `PORT`.
- HTTPS matters: session cookies are marked `Secure` automatically when `APP_URL` starts with `https://`, and recipients must be able to open the unsubscribe links in your emails.

**2. Production settings (`.env` on the server)**

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` (the app then refuses to start without `APP_SECRET`) |
| `APP_URL` | `https://mail.yourcompany.com`, the public address used in links and OAuth callbacks |
| `APP_SECRET` | 32+ random characters, kept secret and never changed (changing it breaks stored tokens and old unsubscribe links) |
| `DATABASE_PATH` | A path on persistent, backed-up storage |
| `TRUST_PROXY` | `true` when behind your reverse proxy, so rate limits see real visitor addresses |
| `AI_PROVIDER` + API key | `anthropic` or `openai`, for real AI writing |
| `RESEND_API_KEY` / Google / Microsoft credentials | Your real sender(s) |
| `WEBHOOK_SECRET` | Set it if your provider will report bounces and complaints |

**3. Install and run**
```bash
npm ci                # install exact versions from package-lock.json
npm run build         # build the web client into dist/
NODE_ENV=production node --disable-warning=ExperimentalWarning --import tsx src/server/index.ts
```
Run that last command under a process manager (systemd, pm2 or similar) so it restarts on crash and on reboot. Run a **single** instance: SQLite and the in-memory rate limits assume one server process. To scale out, move to PostgreSQL first (see `docs/ARCHITECTURE.md`).

**4. Make your email trustworthy (deliverability)**
- **Use your own domain.** With Resend, add and verify your domain, then send from an address on it. The test address only reaches your own inbox.
- **Publish SPF, DKIM and DMARC DNS records** for that domain. Resend shows the exact records to add; for Google Workspace, turn on DKIM in the admin console. Without them, mail is likely to land in spam.
- Start with small daily limits (Sender accounts → Daily limit) and increase gradually.

**5. Production OAuth apps**
- **Google:** update the redirect URI to `https://<your domain>/api/senders/oauth/gmail/callback`. To let accounts other than test users connect, publish the consent screen. `gmail.send` is a *sensitive* scope (needs Google's app verification), and `gmail.readonly`, used for reply detection, is a *restricted* scope (needs restricted-scope verification, including a security assessment) ([Google's Gmail scope list](https://developers.google.com/workspace/gmail/api/auth/scopes)). If everyone sending is inside one Google Workspace organisation, an **Internal** consent screen avoids public verification.
- **Microsoft:** add the HTTPS redirect URI. Depending on the organisation's settings, an admin may need to grant consent.

**6. Bounces and complaints**
- Point your provider's delivery webhooks at `https://<your domain>/api/webhooks/email/<provider>`, signed with `WEBHOOK_SECRET`, in the format shown under [Email providers](#email-providers). A small relay may be needed to convert the provider's payload.
- Bounced and complaining addresses are then suppressed automatically.

**7. Protect the data**
- Back up the database file regularly, e.g. `sqlite3 data/app.db ".backup 'backup-$(date +%F).db'"` from a daily cron job.
- Keep `.env` out of version control and readable only by the app's user.

**8. Before the first real campaign**
- [ ] `npm test` passes on the server.
- [ ] Real sender connected, and a test send to yourself arrives in the inbox (not spam).
- [ ] Unsubscribe link works from a phone on mobile data (proves the public URL is right).
- [ ] Postal address and company name set in Settings.
- [ ] Recipients have agreed to hear from you, and you follow the anti-spam rules where you and they are (e.g. CAN-SPAM, GDPR/PECR, CASL).
- [ ] Database backups run and a restore has been tried once.

## Project structure

```
ai-email-automation/
├── src/
│   ├── shared/                 Code used by BOTH browser and server (one source of truth)
│   │   ├── merge-fields.ts       {{placeholder}} parsing, rendering, validation
│   │   ├── email-validation.ts   address syntax checks
│   │   ├── csv.ts                RFC-4180 parser/writer (+ formula-injection guard)
│   │   ├── campaign-status.ts    the campaign state machine
│   │   ├── personalization.ts    Zod schema for campaign AI settings
│   │   └── email-html.ts         safe text → HTML conversion
│   ├── server/
│   │   ├── index.ts / worker-main.ts   entry points (web server / standalone worker)
│   │   ├── app.ts                HTTP pipeline: headers → CSRF → webhooks → API → static
│   │   ├── config.ts             validated environment configuration
│   │   ├── db/                   SQLite access layer + SQL migrations
│   │   ├── http/                 router, rate limiting, static files
│   │   ├── auth/                 password hashing, sessions
│   │   ├── crypto/               token encryption, link signing
│   │   ├── ai/                   provider-independent AI layer (mock + Anthropic/OpenAI)
│   │   ├── email/                email-provider interface, mock + Gmail/Graph/Resend, OAuth
│   │   └── modules/              business logic, one folder per feature
│   │       ├── auth/  contacts/  templates/  campaigns/  queue/
│   │       ├── automation/ (follow-ups)  senders/  suppression/
│   │       └── analytics/  settings/  webhooks/  audit/
│   └── client/                 React single-page app
│       ├── App.tsx               route table + access control
│       ├── lib/                  API client, router, auth context, hooks
│       ├── components/           design-system UI kit, layout, Letter preview
│       ├── features/             larger widgets (import wizard, composer, send panel…)
│       ├── pages/public|app/     one file per page
│       └── styles/app.css        design tokens and styles (light + dark)
├── tests/ unit/ integration/ e2e/ helpers/
├── scripts/                    build, dev, migrate, seed
├── sample-data/                example CSVs (with deliberate problems)
├── docs/CODE_GUIDE.md          how the code works: reading order, walkthroughs, recipes
├── docs/ARCHITECTURE.md        design decisions and trade-offs
├── PROJECT_STATUS.md           what's done, known issues, next steps
└── .env.example
```

## How it works

A short tour; see `docs/CODE_GUIDE.md` for a step-by-step walkthrough and `docs/ARCHITECTURE.md` for design decisions.

1. **Contacts.** Imports go *preview → map columns → validate every row → commit*. The server re-validates on commit and saves an import report, so invalid rows are never silently dropped.
2. **Campaign wizard.** Saved to the server after each step. The natural-language brief is turned into a *proposed* settings object you can edit; it cannot change approval or sending rules.
3. **Generation** (`campaigns/generation.service.ts`, `drafts.ts`). For each recipient and step: render merge fields → AI personalises → fill any leftover fields → quality check → store as a versioned draft. Generation never queues anything.
4. **Review** (`campaigns/review.service.ts`). Approve, edit, regenerate, skip, revert. Any change creates a new version with approval reset. Approval re-runs the quality checker; drafts with errors cannot be approved.
5. **Queueing** (`campaigns/sending.service.ts`). Only current, approved, error-free drafts of active, non-suppressed recipients become `email_jobs`, each with a unique idempotency key.
6. **Worker** (`queue/worker.ts`). Polls the database, applies the sending window, delay, per-campaign and per-sender daily limits, atomically claims a job, re-checks approval/suppression/campaign state, sends through the provider, and records the outcome. Temporary failures back off exponentially; permanent failures and bounces are recorded (bounces suppressed); ambiguous outcomes are never auto-retried.
7. **Follow-ups** (`automation/followups.service.ts`). After step N is sent, step N+1 is queued only if its draft is approved. Before sending, the mailbox is checked for replies; if it can't be checked, the follow-up is held.
8. **Analytics** reports only recorded facts; simulated activity is separated; open/click tracking is intentionally absent.

## Security

- Server-side sessions (random 256-bit tokens; only SHA-256 hashes stored), `HttpOnly`, `SameSite=Lax`, `Secure` when `APP_URL` is https.
- scrypt password hashing; identical errors for unknown user / wrong password; rate-limited auth, AI and import endpoints.
- Every query is scoped to the signed-in user; other users' ids return 404.
- CSRF: state-changing API calls require `X-Requested-With: fetch` (plus SameSite cookies).
- Zod validation of every request body/query; JSON body size limits; CSV size/row limits.
- Strict Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, referrer policy.
- Emails are authored as plain text; HTML is generated by escaping everything first (and sanitised again with DOMPurify in previews).
- OAuth: PKCE + single-use `state`, redirect URI built only from `APP_URL`, tokens AES-256-GCM encrypted, mailbox verified before "connected".
- Signed unsubscribe links (RFC 8058 one-click supported); unsubscribes, bounces and complaints are permanent suppressions.
- Logs redact keys that look like secrets; an audit log records approvals, queueing, cancellations, imports and connections.
- Untrusted contact data is fenced and neutralised in AI prompts; the AI can only return text — it has no ability to approve, queue or send.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `SyntaxError` / `node:sqlite` not found | You need Node.js ≥ 22.13. |
| `ExperimentalWarning: SQLite` | Harmless; scripts pass `--disable-warning=ExperimentalWarning`. |
| "The web client has not been built yet" | Run `npm run build` (or `npm start`, which builds first). |
| Mailbox shows an error / old unsubscribe links invalid after restart | Set a fixed `APP_SECRET` in `.env`, then reconnect the mailbox. |
| Emails stay "queued" | Check the campaign's sending days/hours and time zone — jobs outside the window are deferred, not sent. Check the worker is running (`EMBEDDED_WORKER=true` or `npm run worker`). |
| Follow-up shows "held"/`blocked` | The sender cannot read replies (e.g. Resend) or the mailbox check failed. Use Gmail/Microsoft, or explicitly turn off "Stop when a reply is detected". |
| "Connect with Google" is disabled | Set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and restart. |
| `database is locked` | Another process holds a long write; the app waits up to 5 s. Avoid opening `app.db` in a DB browser while sending. |
| E2E: browser not found | `npx playwright install chromium`. |
| Port in use | `PORT=3001 npm start`. |
| Typing in a pop-up loses characters | Fixed: older builds moved the cursor on every keystroke. Rebuild with `npm run build` and hard-refresh the browser. |
| Resend sender: "Could not verify the Resend API key" | Use an API key with **Full access**; a "Sending access" key cannot list domains. |
| Resend job failed with 403 | You're sending from `onboarding@resend.dev` to an address other than your Resend sign-up email, or from an unverified domain. |
| Gmail sends stop after about a week while testing | Testing-mode OAuth tokens expire after 7 days: reconnect in Sender accounts, or publish/verify the app. |
| Unsubscribe links don't open for recipients | `APP_URL` is still `localhost`; set it to your public HTTPS address. |

## Technology choices

The brief recommended Next.js, Prisma/PostgreSQL, Tailwind/shadcn, Vitest and a hosted auth library. This project was built in an environment **without access to the npm registry**, where only a fixed set of packages was available. Rather than ship code that could not be run or tested, it uses equivalents that could be:

| Recommended | Used here | Why / how to migrate |
| --- | --- | --- |
| Next.js routes & server code | Node `http` + a small explicit router (`server/http/router.ts`) with modular services | Services are framework-free; they can be called from Next.js route handlers unchanged. |
| PostgreSQL + Prisma | SQLite (`node:sqlite`) + plain SQL migrations behind `db/database.ts` | Zero-setup locally. See `docs/ARCHITECTURE.md → Moving to PostgreSQL`. |
| BullMQ/Redis-style queue | Durable database-backed queue with atomic claims | Survives restarts with no extra infrastructure. |
| Tailwind + shadcn/ui | Hand-written design system (`styles/app.css`, `components/ui`) with the same token approach | Accessible, themed, no build plugin needed. |
| Auth.js etc. | Built-in scrypt + DB sessions | Small, auditable, no external service. |
| Vitest | Node's built-in test runner (`node:test`) | Same style of tests, no extra dependency. |
| Playwright | Playwright | As recommended. |

React 19, TypeScript, Zod, DOMPurify, esbuild and Lucide icons (via `react-icons/lu`) are used as recommended.
