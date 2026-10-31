/**
 * analytics.service.ts — Campaign metrics computed from real records.
 *
 * HONESTY RULES:
 *  - "Sent" counts only jobs a provider ACCEPTED. Mock-provider sends are
 *    reported separately as "simulated" and never mixed into real numbers.
 *  - "Delivered", "bounced" and "complained" come only from provider-reported
 *    delivery events (webhooks / provider responses). If none were reported we
 *    say "not reported", not zero-by-assumption.
 *  - Opens and clicks are NOT tracked (no tracking pixels or link rewriting) —
 *    this is a privacy choice; the dashboard explains it instead of faking it.
 */
import { z } from "zod";
import { many, one } from "../../db/database";
import { now } from "../../lib/ids";

export const AnalyticsQuery = z.object({
  range: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
  campaignId: z.string().max(64).optional(),
});

export function getAnalytics(userId: string, q: z.infer<typeof AnalyticsQuery>) {
  const days = q.range === "all" ? 3650 : Number(q.range.replace("d", ""));
  const since = new Date(now().getTime() - days * 24 * 3600 * 1000).toISOString();
  const cFilter = q.campaignId ? " AND campaign_id = ?" : "";
  const cParam = q.campaignId ? [q.campaignId] : [];

  const n = (sql: string, params: (string | number)[]) => one<{ n: number }>(sql, params)?.n ?? 0;

  const jobs = one<Record<string, number>>(
    `SELECT
        SUM(CASE WHEN status = 'sent' AND is_simulated = 0 THEN 1 ELSE 0 END) AS sent_real,
        SUM(CASE WHEN status = 'sent' AND is_simulated = 1 THEN 1 ELSE 0 END) AS sent_simulated,
        SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) AS unknown,
        SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
        SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
       FROM email_jobs WHERE user_id = ? AND created_at >= ?${cFilter}`,
    [userId, since, ...cParam],
  ) ?? {};

  const events = many<{ type: string; is_simulated: number; n: number }>(
    `SELECT type, is_simulated, COUNT(*) AS n FROM delivery_events WHERE user_id = ? AND occurred_at >= ?${cFilter} GROUP BY type, is_simulated`,
    [userId, since, ...cParam],
  );
  const ev = (type: string, simulated: 0 | 1) => events.find((e) => e.type === type && e.is_simulated === simulated)?.n ?? 0;
  const providerEventsReported = events.some((e) => ["delivered", "bounced", "complained"].includes(e.type) && e.is_simulated === 0);

  const replies = many<{ is_simulated: number; n: number }>(
    `SELECT is_simulated, COUNT(*) AS n FROM reply_events WHERE user_id = ? AND detected_at >= ?${cFilter} GROUP BY is_simulated`,
    [userId, since, ...cParam],
  );

  const rawSeries = many<{ day: string; real: number; simulated: number }>(
    `SELECT substr(sent_at, 1, 10) AS day, SUM(CASE WHEN is_simulated = 0 THEN 1 ELSE 0 END) AS real, SUM(is_simulated) AS simulated
       FROM email_jobs WHERE user_id = ? AND status = 'sent' AND sent_at >= ?${cFilter} GROUP BY day ORDER BY day`,
    [userId, since, ...cParam],
  );

  // Fill in days with no sends so the chart shows real gaps (UTC days).
  const series = q.range === "all" ? rawSeries : fillDays(rawSeries, days);

  const campaigns = many<{ id: string; name: string; status: string; total: number; done: number; sent: number; simulated: number; failed: number }>(
    `SELECT c.id, c.name, c.status,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.campaign_id = c.id) AS total,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.campaign_id = c.id AND j.status IN ('sent','failed','cancelled','unknown','blocked')) AS done,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.campaign_id = c.id AND j.status = 'sent' AND j.is_simulated = 0) AS sent,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.campaign_id = c.id AND j.status = 'sent' AND j.is_simulated = 1) AS simulated,
            (SELECT COUNT(*) FROM email_jobs j WHERE j.campaign_id = c.id AND j.status = 'failed') AS failed
       FROM campaigns c WHERE c.user_id = ? AND c.updated_at >= ?${q.campaignId ? " AND c.id = ?" : ""} ORDER BY c.updated_at DESC LIMIT 50`,
    [userId, since, ...cParam],
  );

  return {
    range: q.range,
    totals: {
      contacts: n("SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?", [userId]),
      campaigns: n("SELECT COUNT(*) AS n FROM campaigns WHERE user_id = ?", [userId]),
      draftsGenerated: n(
        `SELECT COUNT(*) AS n FROM email_drafts d JOIN campaigns c ON c.id = d.campaign_id WHERE c.user_id = ? AND d.is_current = 1 AND d.created_at >= ?${q.campaignId ? " AND c.id = ?" : ""}`,
        [userId, since, ...cParam],
      ),
      awaitingApproval: n(
        `SELECT COUNT(*) AS n FROM email_drafts d JOIN campaigns c ON c.id = d.campaign_id
          WHERE c.user_id = ? AND d.is_current = 1 AND d.approval_status = 'pending' AND c.status IN ('awaiting_review','approved')${q.campaignId ? " AND c.id = ?" : ""}`,
        [userId, ...cParam],
      ),
      queued: jobs.queued ?? 0,
      sentReal: jobs.sent_real ?? 0,
      sentSimulated: jobs.sent_simulated ?? 0,
      failed: jobs.failed ?? 0,
      unknownOutcome: jobs.unknown ?? 0,
      blocked: jobs.blocked ?? 0,
      cancelled: jobs.cancelled ?? 0,
      unsubscribes: n("SELECT COUNT(*) AS n FROM suppressions WHERE user_id = ? AND reason = 'unsubscribed' AND created_at >= ?", [userId, since]),
    },
    providerEvents: {
      reported: providerEventsReported,
      delivered: ev("delivered", 0),
      bounced: ev("bounced", 0),
      complained: ev("complained", 0),
      simulatedBounces: ev("bounced", 1),
    },
    replies: {
      real: replies.find((r) => r.is_simulated === 0)?.n ?? 0,
      simulated: replies.find((r) => r.is_simulated === 1)?.n ?? 0,
    },
    tracking: {
      opens: null,
      clicks: null,
      explanation: "Open and click tracking is disabled. It requires tracking pixels and link rewriting, which reduce privacy and are unreliable (many mail apps block or pre-load images).",
    },
    series,
    campaigns: campaigns.map((c) => ({ ...c, completion: c.total ? Math.round((c.done / c.total) * 100) : 0 })),
  };
}

