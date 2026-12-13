import type { Pool, PoolClient } from "pg";
import { withTenant } from "./tenant.js";

export type AuditDiff = Record<string, { from: unknown; to: unknown }>;

/** Diff trường cũ/mới (§4.11); chỉ trường thay đổi. */
export function diffData(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): AuditDiff {
  const diff: AuditDiff = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      diff[key] = { from: before[key] ?? null, to: after[key] ?? null };
    }
  }
  return diff;
}

export interface AuditEntry {
  id: string;
  action: string;
  actorId: string;
  diff: AuditDiff;
  createdAt: string;
}

export async function writeAudit(
  client: PoolClient,
  entry: {
    tenantId: string;
    doctype: string;
    documentId: string;
    documentName: string;
    action: string;
    actorId: string;
    ip?: string;
    diff: AuditDiff;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (tenant_id, doctype, document_id, document_name, action, actor_id, ip, diff)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      entry.tenantId, entry.doctype, entry.documentId, entry.documentName,
      entry.action, entry.actorId, entry.ip ?? null, JSON.stringify(entry.diff),
    ],
  );
}

export async function listAudit(
  client: PoolClient, tenantId: string, doctype: string, documentId: string,
): Promise<AuditEntry[]> {
  const r = await client.query<{
    id: string; action: string; actor_id: string; diff: AuditDiff; created_at: Date;
  }>(
    `SELECT id, action, actor_id, diff, created_at FROM audit_log
     WHERE tenant_id = $1 AND doctype = $2 AND document_id = $3
     ORDER BY created_at, id`,
    [tenantId, doctype, documentId],
  );
  return r.rows.map((row) => ({
    id: row.id, action: row.action, actorId: row.actor_id,
    diff: row.diff, createdAt: row.created_at.toISOString(),
  }));
}

export type AuthAuditAction =
  | "login_success" | "login_failed" | "login_2fa_failed"
  | "password_reset_requested" | "password_reset_completed"
  | "api_key_created" | "api_key_revoked";

/** Audit sự kiện đăng nhập/xác thực vào audit_log (doctype=Auth, M10-T05).
 *  Chỉ ghi khi biết tenant+user; email không tồn tại không có tenant để ghi. */
export async function writeAuthAudit(
  pool: Pool,
  entry: { tenantId: string; userId: string; email: string;
    action: AuthAuditAction; ip?: string; detail?: string },
): Promise<void> {
  await withTenant(pool, entry.tenantId, (client) => writeAudit(client, {
    tenantId: entry.tenantId, doctype: "Auth", documentId: entry.userId,
    documentName: entry.email, action: entry.action, actorId: entry.userId,
    ...(entry.ip ? { ip: entry.ip } : {}),
    diff: entry.detail ? { detail: { from: null, to: entry.detail } } : {},
  }));
}

/** Ghi audit auth trong transaction sẵn có của caller (API key/reset). */
export async function writeAuthAuditTx(
  client: PoolClient,
  entry: { tenantId: string; userId: string; action: AuthAuditAction; detail?: string },
): Promise<void> {
  await writeAudit(client, {
    tenantId: entry.tenantId, doctype: "Auth", documentId: entry.userId,
    documentName: entry.userId, action: entry.action, actorId: entry.userId,
    diff: entry.detail ? { detail: { from: null, to: entry.detail } } : {},
  });
}
