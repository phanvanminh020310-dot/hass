import type { Pool, PoolClient } from "pg";
import type { DocumentRecord } from "./lifecycle.js";

const FIELD_RE = /^[a-z][a-z0-9_]*$/;

function assertField(fieldname: string): void {
  if (!FIELD_RE.test(fieldname)) throw new Error(`fieldname không hợp lệ: ${fieldname}`);
}

export function customFieldIndexName(doctype: string, fieldname: string): string {
  const slug = doctype.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return `document_custom_${slug}_${fieldname}_idx`;
}

/**
 * Khai báo custom field (§3-A4): dữ liệu ở cột JSONB `custom`;
 * searchable → tạo index biểu thức trên (custom->>'field') theo DocType.
 * Chạy ngoài transaction tenant (DDL), dùng pool quản trị.
 */
export async function defineCustomField(
  pool: Pool,
  doctype: string,
  fieldname: string,
  options: { searchable?: boolean },
): Promise<void> {
  assertField(fieldname);
  if (!options.searchable) return;
  if (!/^[A-Za-z][A-Za-z0-9 ]*$/.test(doctype)) {
    throw new Error(`doctype không hợp lệ: ${doctype}`);
  }
  const indexName = customFieldIndexName(doctype, fieldname);
  // DDL partial index không nhận tham số bind; doctype đã kiểm tra ký tự ở trên.
  await pool.query(
    `CREATE INDEX IF NOT EXISTS ${indexName}
     ON document (tenant_id, (custom->>'${fieldname}'))
     WHERE doctype = '${doctype}'`,
  );
}

export async function setCustomValues(
  client: PoolClient,
  tenantId: string,
  documentId: string,
  values: Record<string, unknown>,
): Promise<void> {
  for (const key of Object.keys(values)) assertField(key);
  await client.query(
    `UPDATE document SET custom = custom || $1::jsonb, updated_at = now()
     WHERE tenant_id = $2 AND id = $3`,
    [JSON.stringify(values), tenantId, documentId],
  );
}

export async function queryByCustomField(
  client: PoolClient,
  tenantId: string,
  doctype: string,
  fieldname: string,
  value: string,
): Promise<DocumentRecord[]> {
  assertField(fieldname);
  const r = await client.query<{
    id: string; tenant_id: string; doctype: string; name: string;
    docstatus: number; version: number; owner_id: string;
    amended_from: string | null; data: Record<string, unknown>; custom: Record<string, unknown>;
  }>(
    `SELECT * FROM document
     WHERE tenant_id = $1 AND doctype = $2 AND custom->>'${fieldname}' = $3
     ORDER BY name`,
    [tenantId, doctype, value],
  );
  return r.rows.map((row) => ({
    id: row.id, tenantId: row.tenant_id, doctype: row.doctype, name: row.name,
    docstatus: row.docstatus as DocumentRecord["docstatus"], version: row.version,
    ownerId: row.owner_id, amendedFrom: row.amended_from, data: row.data, custom: row.custom,
  }));
}
