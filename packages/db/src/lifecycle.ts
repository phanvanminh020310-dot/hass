import { canTransition, KernelError, type DocStatus } from "@hass/core";
import { buildZodSchema, type DocTypeDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { diffData, writeAudit } from "./audit.js";
import {
  assertMappingAllowance, findSubmittedReferences, syncMappingAfterTransition,
} from "./links.js";
import { allocateName } from "./naming.js";
import { emitOutbox } from "./outbox.js";

export interface DocumentRecord {
  id: string;
  tenantId: string;
  doctype: string;
  name: string;
  docstatus: DocStatus;
  version: number;
  ownerId: string;
  amendedFrom: string | null;
  data: Record<string, unknown>;
  custom: Record<string, unknown>;
}

export interface DocumentHooks {
  beforeValidate?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  validate?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  beforeSave?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  onUpdate?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  beforeSubmit?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  /** Ghi ledger tại đây, cùng transaction với chứng từ (P4). */
  onSubmit?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  beforeCancel?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
  /** Ghi bút toán đảo tại đây, cùng transaction (P2/P4). */
  onCancel?: (doc: DocumentRecord, client: PoolClient) => Promise<void> | void;
}

const registry = new Map<string, DocumentHooks>();

export function registerHooks(doctype: string, hooks: DocumentHooks): void {
  registry.set(doctype, hooks);
}

function hooksFor(def: DocTypeDef): DocumentHooks {
  return registry.get(def.name) ?? {};
}

interface Row {
  id: string; tenant_id: string; doctype: string; name: string;
  docstatus: number; version: number; owner_id: string;
  amended_from: string | null; data: Record<string, unknown>; custom: Record<string, unknown>;
}

function toRecord(row: Row): DocumentRecord {
  return {
    id: row.id, tenantId: row.tenant_id, doctype: row.doctype, name: row.name,
    docstatus: row.docstatus as DocStatus, version: row.version, ownerId: row.owner_id,
    amendedFrom: row.amended_from, data: row.data, custom: row.custom,
  };
}

export async function getDocument(
  client: PoolClient, tenantId: string, id: string,
): Promise<DocumentRecord> {
  const r = await client.query<Row>(
    "SELECT * FROM document WHERE tenant_id = $1 AND id = $2", [tenantId, id],
  );
  const row = r.rows[0];
  if (!row) throw new KernelError("NOT_FOUND", "Không tìm thấy chứng từ");
  return toRecord(row);
}

function validateData(def: DocTypeDef, data: Record<string, unknown>): void {
  const result = buildZodSchema(def).safeParse(data);
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) fields[issue.path.join(".")] = issue.message;
    throw new KernelError("VALIDATION", "Dữ liệu chứng từ không hợp lệ", fields);
  }
}

async function resolveName(
  client: PoolClient, tenantId: string, def: DocTypeDef, data: Record<string, unknown>,
): Promise<string> {
  const rule = def.namingRule;
  if (rule.kind === "series") {
    const abbr = typeof data["company_abbr"] === "string" ? data["company_abbr"] : undefined;
    return allocateName(client, tenantId, rule.pattern, {
      date: new Date(),
      ...(abbr ? { companyAbbr: abbr } : {}),
    });
  }
  if (rule.kind === "field") {
    const value = data[rule.field];
    if (typeof value !== "string" || value.length === 0) {
      throw new KernelError("VALIDATION", `Thiếu trường đặt tên ${rule.field}`, {
        [rule.field]: "Bắt buộc",
      });
    }
    return value;
  }
  const r = await client.query<{ id: string }>("SELECT gen_random_uuid() AS id");
  return r.rows[0]?.id ?? "";
}

