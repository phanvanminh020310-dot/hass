import {
  assertWithinAllowance, Decimal, KernelError, percentProcessed,
} from "@hass/core";
import { getTradingSetting } from "./trading-setting.js";
export * from "./trading-setting.js";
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

/**
 * Status updater (§4.10): khi chứng từ đích submit/cancel, cập nhật
 * per_delivered/per_billed/per_received/per_ordered + status của chứng từ
 * nguồn trong cùng transaction. Dòng đích giữ source_line_id (nguồn trực
 * tiếp) và sales/purchase_order_line_id (gốc) để chuỗi SO→DN→SI cập nhật
 * cả hai chỉ số của SO.
 */
export interface ProgressRule {
  field: string;
  lineField: string;
  via: string[];
  allowance: "delivery" | "billing" | "receipt" | "none";
  label: string;
  /** Nhiều chứng từ đích cùng xử lý đủ qty (RFQ → nhiều SQ): không chặn. */
  allowMultiple?: boolean;
}

export const PROGRESS_RULES: Record<string, ProgressRule[]> = {
  "Quotation": [{ field: "per_ordered", lineField: "ordered_qty",
    via: ["Sales Order"], allowance: "none", label: "đặt hàng" }],
  "Sales Order": [
    { field: "per_delivered", lineField: "delivered_qty",
      via: ["Delivery Note"], allowance: "delivery", label: "giao hàng" },
    { field: "per_billed", lineField: "billed_qty",
      via: ["Sales Invoice"], allowance: "billing", label: "xuất hóa đơn" },
  ],
  "Delivery Note": [{ field: "per_billed", lineField: "billed_qty",
    via: ["Sales Invoice"], allowance: "billing", label: "xuất hóa đơn" }],
  "Request for Quotation": [{ field: "per_ordered", lineField: "ordered_qty",
    via: ["Supplier Quotation"], allowance: "none", label: "báo giá",
    allowMultiple: true }],
  "Supplier Quotation": [{ field: "per_ordered", lineField: "ordered_qty",
    via: ["Purchase Order"], allowance: "none", label: "đặt hàng" }],
  "Purchase Order": [
    { field: "per_received", lineField: "received_qty",
      via: ["Purchase Receipt"], allowance: "receipt", label: "nhận hàng" },
    { field: "per_billed", lineField: "billed_qty",
      via: ["Purchase Invoice"], allowance: "billing", label: "nhận hóa đơn" },
  ],
  "Purchase Receipt": [{ field: "per_billed", lineField: "billed_qty",
    via: ["Purchase Invoice"], allowance: "billing", label: "nhận hóa đơn" }],
  "Material Request": [{ field: "per_ordered", lineField: "ordered_qty",
    via: ["Purchase Order", "Stock Entry"], allowance: "none", label: "đặt hàng" }],
};

interface TargetLine {
  id: string; data: Record<string, unknown>;
}

async function targetLines(
  client: PoolClient, tenantId: string, documentId: string,
): Promise<TargetLine[]> {
  const r = await client.query<TargetLine>(
    `SELECT id, data FROM document_child
     WHERE tenant_id = $1 AND parent_id = $2 AND fieldname = 'items' ORDER BY idx`,
    [tenantId, documentId]);
  return r.rows;
}

