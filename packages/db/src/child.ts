import type { PoolClient } from "pg";

export interface ChildRow {
  id: string;
  idx: number;
  data: Record<string, unknown>;
}

export interface ChildInput {
  id?: string;
  data: Record<string, unknown>;
}

interface Row { id: string; idx: number; data: Record<string, unknown> }

export async function listChildren(
  client: PoolClient, tenantId: string, parentId: string, fieldname: string,
): Promise<ChildRow[]> {
  const r = await client.query<Row>(
    `SELECT id, idx, data FROM document_child
     WHERE tenant_id = $1 AND parent_id = $2 AND fieldname = $3 ORDER BY idx`,
    [tenantId, parentId, fieldname],
  );
  return r.rows;
}

/**
 * Đồng bộ bảng con theo id (§4.2): dòng còn giữ id, dòng mất bị xóa,
 * dòng mới được thêm; idx theo thứ tự mảng. Cùng transaction với chứng từ cha.
 */
export async function syncChildren(
  client: PoolClient, tenantId: string, parentId: string, fieldname: string,
  rows: ChildInput[],
): Promise<ChildRow[]> {
  const existing = await listChildren(client, tenantId, parentId, fieldname);
  const keepIds = new Set(rows.map((r) => r.id).filter(Boolean));
  for (const row of existing) {
    if (!keepIds.has(row.id)) {
      await client.query("DELETE FROM document_child WHERE tenant_id = $1 AND id = $2", [
        tenantId, row.id,
      ]);
    }
  }
  // Đẩy idx tạm âm để tránh xung đột UNIQUE khi đổi thứ tự.
  await client.query(
    `UPDATE document_child SET idx = -idx
     WHERE tenant_id = $1 AND parent_id = $2 AND fieldname = $3`,
    [tenantId, parentId, fieldname],
  );
  const result: ChildRow[] = [];
  for (const [i, row] of rows.entries()) {
    const idx = i + 1;
    if (row.id) {
      const r = await client.query<Row>(
        `UPDATE document_child SET idx = $1, data = $2, updated_at = now()
         WHERE tenant_id = $3 AND id = $4 AND parent_id = $5 AND fieldname = $6
         RETURNING id, idx, data`,
        [idx, JSON.stringify(row.data), tenantId, row.id, parentId, fieldname],
      );
      if (!r.rows[0]) throw new Error(`Dòng con không tồn tại: ${row.id}`);
      result.push(r.rows[0]);
    } else {
      const r = await client.query<Row>(
        `INSERT INTO document_child (tenant_id, parent_id, fieldname, idx, data)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, idx, data`,
        [tenantId, parentId, fieldname, idx, JSON.stringify(row.data)],
      );
      result.push(r.rows[0] as Row);
    }
  }
  return result;
}
