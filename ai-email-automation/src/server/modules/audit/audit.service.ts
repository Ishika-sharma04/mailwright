/**
 * audit.service.ts — Append-only audit log of significant actions
 * (sign-in, imports, approvals, queueing, cancellations, sender connections…).
 *
 * WHY: When an email goes out, the user must be able to see who approved it and
 * when. Metadata is passed through the same redaction rules as the logger, so
 * tokens or passwords can never end up in the audit table.
 */
import { exec, many, parseJson } from "../../db/database";
import { newId, nowIso } from "../../lib/ids";

const SENSITIVE = /(pass(word)?|secret|token|api[_-]?key)/i;

export function audit(
  userId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Record<string, unknown> = {},
  ip?: string,
): void {
  const safe = Object.fromEntries(Object.entries(metadata).filter(([k]) => !SENSITIVE.test(k)));
  exec(
    `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), userId, action, entityType, entityId, JSON.stringify(safe), ip ?? null, nowIso()],
  );
}

export interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export function listAudit(userId: string, opts: { entityType?: string; entityId?: string; limit?: number } = {}): AuditEntry[] {
  const rows = many<Record<string, string>>(
    `SELECT * FROM audit_logs WHERE user_id = ?
       AND (? IS NULL OR entity_type = ?) AND (? IS NULL OR entity_id = ?)
     ORDER BY created_at DESC LIMIT ?`,
    [userId, opts.entityType ?? null, opts.entityType ?? null, opts.entityId ?? null, opts.entityId ?? null, opts.limit ?? 100],
  );
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    metadata: parseJson(r.metadata, {}),
    createdAt: r.created_at,
  }));
}
