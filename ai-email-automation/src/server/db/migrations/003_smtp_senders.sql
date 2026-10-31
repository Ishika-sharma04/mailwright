-- 003_smtp_senders.sql — allow sending through an SMTP server with an app password
-- (e.g. Gmail's 16-character app password).
--
-- WHY A TABLE REBUILD: the provider list is a CHECK constraint, and SQLite cannot
-- change a CHECK in place. We follow SQLite's documented recipe: create the new
-- table, copy every row, drop the old one, rename. (Foreign keys are switched off
-- around migrations in database.ts, and checked before commit.)
--
-- NEW COLUMNS
--   smtp_host / smtp_port : the mail server, e.g. smtp.gmail.com / 465.
--   The app password itself is stored ENCRYPTED (AES-256-GCM with APP_SECRET) in
--   access_token_enc, exactly like OAuth tokens, and is never sent back to the browser.
--   It is NOT the user's Google account password: an app password only allows mail
--   access and can be revoked at any time from the Google account.

CREATE TABLE sender_accounts_new (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL CHECK (provider IN ('mock','gmail','microsoft','resend','smtp')),
  email              TEXT NOT NULL,
  display_name       TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL CHECK (status IN ('connected','error','disconnected')),
  capabilities       TEXT NOT NULL DEFAULT '[]',
  access_token_enc   TEXT,
  refresh_token_enc  TEXT,
  token_expires_at   TEXT,
  daily_limit        INTEGER NOT NULL DEFAULT 100,
  is_default         INTEGER NOT NULL DEFAULT 0,
  last_error         TEXT,
  verified_at        TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  smtp_host          TEXT,
  smtp_port          INTEGER,
  UNIQUE (user_id, provider, email)
);

INSERT INTO sender_accounts_new
  (id, user_id, provider, email, display_name, status, capabilities, access_token_enc, refresh_token_enc,
   token_expires_at, daily_limit, is_default, last_error, verified_at, created_at, updated_at)
SELECT id, user_id, provider, email, display_name, status, capabilities, access_token_enc, refresh_token_enc,
       token_expires_at, daily_limit, is_default, last_error, verified_at, created_at, updated_at
  FROM sender_accounts;

DROP TABLE sender_accounts;
ALTER TABLE sender_accounts_new RENAME TO sender_accounts;
