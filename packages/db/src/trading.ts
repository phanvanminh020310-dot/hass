import { calculateTaxes, Decimal, KernelError, type ChargeType } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import {
  registerHooks, type DocumentHooks, type DocumentRecord,
} from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getTradingSetting } from "./trading-setting.js";
import { assertPoApproved } from "./trading-approval.js";
import { getBin } from "./stock.js";
import { reservedQty } from "./stock-reservation.js";
import { getCustomer, getSupplier } from "./parties.js";
import {
  resolveItemRef, resolveStockCompany, resolveWarehouseRef, setDocProjection,
} from "./stock-entry.js";
import {
  releaseSalesOrderReservations, reserveForSalesOrder,
} from "./trading-reservation.js";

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

/**
 * M7-T05: hạn mức tín dụng + tồn khả dụng khi tạo SO.
 * Exposure = dư nợ hóa đơn (payment ledger) + SO đã ghi sổ chưa xuất hóa
 * đơn (phần chưa bill) + đơn này. Block chặn, Warn ghi cảnh báo, Ignore bỏ.
 * Thiếu tồn khả dụng chỉ cảnh báo (đơn vẫn ghi sổ, reservation giữ phần có).
 */
async function checkSalesOrderLimits(
  doc: DocumentRecord, client: PoolClient,
): Promise<void> {
  const tenantId = doc.tenantId;
  const customerName = str(doc.data["customer"]) ?? "";
  const customer = await getCustomer(client, tenantId, customerName);
  const limit = new Decimal(customer?.creditLimit ?? "0");
  const setting = await getTradingSetting(client, tenantId);
  if (limit.gt(0) && setting.creditLimitAction !== "Ignore") {
    const invoiced = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(p.amount_in_company_currency),0)::text AS total
       FROM payment_ledger_entry p
       JOIN document d ON d.tenant_id=p.tenant_id
         AND d.doctype=p.against_voucher_type AND d.name=p.against_voucher_id
       WHERE p.tenant_id=$1 AND d.doctype='Sales Invoice' AND d.docstatus=1
         AND d.data->>'customer'=$2`,
      [tenantId, customerName]);
    const openOrders = await client.query<{ data: Record<string, unknown> }>(
      `SELECT data FROM document
       WHERE tenant_id=$1 AND doctype='Sales Order' AND docstatus=1
         AND data->>'customer'=$2 AND id<>$3`,
      [tenantId, customerName, doc.id]);
    let exposure = new Decimal(invoiced.rows[0]?.total ?? "0");
    for (const row of openOrders.rows) {
      const grand = new Decimal(decStr(row.data["grand_total"]));
      const perBilled = new Decimal(decStr(row.data["per_billed"]));
      exposure = exposure.plus(
        grand.times(new Decimal(1).minus(perBilled.div(100))));
    }
    exposure = exposure.plus(decStr(doc.data["grand_total"]));
    if (exposure.gt(limit)) {
      const message = `Vượt hạn mức tín dụng: tổng phơi nhiễm ${exposure.toString()} > hạn mức ${limit.toString()}`;
      if (setting.creditLimitAction === "Block") {
        throw new KernelError("VALIDATION", message,
          { customer: "Vượt hạn mức tín dụng" });
      }
      doc.data["credit_warning"] = message;
    }
  }
  // Tồn khả dụng theo dòng (kho dòng hoặc kho mặc định), bỏ dropship.
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const lines = await listChildren(client, tenantId, doc.id, "items");
  const warnings: string[] = [];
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
    const qty = new Decimal(decStr(line.data["qty"]));
    if (available.lt(qty)) {
      warnings.push(
        `${item.itemCode}: khả dụng ${available.toString()} < đặt ${qty.toString()}`);
    }
  }
  if (warnings.length > 0) {
    doc.data["stock_warning"] = `Thiếu tồn khả dụng: ${warnings.join("; ")}`;
  }
  await client.query(
    "UPDATE document SET data = $3 WHERE tenant_id = $1 AND id = $2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
}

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
      if (doctype === "Sales Order") await checkSalesOrderLimits(doc, client);
      if (doctype === "Purchase Order") {
        await assertPoApproved(client, doc);
        await client.query(
          "UPDATE document SET data = $3 WHERE tenant_id = $1 AND id = $2",
          [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
      }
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
      if (doctype === "Quotation" && str(doc.data["opportunity"])) {
        await client.query(
          `UPDATE document
           SET data = data || '{"status":"Đã báo giá","sales_stage":"Báo giá"}'::jsonb,
               updated_at = now()
           WHERE tenant_id=$1 AND doctype='Opportunity' AND name=$2
             AND docstatus=1`,
          [doc.tenantId, str(doc.data["opportunity"])]);
      }
      if (doctype === "Supplier Quotation") {
        const lines = await listChildren(client, doc.tenantId, doc.id, "items");
        const rfqId = lines.map((l) => str(l.data["source_id"]))
          .find((id, i) => id && str(lines[i]?.data["source_doctype"])
            === "Request for Quotation");
        if (rfqId) {
          const suppliers = await listChildren(
            client, doc.tenantId, rfqId, "suppliers");
          await syncChildren(client, doc.tenantId, rfqId, "suppliers",
            suppliers.map((row) => ({
              id: row.id,
              data: str(row.data["supplier"]) === str(doc.data["supplier"])
                ? { ...row.data, quote_status: "Đã báo giá" } : row.data,
            })));
        }
      }
      await emitOutbox(client, doc.tenantId, "trading.submitted", {
        doctype, name: doc.name,
        grandTotal: str(doc.data["grand_total"]) ?? "0",
      });
    },
    onCancel: async (doc, client) => {
      if (doctype === "Sales Order") {
        await releaseSalesOrderReservations(client, doc.tenantId, doc.name, "Released");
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
