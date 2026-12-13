import type { Pool, PoolClient } from "pg";

/**
 * Chạy fn trong MỘT transaction với ngữ cảnh tenant:
 * SET LOCAL ROLE hass_app (RLS có hiệu lực) + app.tenant_id cho policy.
 */
export async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    // Một round-trip cho BEGIN+role+tenant (đo tải M10-T07: 100 user đồng thời).
    // tenantId chỉ nội suy khi đúng định dạng UUID; còn lại dùng tham số.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
      await client.query(
        `BEGIN; SET LOCAL ROLE hass_app; SELECT set_config('app.tenant_id', '${tenantId}', true)`);
    } else {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hass_app");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
