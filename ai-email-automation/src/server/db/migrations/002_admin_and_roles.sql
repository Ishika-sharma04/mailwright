-- =============================================================================
-- 002_admin_and_roles.sql
--
-- Adds what the ADMIN DASHBOARD needs:
--   * users.role          'user' or 'admin'. Admins can open /app/admin.
--   * users.disabled_at   set when an admin disables an account (cannot sign in).
--   * users.last_login_at powers the "active users" numbers.
--   * system_kv           tiny key/value table; the worker writes a heartbeat here
--                         so the dashboard can show whether sending is running.
--
-- Existing databases: the OLDEST account becomes the admin, so whoever set the
-- app up keeps control. New installs follow the rules in auth.service.ts
-- (ADMIN_EMAILS env var, or the very first account when ADMIN_EMAILS is empty).
-- =============================================================================

ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'));
ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE users ADD COLUMN last_login_at TEXT;

UPDATE users SET role = 'admin'
 WHERE id = (SELECT id FROM users ORDER BY created_at LIMIT 1);

CREATE INDEX idx_users_created ON users(created_at);
CREATE INDEX idx_users_last_login ON users(last_login_at);
CREATE INDEX idx_jobs_sent_at ON email_jobs(status, sent_at);

CREATE TABLE system_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
