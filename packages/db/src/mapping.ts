import { Decimal, KernelError, remainingQty } from "@hass/core";
import {
  deliveryNoteDef, materialRequestDef, purchaseInvoiceDef, purchaseOrderDef,
  opportunityDef, purchaseReceiptDef, quotationDef, requestForQuotationDef,
  salesInvoiceDef,
  salesOrderDef, stockEntryDef, supplierQuotationDef, type DocTypeDef,
} from "@hass/meta";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import {
  createDocument, getDocument, type DocumentRecord,
} from "./lifecycle.js";
import { processedQtyForLine, refreshDocumentLinks } from "./links.js";

/**
 * Document mapper (§4.10): tạo chứng từ đích (nháp) từ chứng từ nguồn đã
 * ghi sổ, copy header/dòng theo bảng ánh xạ, qty mặc định = còn lại chưa
 * xử lý, giữ source refs + root order line cho status updater.
 */
export const MAPPABLE_DOCTYPES: Record<string, DocTypeDef> = {
  "Quotation": quotationDef, "Sales Order": salesOrderDef,
  "Delivery Note": deliveryNoteDef, "Sales Invoice": salesInvoiceDef,
  "Request for Quotation": requestForQuotationDef,
  "Supplier Quotation": supplierQuotationDef,
  "Purchase Order": purchaseOrderDef, "Purchase Receipt": purchaseReceiptDef,
  "Purchase Invoice": purchaseInvoiceDef, "Material Request": materialRequestDef,
  "Stock Entry": stockEntryDef, "Opportunity": opportunityDef,
};

interface MapRule {
  /** full: mỗi đích nhận đủ qty (RFQ→nhiều SQ); remaining: trừ đã xử lý. */
  qtyBasis: "remaining" | "full";
  /** Chỉ lấy dòng dropship (SO→PO giao thẳng). */
  dropshipOnly?: boolean;
}

export const MAP_RULES: Record<string, MapRule> = {
  "Quotation->Sales Order": { qtyBasis: "remaining" },
  "Opportunity->Quotation": { qtyBasis: "full" },
  "Sales Order->Delivery Note": { qtyBasis: "remaining" },
  "Sales Order->Sales Invoice": { qtyBasis: "remaining" },
  "Delivery Note->Sales Invoice": { qtyBasis: "remaining" },
  "Sales Order->Purchase Order": { qtyBasis: "remaining", dropshipOnly: true },
  "Request for Quotation->Supplier Quotation": { qtyBasis: "full" },
  "Supplier Quotation->Purchase Order": { qtyBasis: "remaining" },
  "Purchase Order->Purchase Receipt": { qtyBasis: "remaining" },
  "Purchase Order->Purchase Invoice": { qtyBasis: "remaining" },
  "Purchase Receipt->Purchase Invoice": { qtyBasis: "remaining" },
  "Material Request->Purchase Order": { qtyBasis: "remaining" },
  "Material Request->Request for Quotation": { qtyBasis: "full" },
  "Material Request->Stock Entry": { qtyBasis: "remaining" },
};

