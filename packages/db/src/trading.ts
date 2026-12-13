import { calculateTaxes, Decimal, KernelError, type ChargeType } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import {
  registerHooks, type DocumentHooks, type DocumentRecord,
} from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getCustomer, getSupplier } from "./parties.js";
import {
  resolveItemRef, resolveStockCompany, resolveWarehouseRef, setDocProjection,
} from "./stock-entry.js";
import { getBin } from "./stock.js";
import { reserveStock, reservedQty } from "./stock-reservation.js";

/**
 * Controller mua/bán (M7): tổng tiền server tính bằng tax engine (P1),
 * trạng thái vòng đời, reservation tự động khi Sales Order ghi sổ.
 * Không ghi GL/kho ở chứng từ đơn hàng — ledger ở DN/PR/SI/PI.
 */
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const decStr = (v: unknown): string =>
  typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0";

export const TRADING_DOCTYPES = [
  "Quotation", "Sales Order", "Request for Quotation",
  "Supplier Quotation", "Purchase Order",
] as const;

const INITIAL_STATUS: Record<string, string> = {
  "Quotation": "Đã gửi",
  "Sales Order": "Chờ giao và xuất hóa đơn",
  "Request for Quotation": "Chờ báo giá",
  "Supplier Quotation": "Đã gửi",
  "Purchase Order": "Chờ nhận hàng và hóa đơn",
};

async function computeTotals(
  doc: DocumentRecord, client: PoolClient,
): Promise<void> {
  const tenantId = doc.tenantId;
  const lines = await listChildren(client, tenantId, doc.id, "items");
  if (lines.length === 0) {
    throw new KernelError("VALIDATION", "Chứng từ chưa có dòng hàng",
      { items: "Bắt buộc" });
  }
  for (const line of lines) {
    if (new Decimal(decStr(line.data["qty"])).lte(0)) {
      throw new KernelError("VALIDATION",
        "Số lượng dòng hàng phải lớn hơn 0", { qty: decStr(line.data["qty"]) });
    }
    await resolveItemRef(client, tenantId, line.data["item_code"]);
  }
  const taxRows = await listChildren(client, tenantId, doc.id, "taxes");
  const calculation = calculateTaxes({
    items: lines.map((row) => ({
      qty: decStr(row.data["qty"]), rate: decStr(row.data["rate"]),
    })),
    taxes: taxRows.map((row) => ({
      chargeType: (str(row.data["charge_type"]) ?? "ON_NET_TOTAL") as ChargeType,
      rate: decStr(row.data["rate"]), amount: decStr(row.data["tax_amount"]),
      ...(typeof row.data["row_id"] === "number" ? { rowId: row.data["row_id"] } : {}),
      includedInPrintRate: row.data["included_in_print_rate"] === true,
      addDeduct: row.data["add_deduct"] === "Deduct" ? "Deduct" as const : "Add" as const,
    })),
    precision: 2,
  });
  await syncChildren(client, tenantId, doc.id, "items",
    lines.map((row, i) => ({
      id: row.id,
      data: { ...row.data, amount: calculation.items[i]?.amount ?? "0" },
    })));
  if (taxRows.length > 0) {
    await syncChildren(client, tenantId, doc.id, "taxes",
      taxRows.map((row, i) => ({
        id: row.id,
        data: { ...row.data, tax_amount: calculation.taxes[i]?.amount ?? "0" },
      })));
  }
  doc.data["total_amount"] = calculation.netTotal;
  doc.data["grand_total"] = calculation.grandTotal;
  await client.query(
    "UPDATE document SET data = $3 WHERE tenant_id = $1 AND id = $2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
}

/** Giữ chỗ tồn khả dụng cho SO (không chặn đơn khi thiếu tồn, như ERPNext). */
async function reserveForSalesOrder(
  doc: DocumentRecord, client: PoolClient,
): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const lines = await listChildren(client, tenantId, doc.id, "items");
  for (const line of lines) {
    if (line.data["delivered_by_supplier"] === true) continue;
    const warehouseRef = str(line.data["warehouse"]) ?? str(doc.data["warehouse"]);
    if (!warehouseRef) continue;
    const item = await resolveItemRef(client, tenantId, line.data["item_code"]);
    const warehouse = await resolveWarehouseRef(
      client, tenantId, company.id, warehouseRef, "Kho giao hàng");
    const bin = await getBin(client, tenantId, item.id, warehouse.id);
    const available = new Decimal(bin?.actualQty ?? "0")
      .minus(await reservedQty(client, tenantId, item.id, warehouse.id));
    const qty = Decimal.min(new Decimal(decStr(line.data["qty"])), available);
    if (qty.gt(0)) {
      await reserveStock(client, tenantId, {
        companyId: company.id, itemId: item.id, warehouseId: warehouse.id,
        qty: qty.toString(),
        reservedAgainstType: "Sales Order", reservedAgainstName: doc.name,
      });
    }
  }
}

