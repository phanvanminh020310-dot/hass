import type { PoolClient } from "pg";

/** Báo cáo tài sản (M8-T07/X1): sổ tài sản + bảo trì đến hạn, số server tính. */
export interface AssetRegisterSummary {
  inUseCount: number; disposedCount: number;
  totalCost: string; totalAccumulated: string; totalNetBookValue: string;
}
export async function assetRegisterSummary(client: PoolClient,
  tenantId: string): Promise<AssetRegisterSummary> {
  const r = await client.query<{
    in_use: string; disposed: string; cost: string;
    accumulated: string; nbv: string;
  }>(
    `SELECT count(*) FILTER (WHERE status='in_use')::text AS in_use,
       count(*) FILTER (WHERE status='disposed')::text AS disposed,
       COALESCE(sum(cost) FILTER (WHERE status='in_use'),0)::text AS cost,
       COALESCE(sum(accumulated_depreciation)
         FILTER (WHERE status='in_use'),0)::text AS accumulated,
       COALESCE(sum(cost-accumulated_depreciation)
         FILTER (WHERE status='in_use'),0)::text AS nbv
     FROM asset_record WHERE tenant_id=$1`, [tenantId]);
  const row = r.rows[0];
  return {
    inUseCount: Number(row?.in_use ?? 0),
    disposedCount: Number(row?.disposed ?? 0),
    totalCost: row?.cost ?? "0", totalAccumulated: row?.accumulated ?? "0",
    totalNetBookValue: row?.nbv ?? "0",
  };
}

export interface MaintenanceDue {
  assetName: string; nextDueDate: string; maintenanceType: string | null;
}
/** Bảo trì đến hạn (M8-X1): event Bảo trì có nextDueDate ≤ ngày xét,
 * lấy lần gần nhất theo tài sản. */
export async function listMaintenanceDue(client: PoolClient, tenantId: string,
  upToDate: string): Promise<MaintenanceDue[]> {
  const r = await client.query<{
    asset_name: string; next_due: string; mtype: string | null;
  }>(
    `SELECT DISTINCT ON (asset_name) asset_name,
       details->>'nextDueDate' AS next_due, details->>'type' AS mtype
     FROM asset_event
     WHERE tenant_id=$1 AND event_type='Bảo trì'
       AND details->>'nextDueDate' IS NOT NULL
       AND details->>'nextDueDate' <= $2
     ORDER BY asset_name, created_at DESC`,
    [tenantId, upToDate]);
  return r.rows.map((row) => ({
    assetName: row.asset_name, nextDueDate: row.next_due,
    maintenanceType: row.mtype,
  }));
}
