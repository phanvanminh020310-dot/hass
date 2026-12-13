import PgBoss from "pg-boss";
import type { Pool, PoolClient } from "pg";
import { queueWebhookDeliveries } from "./auth.js";

export interface OutboxEvent {
  id: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/** Ghi event vào outbox trong CÙNG transaction nghiệp vụ (§3-A6). */
export async function emitOutbox(
  client: PoolClient, tenantId: string, eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await client.query(
    "INSERT INTO outbox (tenant_id, event_type, payload) VALUES ($1, $2, $3)",
    [tenantId, eventType, JSON.stringify(payload)],
  );
  // Webhook (M10-T01): xếp hàng delivery ký HMAC cùng transaction.
  // Event auth.* chứa token nhạy cảm nên không bao giờ gửi ra webhook.
  if (!eventType.startsWith("auth.")) {
    await queueWebhookDeliveries(client, tenantId, eventType, payload);
  }
}

/**
 * Xử lý một lượt outbox: khóa dòng bằng SKIP LOCKED, handler chạy xong mới
 * đánh dấu processed trong cùng transaction → at-least-once; handler phải
 * idempotent theo event.id.
 */
export async function processOutboxOnce(
  pool: Pool,
  handler: (event: OutboxEvent) => Promise<void>,
  batchSize = 50,
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query<{
      id: string; tenant_id: string; event_type: string; payload: Record<string, unknown>;
    }>(
      `SELECT id, tenant_id, event_type, payload FROM outbox
       WHERE processed_at IS NULL ORDER BY created_at
       LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    for (const row of r.rows) {
      await handler({
        id: row.id, tenantId: row.tenant_id,
        eventType: row.event_type, payload: row.payload,
      });
      await client.query(
        "UPDATE outbox SET processed_at = now(), attempts = attempts + 1 WHERE id = $1",
        [row.id],
      );
    }
    await client.query("COMMIT");
    return r.rows.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Worker nền bằng pg-boss: relay định kỳ quét outbox và giao handler.
 * Trả hàm dừng worker.
 */
export async function startOutboxWorker(
  connectionString: string,
  pool: Pool,
  handler: (event: OutboxEvent) => Promise<void>,
): Promise<() => Promise<void>> {
  const boss = new PgBoss(connectionString);
  await boss.start();
  await boss.createQueue("outbox-relay");
  await boss.work("outbox-relay", async () => {
    await processOutboxOnce(pool, handler);
  });
  await boss.schedule("outbox-relay", "* * * * *");
  return async () => {
    await boss.stop();
  };
}