const decOf = (v: unknown): Decimal =>
  new Decimal(typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0");
const strOf = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

/**
 * Tổng qty đã xử lý cho một dòng nguồn bởi chứng từ đích đã ghi sổ,
 * khớp theo source_line_id trực tiếp hoặc root order line.
 */
export async function processedQtyForLine(
  client: PoolClient, tenantId: string, sourceLineId: string,
  via: string[], excludeDocumentId?: string,
): Promise<string> {
  const r = await client.query<{ qty: string }>(
    `SELECT COALESCE(SUM((c.data->>'qty')::numeric),0)::text AS qty
     FROM document_child c
     JOIN document d ON d.tenant_id = c.tenant_id AND d.id = c.parent_id
     WHERE c.tenant_id = $1 AND c.fieldname = 'items' AND d.docstatus = 1
       AND d.doctype = ANY($2::text[])
       AND (c.data->>'source_line_id' = $3
         OR c.data->>'sales_order_line_id' = $3
         OR c.data->>'purchase_order_line_id' = $3
         OR c.data->>'material_request_line_id' = $3)
       AND ($4::uuid IS NULL OR d.id <> $4)`,
    [tenantId, via, sourceLineId, excludeDocumentId ?? null]);
  return r.rows[0]?.qty ?? "0";
}

/** Chặn vượt allowance trước khi ghi sổ chứng từ đích (§4.10). */
export async function assertMappingAllowance(
  client: PoolClient, tenantId: string,
  target: { id: string; doctype: string },
): Promise<void> {
  const lines = await targetLines(client, tenantId, target.id);
  const setting = await getTradingSetting(client, tenantId);
  const allowanceOf = (kind: ProgressRule["allowance"]): string =>
    kind === "delivery" ? setting.overDeliveryAllowancePercent
      : kind === "billing" ? setting.overBillingAllowancePercent
        : kind === "receipt" ? setting.overReceiptAllowancePercent : "0";
  for (const line of lines) {
    const sourceDoctype = strOf(line.data["source_doctype"]);
    const sourceLineId = strOf(line.data["source_line_id"]);
    if (!sourceDoctype || !sourceLineId) continue;
    const rules = (PROGRESS_RULES[sourceDoctype] ?? [])
      .filter((rule) => rule.via.includes(target.doctype) && !rule.allowMultiple);
    if (rules.length === 0) continue;
    const src = await client.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM document_child WHERE tenant_id = $1 AND id = $2",
      [tenantId, sourceLineId]);
    if (!src.rows[0]) {
      throw new KernelError("VALIDATION",
        `Dòng nguồn không tồn tại cho ${sourceDoctype}`, { items: sourceLineId });
    }
    const sourceQty = decOf(src.rows[0].data["qty"]);
    for (const rule of rules) {
      const processed = await processedQtyForLine(
        client, tenantId, sourceLineId, rule.via, target.id);
      assertWithinAllowance({
        sourceQty: sourceQty.toString(), processedQty: processed,
        newQty: decOf(line.data["qty"]).abs().toString(),
        allowancePercent: allowanceOf(rule.allowance), label: rule.label,
      });
    }
  }
}

/** Làm mới document_link của chứng từ đích từ source refs trên dòng hàng. */
export async function refreshDocumentLinks(
  client: PoolClient, tenantId: string,
  target: { id: string; doctype: string },
): Promise<void> {
  await client.query(
    "DELETE FROM document_link WHERE tenant_id = $1 AND to_id = $2 AND from_line_id IS NOT NULL",
    [tenantId, target.id]);
  for (const line of await targetLines(client, tenantId, target.id)) {
    const sourceDoctype = strOf(line.data["source_doctype"]);
    const sourceId = strOf(line.data["source_id"]);
    if (!sourceDoctype || !sourceId) continue;
    await createLink(client, tenantId, {
      fromDoctype: sourceDoctype, fromId: sourceId,
      ...(strOf(line.data["source_line_id"]) !== undefined
        ? { fromLineId: strOf(line.data["source_line_id"]) as string } : {}),
      toDoctype: target.doctype, toId: target.id, toLineId: line.id,
      qty: decOf(line.data["qty"]).toString(),
      amount: decOf(line.data["amount"]).toString(),
    });
  }
}

