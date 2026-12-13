import { evaluate, KernelError, type PermissionUser } from "@hass/core";
import type { DocTypeDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { getDocument } from "./lifecycle.js";

/**
 * AI Copilot tóm tắt chứng từ (M10-T04): CHỈ ĐỌC — mọi truy vấn là SELECT,
 * kiểm quyền read ở server, nội dung dựng từ dữ liệu thật, không bịa.
 */
export interface DocumentSummary {
  doctype: string;
  id: string;
  name: string;
  title: string;
  docstatus: number;
  docstatusLabel: string;
  lines: string[];
  children: { fieldname: string; rows: number }[];
  comments: number;
  auditEntries: number;
}

const DOCSTATUS_LABEL: Record<number, string> = {
  0: "Nháp", 1: "Đã ghi sổ", 2: "Đã hủy",
};

const MONEY_FIELDS = [
  "grand_total", "net_total", "total_taxes", "outstanding_amount",
  "paid_amount", "budget", "amount", "total_debit", "total_credit",
];

function formatMoney(value: string): string {
  const [intPart, decPart] = value.split(".");
  const grouped = (intPart ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decPart && Number(decPart) !== 0 ? `${grouped},${decPart}` : grouped;
}

export async function summarizeDocument(
  client: PoolClient, tenantId: string, user: PermissionUser,
  def: DocTypeDef, documentId: string,
): Promise<DocumentSummary> {
  const doc = await getDocument(client, tenantId, documentId);
  if (doc.doctype !== def.name) {
    throw new KernelError("NOT_FOUND", "Chứng từ không thuộc loại yêu cầu");
  }
  const perm = evaluate(user, def,
    { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data }, "read");
  if (!perm.allowed) {
    throw new KernelError("FORBIDDEN",
      `Không có quyền đọc chứng từ này: ${perm.reason}`);
  }

  const title = String(doc.data[def.titleField] ?? doc.name);
  const lines: string[] = [
    `${def.name} ${doc.name}: ${title}`,
    `Trạng thái vòng đời: ${DOCSTATUS_LABEL[doc.docstatus] ?? doc.docstatus}`,
  ];
  // Chỉ nêu trường thật sự có giá trị trong dữ liệu và user được thấy (permlevel).
  for (const field of def.fields) {
    if (!perm.visibleFields.includes(field.fieldname)) continue;
    const value = doc.data[field.fieldname];
    if (value === undefined || value === null || value === "") continue;
    if (field.fieldname === def.titleField) continue;
    if (MONEY_FIELDS.includes(field.fieldname) && typeof value === "string"
        && /^-?\d+(\.\d+)?$/.test(value)) {
      lines.push(`${field.label}: ${formatMoney(value)}`);
    } else if (["Data", "Select", "Link", "Date", "Datetime"].includes(field.fieldtype)) {
      lines.push(`${field.label}: ${String(value)}`);
    }
  }

  const childRows = await client.query<{ fieldname: string; n: string }>(
    `SELECT fieldname, count(*) AS n FROM document_child
     WHERE tenant_id = $1 AND parent_id = $2 GROUP BY fieldname ORDER BY fieldname`,
    [tenantId, documentId]);
  const children = childRows.rows.map((row) => ({
    fieldname: row.fieldname, rows: Number(row.n),
  }));
  for (const child of children) {
    const label = def.fields.find((f) => f.fieldname === child.fieldname)?.label
      ?? child.fieldname;
    lines.push(`${label}: ${child.rows} dòng`);
  }

  const counts = await client.query<{ comments: string; audit: string }>(
    `SELECT
       (SELECT count(*) FROM document_comment
        WHERE tenant_id = $1 AND document_id = $2) AS comments,
       (SELECT count(*) FROM audit_log
        WHERE tenant_id = $1 AND doctype = $3 AND document_id = $2) AS audit`,
    [tenantId, documentId, def.name]);
  const comments = Number(counts.rows[0]?.comments ?? "0");
  const auditEntries = Number(counts.rows[0]?.audit ?? "0");
  lines.push(`Bình luận: ${comments}; bản ghi kiểm toán: ${auditEntries}`);

  return {
    doctype: def.name, id: doc.id, name: doc.name, title,
    docstatus: doc.docstatus,
    docstatusLabel: DOCSTATUS_LABEL[doc.docstatus] ?? String(doc.docstatus),
    lines, children, comments, auditEntries,
  };
}
