# Architecture

For a beginner-friendly, step-by-step tour of the code, read [CODE_GUIDE.md](CODE_GUIDE.md) first.

This document explains how the pieces fit together, why key decisions were made, and where to look when changing something.

## 1. Request flow

```
Browser (React SPA, src/client)
   │  fetch() with session cookie + X-Requested-With: fetch
   ▼
server/app.ts ── security headers ─ CSRF check ─┬─ /api/webhooks/* (raw body, HMAC verified)
                                                ├─ Router (/api/*) ── resolve session ── auth gate ── rate limit
                                                │      └─ route handler → ctx.parse(ZodSchema) → service(userId, …)
                                                ├─ /u/:token  (public unsubscribe page)
                                                └─ static files (dist/, public/) → index.html fallback
```

Route handlers are thin: they validate input and call a **service** with the signed-in user's id. Services contain all business rules and all SQL. They never trust an id or a flag from the browser — every lookup includes `user_id = ?` (directly or through the parent campaign).

## 2. Modules

| Module | Responsibility | Key files |
| --- | --- | --- |
| auth | registration, login, sessions, password change | `modules/auth/*`, `auth/session.ts`, `auth/password.ts` |
| contacts | CRUD, tags, lists, search/filter, export, CSV/paste import | `contacts.service.ts`, `import.service.ts` |
| templates | system + user templates, placeholder validation | `templates.service.ts`, `default-templates.ts` |
| campaigns | campaign records & state machine, generation, review/approval, queueing | `campaigns.service.ts`, `drafts.ts`, `generation.service.ts`, `review.service.ts`, `sending.service.ts`, `quality.ts` |
| queue | durable worker, sending windows, backoff | `queue/worker.ts`, `send-window.ts`, `backoff.ts` |
| automation | follow-up workflows, reply detection | `automation/followups.service.ts` |
| senders | sender accounts, OAuth persistence | `senders/*`, `email/oauth.ts` |
| suppression | suppression list, signed unsubscribe | `suppression/suppression.service.ts` |
| analytics | metrics from records | `analytics/analytics.service.ts` |
| webhooks | signed delivery events | `webhooks/webhooks.service.ts` |
| audit | append-only audit log | `audit/audit.service.ts` |
| ai | provider-independent AI layer | `ai/engine.ts`, `mock-engine.ts`, `llm-engine.ts`, `schemas.ts` |
| email | provider interface + adapters | `email/provider.ts`, `mock-provider.ts`, `real-providers.ts` |

## 3. Database

SQLite via `node:sqlite`, foreign keys ON, WAL mode, migrations in `src/server/db/migrations/*.sql` applied in order at startup (tracked in `schema_migrations`).

```
users ─┬─< auth_accounts            (credentials: scrypt hash)
       ├─< sessions                 (sha256(token))
       ├── user_settings            (footer, postal address, defaults)
       ├─< contacts ─┬─< contact_tags >── tags
       │             └─< contact_list_members >── contact_lists
       ├─< suppressions             (unique per user+address)
       ├─< import_batches           (full error report as JSON)
       ├─< templates                (user_id NULL = built-in)
       ├─< sender_accounts          (encrypted tokens)
       └─< campaigns ─┬─< campaign_recipients >── contacts
                      │        └─< email_drafts (versions; one is_current per recipient+step)
                      │                 └─< email_jobs (the queue; idempotency_key UNIQUE)
                      ├── automation_workflows ─< automation_steps
                      ├─< delivery_events, reply_events, reply_checks
audit_logs, oauth_states, mock_outbox, mock_inbox
```

