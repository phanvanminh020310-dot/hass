import type { PoolClient } from "pg";

/** Cộng tác trên chứng từ §4.11: comment/assign/share/tag/attachment (metadata). */
export interface DocRef {
  doctype: string;
  documentId: string;
}

export async function addComment(
  client: PoolClient, tenantId: string, ref: DocRef, authorId: string, body: string,
): Promise<string> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO document_comment (tenant_id, doctype, document_id, author_id, body)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [tenantId, ref.doctype, ref.documentId, authorId, body],
  );
  return r.rows[0]?.id ?? "";
}

export async function listComments(
  client: PoolClient, tenantId: string, ref: DocRef,
): Promise<{ id: string; authorId: string; body: string }[]> {
  const r = await client.query<{ id: string; author_id: string; body: string }>(
    `SELECT id, author_id, body FROM document_comment
     WHERE tenant_id = $1 AND doctype = $2 AND document_id = $3 ORDER BY created_at`,
    [tenantId, ref.doctype, ref.documentId],
  );
  return r.rows.map((row) => ({ id: row.id, authorId: row.author_id, body: row.body }));
}

export async function assignDocument(
  client: PoolClient, tenantId: string, ref: DocRef, assigneeId: string, assignedBy: string,
): Promise<void> {
  await client.query(
    `INSERT INTO document_assignment (tenant_id, doctype, document_id, assignee_id, assigned_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, document_id, assignee_id) DO UPDATE SET status = 'open'`,
    [tenantId, ref.doctype, ref.documentId, assigneeId, assignedBy],
  );
}

export async function shareDocument(
  client: PoolClient, tenantId: string, ref: DocRef, userId: string, canWrite: boolean,
): Promise<void> {
  await client.query(
    `INSERT INTO document_share (tenant_id, doctype, document_id, user_id, can_write)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, document_id, user_id) DO UPDATE SET can_write = EXCLUDED.can_write`,
    [tenantId, ref.doctype, ref.documentId, userId, canWrite],
  );
}

export async function tagDocument(
  client: PoolClient, tenantId: string, ref: DocRef, tag: string,
): Promise<void> {
  await client.query(
    `INSERT INTO document_tag (tenant_id, doctype, document_id, tag)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [tenantId, ref.doctype, ref.documentId, tag],
  );
}

export async function addAttachment(
  client: PoolClient, tenantId: string, ref: DocRef,
  file: { fileName: string; contentType: string; sizeBytes: number; storageKey: string; uploadedBy: string },
): Promise<string> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO document_attachment
       (tenant_id, doctype, document_id, file_name, content_type, size_bytes, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [tenantId, ref.doctype, ref.documentId, file.fileName, file.contentType,
     file.sizeBytes, file.storageKey, file.uploadedBy],
  );
  return r.rows[0]?.id ?? "";
}

export async function documentCollabSummary(
  client: PoolClient, tenantId: string, ref: DocRef,
): Promise<{ comments: number; assignees: string[]; shares: string[]; tags: string[]; attachments: number }> {
  const count = async (table: string): Promise<number> => {
    const r = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1 AND document_id = $2`,
      [tenantId, ref.documentId],
    );
    return Number(r.rows[0]?.n ?? "0");
  };
  const list = async (table: string, column: string): Promise<string[]> => {
    const r = await client.query<Record<string, string>>(
      `SELECT ${column} FROM ${table} WHERE tenant_id = $1 AND document_id = $2 ORDER BY ${column}`,
      [tenantId, ref.documentId],
    );
    return r.rows.map((row) => row[column] ?? "");
  };
  return {
    comments: await count("document_comment"),
    assignees: await list("document_assignment", "assignee_id"),
    shares: await list("document_share", "user_id"),
    tags: await list("document_tag", "tag"),
    attachments: await count("document_attachment"),
  };
}