async function releaseSalesOrderReservations(
  doc: DocumentRecord, client: PoolClient, status: "Released" | "Fulfilled",
  qty?: string,
): Promise<void> {
  if (qty === undefined) {
    await client.query(
      `UPDATE stock_reservation SET status = $3, updated_at = now()
       WHERE tenant_id = $1 AND reserved_against_type = 'Sales Order'
         AND reserved_against_name = $2 AND status = 'Active'`,
      [doc.tenantId, doc.name, status]);
    return;
  }
  // Giao một phần: giảm dần reservation Active theo thứ tự tạo.
  let remaining = new Decimal(qty);
  const rows = await client.query<{ id: string; qty: string }>(
    `SELECT id, qty::text FROM stock_reservation
     WHERE tenant_id = $1 AND reserved_against_type = 'Sales Order'
       AND reserved_against_name = $2 AND status = 'Active' ORDER BY created_at`,
    [doc.tenantId, doc.name]);
  for (const row of rows.rows) {
    if (remaining.lte(0)) break;
    const held = new Decimal(row.qty);
    if (held.lte(remaining)) {
      await client.query(
        "UPDATE stock_reservation SET status='Fulfilled', updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, row.id]);
      remaining = remaining.minus(held);
    } else {
      await client.query(
        "UPDATE stock_reservation SET qty = $3, updated_at = now() WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, row.id, held.minus(remaining).toString()]);
      remaining = new Decimal(0);
    }
  }
}

export { releaseSalesOrderReservations };

function hooksFor(doctype: string): DocumentHooks {
  return {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!str(doc.data["posting_date"])) {
        throw new KernelError("VALIDATION", "Thiếu ngày chứng từ",
          { posting_date: "Bắt buộc" });
      }
      const customer = str(doc.data["customer"]);
      if (customer && !(await getCustomer(client, doc.tenantId, customer))) {
        throw new KernelError("VALIDATION",
          `Khách hàng không tồn tại: ${customer}`, { customer });
      }
      const supplier = str(doc.data["supplier"]);
      if (supplier && !(await getSupplier(client, doc.tenantId, supplier))) {
        throw new KernelError("VALIDATION",
          `Nhà cung cấp không tồn tại: ${supplier}`, { supplier });
      }
    },
    beforeSubmit: async (doc, client) => {
      if (doctype !== "Request for Quotation") await computeTotals(doc, client);
      else {
        const lines = await listChildren(client, doc.tenantId, doc.id, "items");
        if (lines.length === 0) {
          throw new KernelError("VALIDATION", "RFQ chưa có dòng hàng",
            { items: "Bắt buộc" });
        }
      }
    },
    onSubmit: async (doc, client) => {
      await setDocProjection(client, doc, {
        status: INITIAL_STATUS[doctype] ?? "Đã ghi sổ",
        ...(doctype === "Sales Order"
          ? { per_delivered: "0", per_billed: "0" } : {}),
        ...(doctype === "Purchase Order"
          ? { per_received: "0", per_billed: "0" } : {}),
        ...(doctype === "Quotation" || doctype === "Supplier Quotation"
          || doctype === "Request for Quotation" ? { per_ordered: "0" } : {}),
      });
      if (doctype === "Sales Order") await reserveForSalesOrder(doc, client);
      await emitOutbox(client, doc.tenantId, "trading.submitted", {
        doctype, name: doc.name,
        grandTotal: str(doc.data["grand_total"]) ?? "0",
      });
    },
    onCancel: async (doc, client) => {
      if (doctype === "Sales Order") {
        await releaseSalesOrderReservations(doc, client, "Released");
      }
      await setDocProjection(client, doc, { status: "Đã hủy" });
      await emitOutbox(client, doc.tenantId, "trading.cancelled",
        { doctype, name: doc.name });
    },
  };
}

export function registerTradingHooks(): void {
  for (const doctype of TRADING_DOCTYPES) registerHooks(doctype, hooksFor(doctype));
}