Deletion: children that cannot exist alone cascade (a campaign's drafts and jobs). History that should outlive its parent uses `SET NULL` (delivery events, audit logs). A partial unique index guarantees exactly one current draft per recipient and step.

### Moving to PostgreSQL
1. Replace `db/database.ts` with a `pg` (or Prisma) implementation of `one`, `many`, `exec`, `tx` — the rest of the code only uses these four functions. Make them async and add `await` at call sites (TypeScript will list them).
2. Translate the migration: `TEXT` timestamps → `timestamptz`, `INTEGER` booleans → `boolean`, JSON text → `jsonb`, `INSERT OR IGNORE` → `ON CONFLICT DO NOTHING`, `group_concat` → `string_agg`, `lower(hex(randomblob(16)))` → `gen_random_uuid()`.
3. In `claimNextJob`, use `SELECT … FOR UPDATE SKIP LOCKED` instead of `BEGIN IMMEDIATE` so several workers can claim in parallel.

## 4. Campaign lifecycle

Defined once in `src/shared/campaign-status.ts`:

```
draft → generating → awaiting_review ⇄ approved → scheduled/queued → sending → completed
          └→ failed → draft            ↑ edits send it back     ↕ paused     (cancel from most states)
```

`transition()` checks the table and updates with `WHERE status = <expected>`, so concurrent requests cannot both win. There is no endpoint that accepts a raw status.

## 5. Generation & AI

`drafts.buildDraft()` for one recipient and step:

1. `renderTemplate()` fills merge fields → the **original** (kept for comparison).
2. Build the AI input with only the allowed fields (never the email address); notes only in research mode.
3. `engine.personalize()` → JSON validated by Zod (retry once on invalid output).
4. Fill any placeholders the model kept; run `checkDraft()`; store as a new version.
5. On AI failure: store the original with an `ai_failed` warning — the user always sees what happened.

**Prompt-injection defence:** system rules state that `<recipient_data>`, `<research_notes>` and `<user_text>` are data; `neutralise()` strips tag-like sequences and control characters and truncates; output is validated and quality-checked; and the model has no tools — approval, queueing and sending are enforced by server code that the model cannot reach.

## 6. Queue & worker

Jobs are rows. One tick:

1. **Stale locks.** `processing` for longer than `WORKER_STALE_LOCK_MS`: if the provider honours idempotency keys (mock, Resend) → back to `queued`; otherwise → `unknown` (never re-sent automatically).
2. **Scheduled → queued** when `scheduled_at` passes.
3. **Claim.** Inside `BEGIN IMMEDIATE`: pick due jobs; if outside the window, within the minimum delay, over the campaign's daily cap, or over the sender's 24-hour limit → move `run_at` forward (persisted); else `UPDATE … SET status='processing' WHERE status='queued'`.
4. **Process.** Re-check campaign state, draft still current+approved, recipient not skipped, not suppressed/unsubscribed, sender connected; for follow-ups, check stop conditions (incl. a real mailbox check). Send with the job's idempotency key. Record the result with `WHERE status='processing' AND locked_by=<this worker>`.
5. **Outcomes.** `temporary` → exponential backoff (30 s × 2ⁿ, ±20 % jitter, ≤ 1 h, honouring Retry-After) until `max_attempts`; `permanent` → `failed` (+ suppression for bounces); `unknown` → `unknown`; `auth` → campaign paused and sender marked as errored.
6. Campaigns with no open jobs → `completed`.

**Limitation (documented):** the worker polls (default every 2 s). It is durable but not instantaneous. For many workers on PostgreSQL, see `SKIP LOCKED` above.

## 7. Follow-ups

After a successful send of step N, `scheduleNextFollowUp()` creates the step N+1 job at `sent_at + delay_days` — only if that recipient's step N+1 draft is approved. `checkStopConditions()` runs right before sending: recipient stopped/skipped, contact unsubscribed/bounced, earlier permanent failure, existing reply, then (if *stop on reply*) a live `checkReply()`; unavailable or failing checks hold the follow-up (`blocked`) or retry later — never "assume no reply". A periodic scan also records replies for analytics.

## 8. Frontend

A React SPA with a ~70-line History-API router (`client/lib/router.tsx`). Pages fetch through `lib/api.ts` and use `useAsync` for loading/error/retry states. Shared code in `src/shared` means the composer preview uses the **same** merge-field and HTML-escaping code as the server. The UI kit in `components/ui` provides accessible fields (labels + `aria-describedby`), dialogs (Esc, focus return), confirm prompts, toasts, skeletons and empty/error states.

## 9. Known trade-offs

- Generation runs inside the web process; an interrupted generation is marked `failed` at next startup (no partial work is hidden).
- Rate limits are in memory (fine for one local process).
- No open/click tracking by design.
- Reply detection via Gmail/Graph uses "any message from this address since the first send" — conservative (it may stop follow-ups for unrelated mail from the same person, never the reverse).
