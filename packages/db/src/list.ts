import type { UserPermission } from "@hass/core";
import type { PoolClient } from "pg";
import type { DocumentRecord } from "./lifecycle.js";
import { userPermissionConditions } from "./permissions-sql.js";

interface Row {
  id: string; tenant_id: string; doctype: string; name: string;
  docstatus: number; version: number; owner_id: string;
  amended_from: string | null; data: Record<string, unknown>; custom: Record<string, unknown>;
}

/** List chứng từ theo tenant+doctype kèm điều kiện User Permission (nền cho M1-T11). */
export async function listDocuments(
  client: PoolClient,
  tenantId: string,
  doctype: string,
  userPermissions: UserPermission[],
  options?: { limit?: number },
): Promise<DocumentRecord[]> {
  const { sql, params } = userPermissionConditions(userPermissions, 3);
  const where = ["tenant_id = $1", "doctype = $2", ...sql].join(" AND ");
  const limit = Math.min(options?.limit ?? 100, 500);
  const r = await client.query<Row>(
    `SELECT id, tenant_id, doctype, name, docstatus, version, owner_id, amended_from, data, custom FROM document WHERE ${where} ORDER BY created_at, name LIMIT ${limit}`,
    [tenantId, doctype, ...params],
  );
  return r.rows.map((row) => ({
    id: row.id, tenantId: row.tenant_id, doctype: row.doctype, name: row.name,
    docstatus: row.docstatus as DocumentRecord["docstatus"], version: row.version,
    ownerId: row.owner_id, amendedFrom: row.amended_from, data: row.data, custom: row.custom,
  }));
}
