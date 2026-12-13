import { KernelError } from "@hass/core";
import type { DocTypeDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { writeAudit } from "./audit.js";
import {
  createDocument,
  getDocument,
  type DocumentRecord,
} from "./lifecycle.js";

/** Sao chép chứng từ thành bản nháp mới, bỏ field noCopy (parity M1). */
export async function copyDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string, ownerId: string,
): Promise<DocumentRecord> {
  const src = await getDocument(client, tenantId, id);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src.data)) {
    if (def.fields.find((f) => f.fieldname === key)?.noCopy) continue;
    data[key] = value;
  }
  return createDocument(client, tenantId, def, data, ownerId);
}

/** Đổi tên chứng từ nháp; chặn trùng tên trong cùng DocType/tenant. */
export async function renameDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string, newName: string,
): Promise<DocumentRecord> {
  const current = await getDocument(client, tenantId, id);
  if (current.docstatus !== 0) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ đổi tên được chứng từ Nháp");
  }
  const dup = await client.query(
    "SELECT id FROM document WHERE tenant_id = $1 AND doctype = $2 AND name = $3 AND id <> $4",
    [tenantId, def.name, newName, id],
  );
  if (dup.rows.length > 0) {
    throw new KernelError("CONFLICT", `Tên ${newName} đã tồn tại trong ${def.name}`);
  }
  await client.query(
    "UPDATE document SET name = $1, version = version + 1, updated_at = now() WHERE tenant_id = $2 AND id = $3",
    [newName, tenantId, id],
  );
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: id, documentName: newName,
    action: "rename", actorId: current.ownerId,
    diff: { name: { from: current.name, to: newName } },
  });
  return getDocument(client, tenantId, id);
}

/**
 * Gộp bản nguồn (nháp) vào bản đích: chuyển document_link hai chiều sang đích,
 * xóa bản nguồn, ghi audit. Chứng từ đã ghi sổ không gộp trực tiếp.
 */
export async function mergeDocuments(
  client: PoolClient, tenantId: string, def: DocTypeDef, sourceId: string, targetId: string,
): Promise<void> {
  const source = await getDocument(client, tenantId, sourceId);
  const target = await getDocument(client, tenantId, targetId);
  if (source.docstatus !== 0) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ gộp được chứng từ nguồn ở trạng thái Nháp");
  }
  await client.query(
    "UPDATE document_link SET from_id = $1 WHERE tenant_id = $2 AND from_id = $3",
    [targetId, tenantId, sourceId],
  );
  await client.query(
    "UPDATE document_link SET to_id = $1 WHERE tenant_id = $2 AND to_id = $3",
    [targetId, tenantId, sourceId],
  );
  await client.query("DELETE FROM document WHERE tenant_id = $1 AND id = $2", [
    tenantId, sourceId,
  ]);
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: targetId, documentName: target.name,
    action: "merge", actorId: target.ownerId,
    diff: { merged_from: { from: source.name, to: target.name } },
  });
}