export async function createDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef,
  data: Record<string, unknown>, ownerId: string,
  options?: { name?: string; amendedFrom?: string },
): Promise<DocumentRecord> {
  const hooks = hooksFor(def);
  const draft: DocumentRecord = {
    id: "", tenantId, doctype: def.name, name: options?.name ?? "",
    docstatus: 0, version: 1, ownerId, amendedFrom: options?.amendedFrom ?? null,
    data, custom: {},
  };
  await hooks.beforeValidate?.(draft, client);
  validateData(def, data);
  await hooks.validate?.(draft, client);
  await hooks.beforeSave?.(draft, client);
  const name = options?.name ?? (await resolveName(client, tenantId, def, data));
  const r = await client.query<Row>(
    `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, amended_from, data)
     VALUES ($1, $2, $3, 0, $4, $5, $6) RETURNING *`,
    [tenantId, def.name, name, ownerId, options?.amendedFrom ?? null, JSON.stringify(data)],
  );
  const doc = toRecord(r.rows[0] as Row);
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: doc.id, documentName: doc.name,
    action: options?.amendedFrom ? "amend" : "create", actorId: ownerId,
    diff: diffData({}, data),
  });
  await emitOutbox(client, tenantId, "document.saved", {
    doctype: def.name, id: doc.id, name: doc.name,
  });
  await hooks.onUpdate?.(doc, client);
  return doc;
}

export async function saveDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
  data: Record<string, unknown>, expectedVersion: number,
): Promise<DocumentRecord> {
  const current = await getDocument(client, tenantId, id);
  if (!canTransition("save", current.docstatus, { isSubmittable: def.isSubmittable })) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ sửa được chứng từ ở trạng thái Nháp");
  }
  const hooks = hooksFor(def);
  const merged = { ...current.data, ...data };
  await hooks.beforeValidate?.({ ...current, data: merged }, client);
  validateData(def, merged);
  await hooks.validate?.({ ...current, data: merged }, client);
  await hooks.beforeSave?.({ ...current, data: merged }, client);
  const r = await client.query<Row>(
    `UPDATE document SET data = $1, version = version + 1, updated_at = now()
     WHERE tenant_id = $2 AND id = $3 AND version = $4 RETURNING *`,
    [JSON.stringify(merged), tenantId, id, expectedVersion],
  );
  if (!r.rows[0]) throw new KernelError("CONFLICT", "Chứng từ đã bị sửa bởi người khác");
  const doc = toRecord(r.rows[0]);
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: doc.id, documentName: doc.name,
    action: "save", actorId: current.ownerId, diff: diffData(current.data, merged),
  });
  await hooks.onUpdate?.(doc, client);
  return doc;
}

/** Sửa field allowOnSubmit khi đã ghi sổ (§4.2); field khác bị từ chối. */
export async function updateSubmittedFields(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
  patch: Record<string, unknown>,
): Promise<DocumentRecord> {
  const current = await getDocument(client, tenantId, id);
  if (current.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ áp dụng cho chứng từ đã ghi sổ");
  }
  for (const key of Object.keys(patch)) {
    const field = def.fields.find((f) => f.fieldname === key);
    if (!field?.allowOnSubmit) {
      throw new KernelError("DOCSTATUS_INVALID", `Trường ${key} không sửa được sau ghi sổ`, {
        [key]: "Không có allowOnSubmit",
      });
    }
  }
  const merged = { ...current.data, ...patch };
  const r = await client.query<Row>(
    `UPDATE document SET data = $1, version = version + 1, updated_at = now()
     WHERE tenant_id = $2 AND id = $3 RETURNING *`,
    [JSON.stringify(merged), tenantId, id],
  );
  return toRecord(r.rows[0] as Row);
}

