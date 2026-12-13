import type { PoolClient } from "pg";

export type IdempotencyClaim =
  | { state: "claimed" }
  | { state: "completed"; response: unknown }
  | { state: "in_progress" };

/**
 * Nhận quyền xử lý một Idempotency-Key (§3-A8, lưu 24h).
 * Key đã hoàn thành → trả response cũ; đang xử lý → in_progress.
 */
export async function claimIdempotency(
  client: PoolClient, tenantId: string, key: string,
): Promise<IdempotencyClaim> {
  await client.query(
    "DELETE FROM idempotency_key WHERE tenant_id = $1 AND key = $2 AND expires_at < now()",
    [tenantId, key],
  );
  const inserted = await client.query(
    `INSERT INTO idempotency_key (tenant_id, key) VALUES ($1, $2)
     ON CONFLICT (tenant_id, key) DO NOTHING RETURNING key`,
    [tenantId, key],
  );
  if (inserted.rows.length > 0) return { state: "claimed" };
  const existing = await client.query<{ response: unknown }>(
    "SELECT response FROM idempotency_key WHERE tenant_id = $1 AND key = $2",
    [tenantId, key],
  );
  const response = existing.rows[0]?.response;
  if (response !== null && response !== undefined) {
    return { state: "completed", response };
  }
  return { state: "in_progress" };
}

export async function completeIdempotency(
  client: PoolClient, tenantId: string, key: string, response: unknown,
): Promise<void> {
  await client.query(
    "UPDATE idempotency_key SET response = $1 WHERE tenant_id = $2 AND key = $3",
    [JSON.stringify(response), tenantId, key],
  );
}
