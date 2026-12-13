import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";

/** Warehouse cây ltree (§3-A5, §4.7): kho nhóm chỉ để gom cây, không ghi tồn. */
export interface WarehouseRecord {
  id: string; companyId: string; name: string; code: string;
  parentId: string | null; path: string; isGroup: boolean; disabled: boolean;
}
interface Row {
  id: string; company_id: string; name: string; code: string;
  parent_id: string | null; path: string; is_group: boolean; disabled: boolean;
}
const COLS = "id, company_id, name, code, parent_id, path::text AS path, is_group, disabled";
function toRecord(r: Row): WarehouseRecord {
  return {
    id: r.id, companyId: r.company_id, name: r.name, code: r.code,
    parentId: r.parent_id, path: r.path, isGroup: r.is_group, disabled: r.disabled,
  };
}
function label(code: string): string {
  return code.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "kho";
}

export async function getWarehouse(
  client: PoolClient, tenantId: string, id: string,
): Promise<WarehouseRecord> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM warehouse WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  if (!r.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy kho");
  return toRecord(r.rows[0]);
}

export async function createWarehouse(client: PoolClient, tenantId: string, input: {
  companyId: string; name: string; code?: string; parentId?: string; isGroup?: boolean;
}): Promise<WarehouseRecord> {
  const code = input.code ?? input.name;
  let parentPath = "";
  if (input.parentId) {
    const parent = await getWarehouse(client, tenantId, input.parentId);
    if (!parent.isGroup) {
      throw new KernelError("VALIDATION", "Kho cha phải là kho nhóm",
        { parentId: "Không phải kho nhóm" });
    }
    if (parent.companyId !== input.companyId) {
      throw new KernelError("VALIDATION", "Kho cha thuộc công ty khác",
        { parentId: "Khác công ty" });
    }
    parentPath = parent.path + ".";
  }
  const r = await client.query<Row>(
    `INSERT INTO warehouse (tenant_id, company_id, name, code, parent_id, path, is_group)
     VALUES ($1,$2,$3,$4,$5,$6::ltree,$7) RETURNING ${COLS}`,
    [tenantId, input.companyId, input.name, code, input.parentId ?? null,
     parentPath + label(code), input.isGroup ?? false]);
  return toRecord(r.rows[0] as Row);
}

export async function listWarehouses(
  client: PoolClient, tenantId: string, companyId: string,
): Promise<WarehouseRecord[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM warehouse WHERE tenant_id=$1 AND company_id=$2 ORDER BY path`,
    [tenantId, companyId]);
  return r.rows.map(toRecord);
}