async function transition(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
  action: "submit" | "cancel",
): Promise<DocumentRecord> {
  const current = await getDocument(client, tenantId, id);
  if (!canTransition(action, current.docstatus, { isSubmittable: def.isSubmittable })) {
    throw new KernelError(
      "DOCSTATUS_INVALID",
      action === "submit" ? "Chỉ ghi sổ được chứng từ Nháp" : "Chỉ hủy được chứng từ đã ghi sổ",
    );
  }
  const hooks = hooksFor(def);
  if (action === "submit") {
    validateData(def, current.data);
    await hooks.validate?.(current, client);
    await hooks.beforeSubmit?.(current, client);
    await assertMappingAllowance(client, tenantId, current);
  } else {
    await hooks.beforeCancel?.(current, client);
    const refs = await findSubmittedReferences(client, tenantId, def.name, id);
    if (refs.length > 0) {
      throw new KernelError(
        "LINKED_DOCUMENTS",
        `Không hủy được vì còn chứng từ đã ghi sổ tham chiếu: ${refs
          .map((r) => `${r.doctype} ${r.name}`)
          .join(", ")}`,
      );
    }
  }
  const target = action === "submit" ? 1 : 2;
  const r = await client.query<Row>(
    `UPDATE document SET docstatus = $1, version = version + 1, updated_at = now()
     WHERE tenant_id = $2 AND id = $3 AND docstatus = $4 RETURNING *`,
    [target, tenantId, id, current.docstatus],
  );
  if (!r.rows[0]) throw new KernelError("CONFLICT", "Trạng thái chứng từ đã thay đổi");
  const doc = toRecord(r.rows[0]);
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: doc.id, documentName: doc.name,
    action, actorId: current.ownerId,
    diff: { docstatus: { from: current.docstatus, to: doc.docstatus } },
  });
  await emitOutbox(client, tenantId, `document.${action === "submit" ? "submitted" : "cancelled"}`, {
    doctype: def.name, id: doc.id, name: doc.name,
  });
  if (action === "submit") await hooks.onSubmit?.(doc, client);
  else await hooks.onCancel?.(doc, client);
  // §4.10: cập nhật per_*/status nguồn + document_link cùng transaction.
  await syncMappingAfterTransition(client, tenantId, doc);
  return doc;
}

export function submitDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
): Promise<DocumentRecord> {
  return transition(client, tenantId, def, id, "submit");
}

export function cancelDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
): Promise<DocumentRecord> {
  return transition(client, tenantId, def, id, "cancel");
}

export async function amendDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string, ownerId: string,
): Promise<DocumentRecord> {
  const current = await getDocument(client, tenantId, id);
  if (!canTransition("amend", current.docstatus, { isSubmittable: def.isSubmittable })) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ sửa đổi (amend) được chứng từ đã hủy");
  }
  // Tên gốc: chỉ cắt hậu tố -n khi bản hiện tại vốn là bản amend (có amended_from),
  // tránh cắt nhầm phần số của naming series (TV-00002).
  const amendSuffix = current.name.match(/^(.+)-(\d+)$/);
  const rootName =
    current.amendedFrom && amendSuffix?.[1] && current.amendedFrom.startsWith(amendSuffix[1])
      ? amendSuffix[1]
      : current.name;
  const count = await client.query<{ n: string }>(
    `SELECT count(*) AS n FROM document
     WHERE tenant_id = $1 AND doctype = $2 AND (name = $3 OR name LIKE $4)`,
    [tenantId, def.name, rootName, `${rootName}-%`],
  );
  const suffix = Number(count.rows[0]?.n ?? "1");
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current.data)) {
    const field = def.fields.find((f) => f.fieldname === key);
    if (field?.noCopy) continue;
    data[key] = value;
  }
  return createDocument(client, tenantId, def, data, ownerId, {
    name: `${rootName}-${suffix}`,
    amendedFrom: current.name,
  });
}

export async function deleteDocument(
  client: PoolClient, tenantId: string, def: DocTypeDef, id: string,
): Promise<void> {
  const current = await getDocument(client, tenantId, id);
  if (!canTransition("delete", current.docstatus, { isSubmittable: def.isSubmittable })) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ xóa được chứng từ Nháp");
  }
  const refs = await findSubmittedReferences(client, tenantId, def.name, id);
  if (refs.length > 0) {
    throw new KernelError(
      "LINKED_DOCUMENTS",
      `Không xóa được vì còn chứng từ đã ghi sổ tham chiếu: ${refs
        .map((r) => `${r.doctype} ${r.name}`)
        .join(", ")}`,
    );
  }
  await client.query("DELETE FROM document WHERE tenant_id = $1 AND id = $2", [tenantId, id]);
  await writeAudit(client, {
    tenantId, doctype: def.name, documentId: id, documentName: current.name,
    action: "delete", actorId: current.ownerId, diff: diffData(current.data, {}),
  });
}
