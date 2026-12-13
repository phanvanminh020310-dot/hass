import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";

export interface CostCenterRecord {
  id: string; companyId: string; code: string; name: string;
  parentId: string | null; path: string; isGroup: boolean;
}
interface Row { id: string; company_id: string; code: string; name: string;
  parent_id: string | null; path: string; is_group: boolean }
const COLS = "id, company_id, code, name, parent_id, path::text AS path, is_group";
const toRecord = (r: Row): CostCenterRecord => ({
  id: r.id, companyId: r.company_id, code: r.code, name: r.name,
  parentId: r.parent_id, path: r.path, isGroup: r.is_group,
});
const label = (code: string) => code.toLowerCase().replace(/[^a-z0-9_]/g, "_");

export async function createCostCenter(client: PoolClient, tenantId: string, input: {
  companyId: string; code: string; name: string; parentId?: string; isGroup?: boolean;
}): Promise<CostCenterRecord> {
  let parentPath = "";
  if (input.parentId) {
    const parent = await client.query<Row>(
      `SELECT ${COLS} FROM cost_center WHERE tenant_id=$1 AND id=$2`, [tenantId, input.parentId]);
    if (!parent.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy trung tâm chi phí cha");
    parentPath = parent.rows[0].path + ".";
  }
  const r = await client.query<Row>(
    `INSERT INTO cost_center (tenant_id, company_id, code, name, parent_id, path, is_group)
     VALUES ($1,$2,$3,$4,$5,$6::ltree,$7) RETURNING ${COLS}`,
    [tenantId, input.companyId, input.code, input.name, input.parentId ?? null,
     parentPath + label(input.code), input.isGroup ?? false]);
  return toRecord(r.rows[0] as Row);
}
export async function listCostCenters(client: PoolClient, tenantId: string, companyId: string): Promise<CostCenterRecord[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM cost_center WHERE tenant_id=$1 AND company_id=$2 ORDER BY path`, [tenantId, companyId]);
  return r.rows.map(toRecord);
}
export async function resolveCostCenter(client: PoolClient, tenantId: string, companyId: string,
  ref: string): Promise<CostCenterRecord> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM cost_center WHERE tenant_id=$1 AND company_id=$2
     AND (code=$3 OR name=$3 OR id::text=$3) LIMIT 1`, [tenantId, companyId, ref]);
  if (!r.rows[0]) throw new KernelError("VALIDATION", `Trung tâm chi phí không tồn tại: ${ref}`, { cost_center: "Không tồn tại" });
  return toRecord(r.rows[0]);
}
export interface DimensionRecord { id: string; name: string; label: string }
export async function createAccountingDimension(client: PoolClient, tenantId: string,
  input: { name: string; label: string }): Promise<DimensionRecord> {
  if (!/^[a-z][a-z0-9_]*$/.test(input.name)) {
    throw new KernelError("VALIDATION", "Tên chiều phân tích phải là snake_case", { name: "snake_case" });
  }
  const r = await client.query<DimensionRecord>(
    `INSERT INTO accounting_dimension (tenant_id, name, label) VALUES ($1,$2,$3)
     ON CONFLICT (tenant_id, name) DO UPDATE SET label=EXCLUDED.label RETURNING id, name, label`,
    [tenantId, input.name, input.label]);
  return r.rows[0] as DimensionRecord;
}
export async function listAccountingDimensions(client: PoolClient, tenantId: string): Promise<DimensionRecord[]> {
  const r = await client.query<DimensionRecord>(
    "SELECT id, name, label FROM accounting_dimension WHERE tenant_id=$1 AND NOT disabled ORDER BY name", [tenantId]);
  return r.rows;
}
/** Mọi khóa dimension dùng trên chứng từ phải đã được định nghĩa (cấu hình động). */
export async function assertDimensionsDefined(client: PoolClient, tenantId: string,
  dimensions: Record<string, string>): Promise<void> {
  const keys = Object.keys(dimensions);
  if (keys.length === 0) return;
  const defined = new Set((await listAccountingDimensions(client, tenantId)).map((d) => d.name));
  for (const key of keys) {
    if (!defined.has(key)) {
      throw new KernelError("VALIDATION", `Chiều phân tích chưa được định nghĩa: ${key}`, { dimensions: key });
    }
  }
}
