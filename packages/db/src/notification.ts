import type { Pool, PoolClient } from "pg";
import { emitOutbox } from "./outbox.js";
import { withTenant } from "./tenant.js";

/**
 * Notification in-app + hàng đợi email (M10-T02).
 * Email không gửi thật khi chưa cấu hình SMTP: nằm ở email_queue trạng thái
 * queued; processEmailQueue nhận sender tiêm vào (SMTP thật tích hợp sau).
 */
export interface NotificationInput {
  userId: string;
  type: string;
  title: string;
  body?: string;
  doctype?: string;
  documentId?: string;
  documentName?: string;
  actorId?: string;
  /** Xếp hàng email kèm theo nếu tìm được email của người nhận. */
  email?: boolean;
}

export interface NotificationRecord {
  id: string; type: string; title: string; body: string;
  doctype: string | null; documentId: string | null; documentName: string | null;
  actorId: string | null; readAt: string | null; createdAt: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function queueEmail(
  client: PoolClient, tenantId: string,
  mail: { toEmail: string; subject: string; body: string },
): Promise<string> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO email_queue (tenant_id, to_email, subject, body)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [tenantId, mail.toEmail, mail.subject, mail.body]);
  return r.rows[0]?.id ?? "";
}

/** Tạo notification (+email queue +outbox) trong transaction của caller. */
export async function createNotification(
  client: PoolClient, tenantId: string, input: NotificationInput,
): Promise<string> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO notification
       (tenant_id, user_id, type, title, body, doctype, document_id, document_name, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [tenantId, input.userId, input.type, input.title, input.body ?? "",
     input.doctype ?? null, input.documentId ?? null,
     input.documentName ?? null, input.actorId ?? null]);
  const id = r.rows[0]?.id ?? "";
  if (input.email !== false && UUID_RE.test(input.userId)) {
    const user = await client.query<{ email: string }>(
      "SELECT email FROM app_user WHERE tenant_id = $1 AND id = $2 AND NOT disabled",
      [tenantId, input.userId]);
    const email = user.rows[0]?.email;
    if (email) {
      await queueEmail(client, tenantId, {
        toEmail: email, subject: `[Hass ERP] ${input.title}`,
        body: input.body ? `${input.title}\n\n${input.body}` : input.title,
      });
    }
  }
  await emitOutbox(client, tenantId, "notification.created", {
    notificationId: id, userId: input.userId, type: input.type,
    doctype: input.doctype ?? null, documentName: input.documentName ?? null,
  });
  return id;
}

interface NotificationRow {
  id: string; type: string; title: string; body: string;
  doctype: string | null; document_id: string | null; document_name: string | null;
  actor_id: string | null; read_at: Date | null; created_at: Date;
}

export async function listNotifications(
  client: PoolClient, tenantId: string, userId: string,
  options: { unreadOnly?: boolean; limit?: number } = {},
): Promise<NotificationRecord[]> {
  const r = await client.query<NotificationRow>(
    `SELECT id, type, title, body, doctype, document_id, document_name,
            actor_id, read_at, created_at
     FROM notification
     WHERE tenant_id = $1 AND user_id = $2
       AND ($3::boolean IS NOT TRUE OR read_at IS NULL)
     ORDER BY created_at DESC LIMIT $4`,
    [tenantId, userId, options.unreadOnly ?? false,
     Math.min(options.limit ?? 50, 200)]);
  return r.rows.map((row) => ({
    id: row.id, type: row.type, title: row.title, body: row.body,
    doctype: row.doctype, documentId: row.document_id,
    documentName: row.document_name, actorId: row.actor_id,
    readAt: row.read_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function unreadNotificationCount(
  client: PoolClient, tenantId: string, userId: string,
): Promise<number> {
  const r = await client.query<{ n: string }>(
    `SELECT count(*) AS n FROM notification
     WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`,
    [tenantId, userId]);
  return Number(r.rows[0]?.n ?? "0");
}

export async function markNotificationRead(
  client: PoolClient, tenantId: string, userId: string, notificationId: string,
): Promise<boolean> {
  const r = await client.query(
    `UPDATE notification SET read_at = now()
     WHERE tenant_id = $1 AND user_id = $2 AND id = $3 AND read_at IS NULL`,
    [tenantId, userId, notificationId]);
  return (r.rowCount ?? 0) > 0;
}

export async function markAllNotificationsRead(
  client: PoolClient, tenantId: string, userId: string,
): Promise<number> {
  const r = await client.query(
    `UPDATE notification SET read_at = now()
     WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`,
    [tenantId, userId]);
  return r.rowCount ?? 0;
}

export interface EmailQueueRecord {
  id: string; toEmail: string; subject: string; status: string;
  attempts: number; lastError: string | null; createdAt: string;
}

export async function listEmailQueue(
  client: PoolClient, tenantId: string, limit = 50,
): Promise<EmailQueueRecord[]> {
  const r = await client.query<{
    id: string; to_email: string; subject: string; status: string;
    attempts: number; last_error: string | null; created_at: Date;
  }>(`SELECT id, to_email, subject, status, attempts, last_error, created_at
      FROM email_queue WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [tenantId, Math.min(limit, 200)]);
  return r.rows.map((row) => ({
    id: row.id, toEmail: row.to_email, subject: row.subject, status: row.status,
    attempts: row.attempts, lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
  }));
}

export type EmailSender = (mail: {
  toEmail: string; subject: string; body: string;
}) => Promise<void>;

/**
 * Xử lý hàng đợi email. sender=null (chưa cấu hình SMTP): không gửi, giữ
 * nguyên queued và báo configured=false — không đánh dấu failed oan.
 */
export async function processEmailQueue(
  pool: Pool, tenantId: string, sender: EmailSender | null, batchSize = 20,
): Promise<{ configured: boolean; sent: number; failed: number; queued: number }> {
  const queuedRows = await withTenant(pool, tenantId, async (client) => {
    const r = await client.query<{ id: string; to_email: string; subject: string; body: string }>(
      `SELECT id, to_email, subject, body FROM email_queue
       WHERE tenant_id = $1 AND status = 'queued' ORDER BY created_at LIMIT $2`,
      [tenantId, batchSize]);
    return r.rows;
  });
  if (!sender) {
    return { configured: false, sent: 0, failed: 0, queued: queuedRows.length };
  }
  let sent = 0;
  let failed = 0;
  for (const mail of queuedRows) {
    let error: string | null = null;
    try {
      await sender({ toEmail: mail.to_email, subject: mail.subject, body: mail.body });
    } catch (err) {
      error = err instanceof Error ? err.message : "Lỗi gửi email";
    }
    await withTenant(pool, tenantId, (client) => client.query(
      `UPDATE email_queue
       SET status = $1, attempts = attempts + 1, last_error = $2,
           sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE sent_at END
       WHERE tenant_id = $3 AND id = $4 AND status = 'queued'`,
      [error ? "failed" : "sent", error, tenantId, mail.id]));
    if (error) failed += 1; else sent += 1;
  }
  return { configured: true, sent, failed, queued: 0 };
}
