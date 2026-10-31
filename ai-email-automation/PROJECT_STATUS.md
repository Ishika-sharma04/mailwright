# Project status

_Last updated: 31 October 2026_

## Completed

- **Contacts:** manual add/edit/delete, paste addresses, CSV import with column mapping, row-by-row validation (invalid, duplicate-in-file, already-exists, missing name/company), inline fixes and re-check, update-or-skip existing, saved import reports, tags, lists, search, filters (status, suppressed, missing data), bulk tag/list/delete, CSV export (formula-safe), suppression & unsubscribe status, labelled demo contacts.
- **Templates:** 12 built-in templates across all requested categories; search, category filter, preview, create, edit, duplicate, delete, AI generation, save campaign as template; placeholder validation (syntax errors block, unknown fields warn).
- **Composer:** subject/body, merge-field insertion at cursor, fallbacks (`{{first_name|there}}`), AI rewrite/shorten/expand/tone/grammar, subject suggestions, undo/redo, preview for the first recipient, live validation. Plain text authoring with safe HTML generation.
- **AI:** provider-independent engine; simulated engine (offline, labelled); Anthropic and OpenAI adapters with JSON-schema validation, one retry, clear errors; field allow-list (no email addresses sent); prompt-injection defences; natural-language brief → editable settings; basic / AI / research modes.
- **Review:** recipient-by-recipient navigator, letter preview, compare with original, personalisation summary, quality issues, approve / unapprove / edit / regenerate (with instruction) / skip / include again / previous version, bulk approve (passing only), approval counts, campaign approval with re-validation.
- **Campaigns:** server-side state machine, wizard saved per step, generation progress, details page with per-message status, pause / resume / cancel / cancel selected messages / retry, duplicate, delete, activity log, simulated outbox viewer.
- **Scheduling & queue:** durable DB queue, embedded or standalone worker, send now or at a time, time zone, sending days and hours, delay between messages, per-campaign daily cap, per-sender daily limit, exponential backoff, retry limit, permanent-failure classification, idempotency keys, stale-lock recovery without duplicates, last-moment suppression/approval checks.
- **Follow-ups:** up to 5 steps with delays, personalised and approved like the first email, stop on reply / unsubscribe / suppression / bounce / cancel, held when replies cannot be checked, simulated replies for testing.
- **Senders:** simulated sender, Gmail & Microsoft OAuth (PKCE, verified before "connected", encrypted tokens), Resend via server-side key, daily limits, default sender, disconnect.
- **Analytics:** totals, real vs simulated sends, failures, unknown outcomes, replies, unsubscribes, provider-reported delivery events (or "not reported"), sends per day chart, campaign completion, date ranges and campaign filter; open/click tracking deliberately off with explanation.
- **Security:** sessions, scrypt, CSRF header, CSP and headers, per-user scoping everywhere, rate limits, Zod validation, size limits, signed webhooks, signed unsubscribe (with one-click POST), audit log, log redaction.
- **Pages:** landing, features, login, registration, privacy, terms, dashboard, contacts, contact details, templates, new campaign, review, campaign details, campaign history, follow-ups, analytics, sender accounts, integrations, settings. Responsive, light/dark.
- **Tests:** 42 unit + 57 integration + 15 Playwright browser tests (main journey, typing, admin) — all passing in the build environment.

- **Documentation:** README, `docs/CODE_GUIDE.md` (code walkthrough), `docs/ARCHITECTURE.md`, and explanatory comments throughout the client and server source.

- **Fixed (20 Oct 2026):** typing in pop-up dialogs lost every keystroke after the first (the dialog re-focused its first control on each re-render), which made pasting/typing email addresses impossible. Added a keystroke-by-keystroke regression test (`tests/e2e/typing.test.ts`).
- **Added:** "Add people by email" in campaign step 1; `TRUST_PROXY` option; README sections *Adding your own email addresses*, *Testing with real email* and *Making it live*.

- **Added (31 Oct 2026) — admin dashboard:** a single admin set by `ADMIN_EMAIL`, `/app/admin` with Overview (KPIs with period comparison, sends per day real vs simulated, sign-ups per day, review funnel, campaigns by status, top senders, recent activity), Users (search, filters, disable/enable with sign-out and campaign pause) and System health (worker heartbeat, queue backlog, DB size, integrations). Server-side 403 for non-admins, self-disable guard, audit entries. Demo data: `npm run db:seed:admin`.
- **Added — UI motion & charts:** shared SVG chart components with legends, hover tooltips and table views (colour pair checked for colour-blind readers in light and dark mode; the Analytics chart now uses them too); page/tab/dialog/toast transitions, staggered entrances, count-up KPIs, animated landing hero with a live merge-field demo; all motion off under `prefers-reduced-motion`. Fixed: on narrow screens wide tables could push the page sideways.
- **Added — going live:** `Dockerfile` (two-stage, non-root, health check), `.dockerignore`, `npm run start:prod`, and `docs/GO_LIVE.md` (Render, Railway, VPS + Caddy, backups, launch checklist). Preview video and screenshots in `docs/preview/`.

