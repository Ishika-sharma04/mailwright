/**
 * admin.service.ts — Platform-wide numbers and user management for administrators.
 *
 * WHAT: Everything the admin dashboard (/app/admin) shows:
 *   - overview(): KPI totals, daily sign-ups and sends, the review funnel,
 *     campaign status mix, top senders, recent activity and system health.
 *   - listUsers() / updateUser(): search accounts, disable/enable them.
 *
 * WHO IS ADMIN: only the ADMIN_EMAIL account (config.ts → isAdminEmail). There is
 * deliberately no way to make someone else admin from inside the app.
 *
 * HOW IT DIFFERS FROM analytics.service.ts: that file answers "how are MY emails
 * doing?" and is always scoped to one user. This file looks ACROSS all users, so
 * every route that calls it is marked `admin: true` (see admin.routes.ts) and
 * the router refuses non-admins with 403 before any of this code runs.
 *
 * PRIVACY: admins see account-level facts (name, email, counts, last sign-in).
 * They do NOT see anyone's contacts, email bodies or OAuth tokens from here.
 *
 * HONESTY: like the rest of the app, simulated (mock) sends are counted
 * separately from real ones and never mixed together.
 */
import { statSync } from "node:fs";
import { z } from "zod";
import { adminEmails, config } from "../../config";
import { exec, many, one, tx } from "../../db/database";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { now, nowIso } from "../../lib/ids";
import { aiStatus } from "../../ai/ai.service";
import { audit } from "../audit/audit.service";
import { destroyAllSessionsForUser } from "../../auth/session";
import { providerOverview } from "../senders/senders.service";
import { systemTransition } from "../campaigns/campaigns.service";

export const OverviewQuery = z.object({ range: z.enum(["7d", "30d", "90d"]).default("30d") });

const DAY_MS = 24 * 3600 * 1000;
const count = (sql: string, params: (string | number)[] = []) => one<{ n: number }>(sql, params)?.n ?? 0;