/** Compact numbers for the dashboard home page. */
export function dashboardSummary(userId: string) {
  const a = getAnalytics(userId, { range: "30d" });
  const recent = many<{ id: string; name: string; status: string; updated_at: string }>(
    "SELECT id, name, status, updated_at FROM campaigns WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5",
    [userId],
  ).map((c) => ({ id: c.id, name: c.name, status: c.status, updatedAt: c.updated_at }));
  const needsAttention = many<{ id: string; name: string; status: string; reason: string }>(
    `SELECT id, name, status, CASE WHEN status = 'awaiting_review' THEN 'Drafts are waiting for your review'
                                   WHEN status = 'failed' THEN COALESCE(last_error, 'Generation failed')
                                   WHEN status = 'paused' THEN COALESCE(last_error, 'Paused') END AS reason
       FROM campaigns WHERE user_id = ? AND status IN ('awaiting_review','failed','paused') ORDER BY updated_at DESC LIMIT 5`,
    [userId],
  );
  return { totals: a.totals, replies: a.replies, recent, needsAttention };
}

function fillDays(rows: { day: string; real: number; simulated: number }[], days: number) {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: { day: string; real: number; simulated: number }[] = [];
  const end = now();
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(end.getTime() - i * 24 * 3600 * 1000).toISOString().slice(0, 10);
    out.push(byDay.get(day) ?? { day, real: 0, simulated: 0 });
  }
  return out;
}
