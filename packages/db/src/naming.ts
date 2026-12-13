import { formatName, parseNamingPattern, type NamingContext } from "@hass/core";
import type { PoolClient } from "pg";

/**
 * Cấp tên series trong CÙNG transaction với insert chứng từ (§4.3):
 * rollback thì số được trả lại, không lỗ hổng. Caller phải gọi trong withTenant.
 */
export async function allocateName(
  client: PoolClient,
  tenantId: string,
  pattern: string,
  ctx: NamingContext,
): Promise<string> {
  const parsed = parseNamingPattern(pattern, ctx);
  const r = await client.query<{ current: string }>(
    `INSERT INTO naming_counter (tenant_id, series_key, current) VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, series_key)
     DO UPDATE SET current = naming_counter.current + 1
     RETURNING current`,
    [tenantId, parsed.seriesKey],
  );
  const current = Number(r.rows[0]?.current ?? "0");
  return formatName(parsed, current);
}