/** Every calendar day (UTC) from `days` ago until today, so charts show real gaps as zeros. */
function dayKeys(days: number): string[] {
  const end = now().getTime();
  return Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

export function overview(q: z.infer<typeof OverviewQuery>) {
  const days = Number(q.range.replace("d", ""));
  const since = new Date(now().getTime() - days * DAY_MS).toISOString();
  const weekAgo = new Date(now().getTime() - 7 * DAY_MS).toISOString();
  const prevSince = new Date(now().getTime() - 2 * days * DAY_MS).toISOString();

  // ---- KPI tiles ---------------------------------------------------------
  // "Previous" values cover the equal-length period before the range, so the UI
  // can show an honest change indicator (no change shown when there is no history).
  const sentIn = (from: string, to: string, simulated: 0 | 1) =>
    count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'sent' AND is_simulated = ? AND sent_at >= ? AND sent_at < ?", [simulated, from, to]);
  const nowIsoStr = nowIso();
  const kpis = {
    users: count("SELECT COUNT(*) AS n FROM users"),
    newUsers: count("SELECT COUNT(*) AS n FROM users WHERE created_at >= ?", [since]),
    newUsersPrev: count("SELECT COUNT(*) AS n FROM users WHERE created_at >= ? AND created_at < ?", [prevSince, since]),
    activeUsers7d: count("SELECT COUNT(*) AS n FROM users WHERE last_login_at >= ? AND disabled_at IS NULL", [weekAgo]),
    disabledUsers: count("SELECT COUNT(*) AS n FROM users WHERE disabled_at IS NOT NULL"),
    admins: adminEmails().length ? count(`SELECT COUNT(*) AS n FROM users WHERE lower(email) IN (${adminEmails().map(() => "?").join(",")})`, adminEmails()) : 0,
    contacts: count("SELECT COUNT(*) AS n FROM contacts"),
    campaigns: count("SELECT COUNT(*) AS n FROM campaigns"),
    campaignsInRange: count("SELECT COUNT(*) AS n FROM campaigns WHERE created_at >= ?", [since]),
    sentReal: sentIn(since, nowIsoStr, 0),
    sentRealPrev: sentIn(prevSince, since, 0),
    sentSimulated: sentIn(since, nowIsoStr, 1),
    failed: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'failed' AND updated_at >= ?", [since]),
    unknownOutcome: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'unknown' AND updated_at >= ?", [since]),
    bouncesReal: count("SELECT COUNT(*) AS n FROM delivery_events WHERE type = 'bounced' AND is_simulated = 0 AND occurred_at >= ?", [since]),
    unsubscribes: count("SELECT COUNT(*) AS n FROM suppressions WHERE reason = 'unsubscribed' AND created_at >= ?", [since]),
    repliesReal: count("SELECT COUNT(*) AS n FROM reply_events WHERE is_simulated = 0 AND detected_at >= ?", [since]),
    repliesSimulated: count("SELECT COUNT(*) AS n FROM reply_events WHERE is_simulated = 1 AND detected_at >= ?", [since]),
  };

  // ---- Daily series (filled, oldest → newest) ------------------------------
  const keys = dayKeys(days);
  const signupRows = many<{ day: string; n: number }>(
    "SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY day",
    [since],
  );
  const sendRows = many<{ day: string; real: number; simulated: number }>(
    `SELECT substr(sent_at, 1, 10) AS day,
            SUM(CASE WHEN is_simulated = 0 THEN 1 ELSE 0 END) AS real,
            SUM(CASE WHEN is_simulated = 1 THEN 1 ELSE 0 END) AS simulated
       FROM email_jobs WHERE status = 'sent' AND sent_at >= ? GROUP BY day`,
    [since],
  );
  const signups = keys.map((day) => ({ day, count: signupRows.find((r) => r.day === day)?.n ?? 0 }));
  const sends = keys.map((day) => {
    const r = sendRows.find((x) => x.day === day);
    return { day, real: r?.real ?? 0, simulated: r?.simulated ?? 0 };
  });

  // ---- Review funnel: how many generated drafts make it to "sent" -----------
  // Initial emails (step 0) only, current versions, for campaigns created in range.
  const funnelBase = `FROM email_drafts d JOIN campaigns c ON c.id = d.campaign_id
                      WHERE d.is_current = 1 AND d.step_number = 0 AND c.created_at >= ?`;
  const funnel = [
    { stage: "Drafts generated", count: count(`SELECT COUNT(*) AS n ${funnelBase}`, [since]) },
    { stage: "Approved", count: count(`SELECT COUNT(*) AS n ${funnelBase} AND d.approval_status = 'approved'`, [since]) },
    {
      stage: "Queued",
      count: count(
        `SELECT COUNT(*) AS n FROM email_jobs j JOIN campaigns c ON c.id = j.campaign_id WHERE j.step_number = 0 AND c.created_at >= ?`,
        [since],
      ),
    },
    {
      stage: "Sent",
      count: count(
        `SELECT COUNT(*) AS n FROM email_jobs j JOIN campaigns c ON c.id = j.campaign_id WHERE j.step_number = 0 AND j.status = 'sent' AND c.created_at >= ?`,
        [since],
      ),
    },
  ];

  // ---- Campaign status mix (all time) --------------------------------------
  const campaignStatus = many<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM campaigns GROUP BY status ORDER BY n DESC").map((r) => ({
    status: r.status,
    count: r.n,
  }));

  // ---- Top senders in range ------------------------------------------------
  const topSenders = many<{ id: string; name: string; email: string; sent: number; simulated: number; campaigns: number }>(
    `SELECT u.id, u.name, u.email,
            SUM(CASE WHEN j.is_simulated = 0 THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN j.is_simulated = 1 THEN 1 ELSE 0 END) AS simulated,
            COUNT(DISTINCT j.campaign_id) AS campaigns
       FROM email_jobs j JOIN users u ON u.id = j.user_id
      WHERE j.status = 'sent' AND j.sent_at >= ?
      GROUP BY u.id ORDER BY sent + simulated DESC LIMIT 8`,
    [since],
  );

  // ---- Recent activity (audit log, all users) -------------------------------
  const recentActivity = many<{ action: string; entity_type: string; created_at: string; email: string | null; name: string | null }>(
    `SELECT a.action, a.entity_type, a.created_at, u.email, u.name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.created_at DESC LIMIT 12`,
  ).map((r) => ({ action: r.action, entityType: r.entity_type, at: r.created_at, userEmail: r.email, userName: r.name }));

  return { range: q.range, kpis, signups, sends, funnel, campaignStatus, topSenders, recentActivity, health: systemHealth() };
}

/**
 * System health: is the worker alive, is the queue backing up, how big is the
 * database, which integrations are configured. Read on every dashboard load.
 */
export function systemHealth() {
  const nowMs = now().getTime();
  const heartbeat = one<{ updated_at: string }>("SELECT updated_at FROM system_kv WHERE key = 'worker_heartbeat'");
  const oldestDue = one<{ run_at: string }>("SELECT MIN(run_at) AS run_at FROM email_jobs WHERE status = 'queued' AND run_at <= ?", [nowIso()]);
  let databaseBytes: number | null = null;
  if (config.DATABASE_PATH !== ":memory:") {
    try {
      databaseBytes = statSync(config.DATABASE_PATH).size;
    } catch {
      databaseBytes = null;
    }
  }
  const workerAgeSec = heartbeat ? Math.round((nowMs - new Date(heartbeat.updated_at).getTime()) / 1000) : null;
  return {
    // A heartbeat older than 30 s (with a 2 s poll) means the worker is not running.
    worker: workerAgeSec === null ? "never" : workerAgeSec <= 30 ? "running" : "stopped",
    workerLastSeenSec: workerAgeSec,
    queue: {
      queued: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'queued'"),
      dueNow: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'queued' AND run_at <= ?", [nowIso()]),
      processing: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'processing'"),
      blocked: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'blocked'"),
      unknown: count("SELECT COUNT(*) AS n FROM email_jobs WHERE status = 'unknown'"),
      oldestDueSec: oldestDue?.run_at ? Math.max(0, Math.round((nowMs - new Date(oldestDue.run_at).getTime()) / 1000)) : null,
    },
    databaseBytes,
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version,
    ai: aiStatus(),
    providers: providerOverview().map((p) => ({ id: p.id, label: p.label, configured: p.configured, simulated: p.simulated })),
    environment: config.NODE_ENV,
    adminEmailConfigured: config.adminEmail !== null,
  };
}

