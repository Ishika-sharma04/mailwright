-- 004_apps_script_senders.sql — allow sending from Gmail through a Google Apps
-- Script web app the user deploys in their own account (provider 'apps_script').
--
-- WHY: hosts such as Render's free plan block outgoing mail ports 465/587, so the
-- app-password (SMTP) route cannot reach smtp.gmail.com. Apps Script is reached
-- over HTTPS and needs no Google Cloud project or billing.
--
-- WHY A TABLE REBUILD: same as 003 — the provider list is a CHECK constraint,
-- which SQLite cannot change in place.
--
-- No new columns: the web-app URL and its secret key are stored together,
-- ENCRYPTED, as JSON in access_token_enc and are never sent back to the browser.

CREATE TABLE sender_accounts_new (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL CHECK (provider IN ('mock','gmail','microsoft','resend','smtp','apps_script')),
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
   token_expires_at, daily_limit, is_default, last_error, verified_at, created_at, updated_at, smtp_host, smtp_port)
SELECT id, user_id, provider, email, display_name, status, capabilities, access_token_enc, refresh_token_enc,
       token_expires_at, daily_limit, is_default, last_error, verified_at, created_at, updated_at, smtp_host, smtp_port
  FROM sender_accounts;

DROP TABLE sender_accounts;
ALTER TABLE sender_accounts_new RENAME TO sender_accounts;
