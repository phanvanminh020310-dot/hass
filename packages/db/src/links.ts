import type { PoolClient } from "pg";

export interface DocumentLinkInput {
  fromDoctype: string;
  fromId: string;
  fromLineId?: string;
  toDoctype: string;
  toId: string;
  toLineId?: string;
  qty?: string;
  amount?: string;
}

export async function createLink(
  client: PoolClient, tenantId: string, link: DocumentLinkInput,
): Promise<void> {
  await client.query(
    `INSERT INTO document_link
       (tenant_id, from_doctype, from_id, from_line_id, to_doctype, to_id, to_line_id, qty, amount)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      tenantId, link.fromDoctype, link.fromId, link.fromLineId ?? null,
      link.toDoctype, link.toId, link.toLineId ?? null,
      link.qty ?? null, link.amount ?? null,
    ],
  );
}

export interface SubmittedReference {
  doctype: string;
  id: string;
  name: string;
}

/** Chứng từ đích đã ghi sổ (docstatus=1) đang tham chiếu tới chứng từ nguồn (§4.2). */
export async function findSubmittedReferences(
  client: PoolClient, tenantId: string, doctype: string, id: string,
): Promise<SubmittedReference[]> {
  const r = await client.query<SubmittedReference>(
    `SELECT d.doctype, d.id, d.name
     FROM document_link l
     JOIN document d ON d.tenant_id = l.tenant_id AND d.id = l.to_id
     WHERE l.tenant_id = $1 AND l.from_doctype = $2 AND l.from_id = $3
       AND d.docstatus = 1
     ORDER BY d.name`,
    [tenantId, doctype, id],
  );
  return r.rows;
}