/** Called by the worker on every tick (see queue/worker.ts). */
export function recordWorkerHeartbeat(): void {
  exec(
    "INSERT INTO system_kv (key, value, updated_at) VALUES ('worker_heartbeat', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [String(process.pid), nowIso()],
  );
}

// ------------------------------------------------------------------- Users ---
export const UsersQuery = z.object({
  search: z.string().max(200).optional(),
  filter: z.enum(["all", "disabled", "inactive"]).default("all"),
  page: z.coerce.number().int().min(1).default(1),
});

const PAGE_SIZE = 25;

export function listUsers(q: z.infer<typeof UsersQuery>) {
  const where: string[] = ["1 = 1"];
  const params: (string | number)[] = [];
  if (q.search) {
    where.push("(u.email LIKE ? OR u.name LIKE ?)");
    params.push(`%${q.search}%`, `%${q.search}%`);
  }
  if (q.filter === "disabled") where.push("u.disabled_at IS NOT NULL");
  if (q.filter === "inactive") {
    // Not signed in for 30 days (or never).
    where.push("(u.last_login_at IS NULL OR u.last_login_at < ?)");
    params.push(new Date(now().getTime() - 30 * DAY_MS).toISOString());
  }
  const sqlWhere = where.join(" AND ");
  const total = count(`SELECT COUNT(*) AS n FROM users u WHERE ${sqlWhere}`, params);
  // Counts use correlated sub-queries so one row per user comes back, already summarised.
  const adminList = adminEmails().length ? adminEmails() : [""];
  const adminPlaceholders = adminList.map(() => "?").join(",");
  const items = many<Record<string, unknown>>(
    `SELECT u.id, u.name, u.email, CASE WHEN lower(u.email) IN (${adminPlaceholders}) THEN 'admin' ELSE 'user' END AS role, u.disabled_at AS disabledAt, u.last_login_at AS lastLoginAt, u.created_at AS createdAt,
            (SELECT COUNT(*) FROM contacts c WHERE c.user_id = u.id) AS contacts,
            (SELECT COUNT(*) FROM campaigns c WHERE c.user_id = u.id) AS campaigns,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.user_id = u.id AND j.status = 'sent' AND j.is_simulated = 0) AS sentReal,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.user_id = u.id AND j.status = 'sent' AND j.is_simulated = 1) AS sentSimulated
       FROM users u WHERE ${sqlWhere}
      ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    [...adminList, ...params, PAGE_SIZE, (q.page - 1) * PAGE_SIZE],
  );
  return { items, total, page: q.page, pageSize: PAGE_SIZE };
}

export const UpdateUserSchema = z.object({ disabled: z.boolean() });

/**
 * Disable or re-enable an account.
 * Safety rules (enforced here, on the server):
 *  - the admin cannot disable themselves (no accidental lock-out);
 *  - disabling signs the user out everywhere and pauses their sending campaigns.
 */
export function updateUser(adminId: string, userId: string, patch: z.infer<typeof UpdateUserSchema>, ip?: string) {
  const target = one<{ id: string; disabled_at: string | null; email: string }>("SELECT id, disabled_at, email FROM users WHERE id = ?", [userId]);
  if (!target) throw notFound("User");
  if (userId === adminId) throw badRequest("You can't disable your own account.");

  tx(() => {
    if (patch.disabled !== undefined && patch.disabled !== Boolean(target.disabled_at)) {
      if (patch.disabled) {
        exec("UPDATE users SET disabled_at = ?, updated_at = ? WHERE id = ?", [nowIso(), nowIso(), userId]);
        destroyAllSessionsForUser(userId);
        // Stop anything that is about to send for this account.
        for (const c of many<{ id: string }>("SELECT id FROM campaigns WHERE user_id = ? AND status IN ('scheduled','queued','sending')", [userId])) {
          systemTransition(c.id, ["scheduled", "queued", "sending"], "paused", { last_error: "Paused: the account was disabled by an administrator." });
        }
        audit(adminId, "admin.user_disabled", "user", userId, { email: target.email }, ip);
      } else {
        exec("UPDATE users SET disabled_at = NULL, updated_at = ? WHERE id = ?", [nowIso(), userId]);
        audit(adminId, "admin.user_enabled", "user", userId, { email: target.email }, ip);
      }
    }
  });
  return listUsers({ search: target.email, filter: "all", page: 1 }).items[0];
}