export function mapTargetsFor(sourceDoctype: string): string[] {
  return Object.keys(MAP_RULES)
    .filter((key) => key.startsWith(`${sourceDoctype}->`))
    .map((key) => key.split("->")[1] as string);
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const dec = (v: unknown): Decimal =>
  new Decimal(typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0");

export interface MapDocumentInput {
  sourceId: string;
  targetDoctype: string;
  ownerId: string;
  /** Ghi đè header đích (posting_date, supplier cho MR→PO/RFQ→SQ...). */
  extraData?: Record<string, unknown>;
  /** Qty đích theo id dòng nguồn; mặc định còn lại. */
  qtyByLine?: Record<string, string>;
}

export async function mapDocument(
  client: PoolClient, tenantId: string, input: MapDocumentInput,
): Promise<DocumentRecord> {
  const source = await getDocument(client, tenantId, input.sourceId);
  const rule = MAP_RULES[`${source.doctype}->${input.targetDoctype}`];
  const targetDef = MAPPABLE_DOCTYPES[input.targetDoctype];
  if (!rule || !targetDef) {
    throw new KernelError("VALIDATION",
      `Không hỗ trợ tạo ${input.targetDoctype} từ ${source.doctype}`,
      { target: input.targetDoctype });
  }
  if (source.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID",
      "Chỉ tạo chứng từ đích từ chứng từ nguồn đã ghi sổ");
  }
  const sourceLines = await listChildren(client, tenantId, source.id, "items");
  const lines: Record<string, unknown>[] = [];
  for (const line of sourceLines) {
    if (rule.dropshipOnly && line.data["delivered_by_supplier"] !== true) continue;
    const sourceQty = dec(line.data["qty"]);
    let qty: Decimal;
    const requested = input.qtyByLine?.[line.id];
    if (requested !== undefined) {
      qty = new Decimal(requested);
    } else if (rule.qtyBasis === "full") {
      qty = sourceQty;
    } else {
      const processed = await processedQtyForLine(
        client, tenantId, line.id, [input.targetDoctype]);
      qty = new Decimal(remainingQty(sourceQty.toString(), processed));
    }
    if (qty.lte(0)) continue;
    const rate = dec(line.data["rate"] ?? line.data["basic_rate"]);
    const warehouse = str(line.data["warehouse"])
      ?? str(line.data["source_warehouse"]) ?? str(line.data["target_warehouse"])
      ?? str(source.data["warehouse"]);
    const mapped: Record<string, unknown> = {
      item_code: line.data["item_code"],
      ...(str(line.data["item_name"]) ? { item_name: line.data["item_name"] } : {}),
      qty: qty.toString(),
      ...(str(line.data["uom"]) ? { uom: line.data["uom"] } : {}),
      amount: qty.times(rate).toString(),
      source_doctype: source.doctype, source_name: source.name,
      source_id: source.id, source_line_id: line.id,
    };
    if (input.targetDoctype === "Delivery Note") {
      if (warehouse) mapped["source_warehouse"] = warehouse;
      mapped["basic_rate"] = rate.toString();
    } else if (input.targetDoctype === "Purchase Receipt"
      || input.targetDoctype === "Stock Entry") {
      if (warehouse) mapped["target_warehouse"] = warehouse;
      mapped["basic_rate"] = rate.toString();
    } else {
      mapped["rate"] = rate.toString();
      if (warehouse) mapped["warehouse"] = warehouse;
    }
    for (const key of ["delivery_date", "delivered_by_supplier", "supplier",
      "batch_no", "serial_no", "expiry_date"]) {
      if (line.data[key] !== undefined) mapped[key] = line.data[key];
    }
    // Root order line: nguồn là SO/PO thì gốc là chính nó, không thì kế thừa.
    if (source.doctype === "Sales Order") {
      mapped["sales_order_id"] = source.id;
      mapped["sales_order_line_id"] = line.id;
    } else if (source.doctype === "Purchase Order") {
      mapped["purchase_order_id"] = source.id;
      mapped["purchase_order_line_id"] = line.id;
    } else {
      for (const key of ["sales_order_id", "sales_order_line_id",
        "purchase_order_id", "purchase_order_line_id",
        "material_request_id", "material_request_line_id"]) {
        if (str(line.data[key])) mapped[key] = line.data[key];
      }
    }
    if (source.doctype === "Material Request") {
      mapped["material_request_id"] = source.id;
      mapped["material_request_line_id"] = line.id;
    }
    lines.push(mapped);
  }
  if (lines.length === 0) {
    throw new KernelError("VALIDATION",
      `${source.doctype} ${source.name} không còn số lượng để tạo ${input.targetDoctype}`,
      { items: "Đã xử lý hết" });
  }
  const today = new Date().toISOString().slice(0, 10);
  const header: Record<string, unknown> = {
    company: source.data["company"],
    posting_date: today,
    status: "Nháp",
  };
  for (const key of ["customer", "supplier", "warehouse", "currency", "remarks",
    "delivery_date", "schedule_date"]) {
    if (source.data[key] !== undefined) header[key] = source.data[key];
  }
  if (source.doctype === "Opportunity") header["opportunity"] = source.name;
  if (input.targetDoctype === "Stock Entry") {
    header["stock_entry_type"] = "Material Transfer";
  }
  if (input.targetDoctype === "Sales Invoice"
    || input.targetDoctype === "Purchase Invoice") {
    header["due_date"] = today;
  }
  Object.assign(header, input.extraData ?? {});
  const target = await createDocument(
    client, tenantId, targetDef, header, input.ownerId);
  await syncChildren(client, tenantId, target.id, "items",
    lines.map((data) => ({ data })));
  // Copy dòng thuế khi cả hai chứng từ đều có bảng taxes.
  const targetHasTaxes = targetDef.fields
    .some((f) => f.fieldname === "taxes" && f.fieldtype === "Table");
  if (targetHasTaxes) {
    const taxes = await listChildren(client, tenantId, source.id, "taxes");
    if (taxes.length > 0) {
      await syncChildren(client, tenantId, target.id, "taxes",
        taxes.map((row) => ({ data: { ...row.data } })));
    }
  }
  await refreshDocumentLinks(client, tenantId, target);
  return getDocument(client, tenantId, target.id);
}