- **Changed (31 Oct 2026, evening):**
  - **One admin only:** `ADMIN_EMAIL` (single address) replaces `ADMIN_EMAILS`; the role is computed from it on every request; "Make admin" removed; no "first account becomes admin".
  - **Gmail with a 16-letter app password:** new `smtp` sender type with a built-in SMTP client (TLS 465 / STARTTLS 587, AUTH PLAIN/LOGIN, certificate checks, dot-stuffing). The app password is verified by logging in before it is saved, stored encrypted, never returned. Presets for Gmail, Yahoo, Zoho, iCloud; custom server for other domains. Migration 003 rebuilds `sender_accounts` (adds `smtp`, `smtp_host`, `smtp_port`).
  - **AI buttons fixed:** without a key, "Basic AI" now visibly fixes grammar/apostrophes/capitals, turns "hi anurag its…" into a proper greeting, and applies tone (greeting, opening line, sign-off, contractions). Added Google Gemini and OpenAI-compatible servers (Groq/OpenRouter/Ollama); the admin can paste an AI key in Admin → System health (tested before saving, stored encrypted).
  - **Simpler for users:** "Personalise" buttons with plain names (+ First name, + Company…) instead of `{{codes}}`; empty message box with a hint instead of pre-filled placeholders; technical setup text and the Integrations page are admin-only; shorter Settings wording; new accounts get the browser's time zone.
  - Tests: 43 unit + 67 integration + 16 browser tests passing.

## Known issues / limitations

- **App-password sending not tried against real Gmail:** the SMTP client passes tests against a local test mail server, but the build environment had no internet, so smtp.gmail.com itself was never contacted. Do one test send to yourself first. App-password senders cannot detect replies yet (follow-ups that stop on reply are held for them).
- **Hosting may block mail ports:** Render free web services and Railway below Pro block outgoing SMTP (see docs/GO_LIVE.md).
- **Real integrations unverified:** Gemini, Anthropic, OpenAI, Gmail OAuth, Microsoft Graph and Resend adapters are implemented to the documented APIs but could not be called live (no credentials/network in the build environment). Mock mode is fully tested.
- **Stack deviation:** built without npm-registry access, so SQLite/`node:sqlite`, a custom router and hand-written CSS stand in for PostgreSQL/Prisma, Next.js and Tailwind/shadcn. See README → Technology choices.
- **No lockfile in the archive:** `package-lock.json` could not be generated offline; `npm install` creates it on first install.
- **Client type check:** `npm run typecheck` needs `@types/react` (installed by `npm install`). In the build environment only the server/shared/tests type check (`npm run typecheck:server`) could be run, and it passes; the client was verified by bundling and the end-to-end test.
- Generation runs in the web process; if the server stops mid-generation the campaign is marked failed and can be regenerated.
- Rate limiting is in-memory (single process).
- Reply detection for Gmail/Graph treats any later message from the recipient as a reply (conservative).
- Webhook payloads use a provider-neutral format; provider-specific payloads need a small mapping relay.
- No ESLint config (no lint plugins were available offline).
- **Dockerfile not built here:** no Docker daemon in the build environment. The image steps were written for this project but the first real build should be treated as a test (see docs/GO_LIVE.md → *If the Docker build fails*). Hosting steps for Render/Railway follow their current docs but were not executed.
- Admin charts are computed on request; fine for thousands of users, would need pre-aggregation for very large installs.

## Next steps

0. Reply detection for app-password senders via IMAP (Gmail app passwords also work for IMAP), so follow-ups can stop on replies.

1. Run against real credentials: verify OAuth flows and sending for Gmail and Microsoft, and AI generation with a real model.
2. Add provider-specific webhook mappers (Resend/SES/Postmark formats).
3. Optional PostgreSQL adapter (see docs/ARCHITECTURE.md) for multi-worker deployments.
4. Move draft generation into the job queue for full durability.
5. Add ESLint + Prettier configuration and run them in CI.