function statusFor(doctype: string, per: Record<string, string>): string {
  const n = (f: string) => new Decimal(per[f] ?? "0");
  const done = (f: string) => n(f).gte(100);
  const some = (f: string) => n(f).gt(0);
  if (doctype === "Sales Order") {
    if (done("per_delivered") && done("per_billed")) return "Hoàn thành";
    if (done("per_delivered")) return "Chờ xuất hóa đơn";
    if (done("per_billed")) return "Chờ giao hàng";
    return "Chờ giao và xuất hóa đơn";
  }
  if (doctype === "Purchase Order") {
    if (done("per_received") && done("per_billed")) return "Hoàn thành";
    if (done("per_received")) return "Chờ nhận hóa đơn";
    if (done("per_billed")) return "Chờ nhận hàng";
    return "Chờ nhận hàng và hóa đơn";
  }
  if (doctype === "Quotation" || doctype === "Supplier Quotation") {
    return done("per_ordered") ? "Đã đặt hàng" : some("per_ordered")
      ? "Đặt hàng một phần" : "Đã gửi";
  }
  if (doctype === "Material Request") {
    return done("per_ordered") ? "Đã đặt hàng" : some("per_ordered")
      ? "Đặt hàng một phần" : "Chờ đặt hàng";
  }
  if (doctype === "Delivery Note" || doctype === "Purchase Receipt") {
    return done("per_billed") ? "Đã xuất hóa đơn" : "Chờ xuất hóa đơn";
  }
  if (doctype === "Request for Quotation") {
    return done("per_ordered") ? "Đã có báo giá" : "Chờ báo giá";
  }
  return "Đã ghi sổ";
}

/** Cập nhật tiến độ + status của một chứng từ nguồn từ ledger dòng đích. */
export async function updateSourceProgress(
  client: PoolClient, tenantId: string, sourceId: string,
): Promise<Record<string, string>> {
  const doc = await client.query<{ doctype: string; docstatus: number;
    data: Record<string, unknown> }>(
    "SELECT doctype, docstatus, data FROM document WHERE tenant_id = $1 AND id = $2",
    [tenantId, sourceId]);
  const source = doc.rows[0];
  if (!source) return {};
  const rules = PROGRESS_RULES[source.doctype] ?? [];
  if (rules.length === 0) return {};
  const lines = await targetLines(client, tenantId, sourceId);
  const per: Record<string, string> = {};
  for (const rule of rules) {
    let totalSource = new Decimal(0);
    let totalProcessed = new Decimal(0);
    for (const line of lines) {
      const qty = decOf(line.data["qty"]);
      totalSource = totalSource.plus(qty);
      const processed = await processedQtyForLine(
        client, tenantId, line.id, rule.via);
      totalProcessed = totalProcessed.plus(processed);
      await client.query(
        `UPDATE document_child
         SET data = data || jsonb_build_object($3::text, $4::text)
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, line.id, rule.lineField, processed]);
    }
    per[rule.field] = percentProcessed(
      totalProcessed.toString(), totalSource.toString());
  }
  if (source.docstatus === 1) {
    const patch: Record<string, string> = { ...per, status: statusFor(source.doctype, per) };
    await client.query(
      "UPDATE document SET data = data || $3::jsonb, updated_at = now() WHERE tenant_id = $1 AND id = $2",
      [tenantId, sourceId, JSON.stringify(patch)]);
  }
  return per;
}

/**
 * Sau submit/cancel chứng từ đích: làm mới link + cập nhật mọi nguồn
 * trực tiếp và gốc (SO/PO) mà dòng hàng tham chiếu.
 */
export async function syncMappingAfterTransition(
  client: PoolClient, tenantId: string,
  target: { id: string; doctype: string },
): Promise<void> {
  await refreshDocumentLinks(client, tenantId, target);
  const sourceIds = new Set<string>();
  for (const line of await targetLines(client, tenantId, target.id)) {
    for (const key of ["source_id", "sales_order_id", "purchase_order_id",
      "material_request_id"]) {
      const id = strOf(line.data[key]);
      if (id && id !== target.id) sourceIds.add(id);
    }
  }
  for (const sourceId of sourceIds) {
    await updateSourceProgress(client, tenantId, sourceId);
  }
}
