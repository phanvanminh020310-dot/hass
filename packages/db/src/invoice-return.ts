import { Decimal, KernelError } from "@hass/core";
import { purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import { createDocument, getDocument, type DocumentRecord } from "./lifecycle.js";
import type { InvoiceKind } from "./invoice.js";

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}
function decStr(v: unknown): string {
  return typeof v === "string" && v ? v : typeof v === "number" ? String(v) : "0";
}

/** Trả hàng: cộng grand_total (âm) vào outstanding hóa đơn gốc; hủy thì trừ lại. */
export async function adjustOriginalOutstanding(
  client: PoolClient, tenantId: string, doc: DocumentRecord, sign: 1 | -1,
): Promise<void> {
  if (doc.data["is_return"] !== true) return;
  const against = str(doc.data["return_against"]);
  if (!against) return;
  const r = await client.query<{ id: string; data: Record<string, unknown> }>(
    "SELECT id, data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3 FOR UPDATE",
    [tenantId, doc.doctype, against]);
  const original = r.rows[0];
  if (!original) return;
  const current = new Decimal(decStr(original.data["outstanding_amount"]));
  const grand = new Decimal(decStr(doc.data["grand_total"]));
  const next = sign === 1 ? current.plus(grand) : current.minus(grand);
  original.data["outstanding_amount"] = next.toString();
  original.data["status"] = next.isZero() ? "Đã thanh toán" : "Chưa thanh toán";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, original.id, JSON.stringify(original.data)]);
}

/** Tạo credit/debit note từ hóa đơn gốc đã ghi sổ: sao chép dòng, qty âm (M4-T07). */
export async function createReturnInvoice(
  client: PoolClient, tenantId: string, kind: InvoiceKind,
  originalId: string, ownerId: string, postingDate?: string,
): Promise<DocumentRecord> {
  const original = await getDocument(client, tenantId, originalId);
  if (original.doctype !== kind) {
    throw new KernelError("VALIDATION", "Hóa đơn gốc không đúng loại", { return_against: kind });
  }
  if (original.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ trả hàng cho hóa đơn đã ghi sổ");
  }
  const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
  const data: Record<string, unknown> = {
    ...original.data,
    is_return: true,
    return_against: original.name,
    posting_date: postingDate ?? original.data["posting_date"],
    status: "Nháp",
  };
  delete data["net_total"]; delete data["total_taxes"];
  delete data["grand_total"]; delete data["outstanding_amount"];
  const created = await createDocument(client, tenantId, def, data, ownerId);
  const items = await listChildren(client, tenantId, original.id, "items");
  await syncChildren(client, tenantId, created.id, "items", items.map((row) => ({
    data: { ...row.data, qty: new Decimal(decStr(row.data["qty"])).negated().toString() },
  })));
  const taxes = await listChildren(client, tenantId, original.id, "taxes");
  await syncChildren(client, tenantId, created.id, "taxes", taxes.map((row) => ({
    data: { ...row.data },
  })));
  return created;
}
