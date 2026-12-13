import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getCustomer, getSupplier } from "./parties.js";
import {
  accountOrDefault, cancelStockVoucher, postingDatetimeOf,
  resolveItemRef, resolveStockCompany, resolveWarehouseRef, setDocProjection,
  stockDecField, stockStr,
} from "./stock-entry.js";
import { parseSerialNos, postStockDetailed } from "./stock-batch.js";
import { assertQualityInspection } from "./stock-quality.js";
import { assertNotTransitWarehouse } from "./warehouse.js";
import {
  fulfillSalesOrderReservation, restoreSalesOrderReservation,
} from "./trading-reservation.js";
import "./period.js";

/**
 * Kế toán kho vĩnh viễn (§4.7): Purchase Receipt Dr Stock In Hand /
 * Cr Stock Received But Not Billed; Delivery Note Dr COGS / Cr Stock
 * theo giá vốn thực tế từ stock ledger. Hủy = đảo SLE+GL (P2).
 */
type Kind = "Purchase Receipt" | "Delivery Note";

async function submit(doc: DocumentRecord, client: PoolClient, kind: Kind): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const isReceipt = kind === "Purchase Receipt";
  const partyName = stockStr(doc.data[isReceipt ? "supplier" : "customer"]) ?? "";
  const party = isReceipt
    ? await getSupplier(client, tenantId, partyName)
    : await getCustomer(client, tenantId, partyName);
  if (!party) throw new KernelError("VALIDATION",
    `${isReceipt ? "Nhà cung cấp" : "Khách hàng"} không tồn tại: ${partyName}`,
    { [isReceipt ? "supplier" : "customer"]: partyName });
  const lines = await listChildren(client, tenantId, doc.id, "items");
  if (lines.length === 0) throw new KernelError("VALIDATION",
    "Chứng từ chưa có dòng hàng", { items: "Bắt buộc" });
  const stockAccount = await accountOrDefault(client, tenantId, company.id,
    undefined, company.stock, "Hàng tồn kho (Stock In Hand)");
  const datetime = postingDatetimeOf(doc);
  const date = stockStr(doc.data["posting_date"]) as string;
  let total = new Decimal(0);
  let reposting = false;
  const results: { id: string; data: Record<string, unknown> }[] = [];

  for (const row of lines) {
    const item = await resolveItemRef(client, tenantId, row.data["item_code"]);
    const qty = stockDecField(row.data, "qty");
    if (qty.lte(0)) throw new KernelError("VALIDATION",
      "Số lượng dòng hàng phải lớn hơn 0", { qty: qty.toString() });
    if (!isReceipt && row.data["delivered_by_supplier"] === true) {
      // Dropship (M7): NCC giao thẳng khách, không xuất kho/ghi GL tại DN;
      // giá vốn ghi nhận qua Purchase Invoice đối ứng COGS.
      const amount = qty.times(stockDecField(row.data, "basic_rate"));
      total = total.plus(amount);
      results.push({ id: row.id, data: { ...row.data, amount: amount.toString() } });
      continue;
    }
    const warehouse = await resolveWarehouseRef(client, tenantId, company.id,
      (isReceipt ? row.data["target_warehouse"] : row.data["source_warehouse"])
        ?? row.data["warehouse"] ?? doc.data["warehouse"],
      isReceipt ? "Kho nhập" : "Kho xuất");
    assertNotTransitWarehouse(warehouse);
    await assertQualityInspection(client, tenantId, {
      itemId: item.id, itemCode: item.itemCode,
      kind: isReceipt ? "purchase" : "delivery",
      qualityInspection: row.data["quality_inspection"],
    });
    const counter = await accountOrDefault(client, tenantId, company.id,
      row.data["expense_account"],
      isReceipt ? company.srbnb : company.cogs,
      isReceipt ? "Hàng nhận chưa có hóa đơn (SRBNB)" : "Giá vốn hàng bán (COGS)");
    let rate: string | undefined;
    if (isReceipt) {
      const basicRate = stockDecField(row.data, "basic_rate");
      if (basicRate.lte(0)) throw new KernelError("VALIDATION",
        "Phiếu nhập mua phải có đơn giá nhập lớn hơn 0",
        { basic_rate: "Bắt buộc" });
      rate = basicRate.toString();
    }
    const result = await postStockDetailed(client, tenantId, {
      companyId: company.id, itemId: item.id, warehouseId: warehouse.id,
      actualQty: (isReceipt ? qty : qty.negated()).toString(),
      ...(rate ? { incomingRate: rate } : {}),
      postingDatetime: datetime, postingDate: date,
      voucherType: kind, voucherId: doc.name, voucherLineId: row.id,
      ...(typeof row.data["batch_no"] === "string" && row.data["batch_no"]
        ? { batchNo: row.data["batch_no"] } : {}),
      serialNos: parseSerialNos(row.data["serial_no"]),
      ...(typeof row.data["expiry_date"] === "string" && row.data["expiry_date"]
        ? { expiryDate: row.data["expiry_date"] } : {}),
      counterAccountId: counter, stockAccountId: stockAccount,
      remarks: `${kind} ${doc.name} - ${partyName}`,
    });
    if (result.reposting) {
      reposting = true;
      results.push({ id: row.id, data: { ...row.data } });
    } else {
      total = total.plus(result.amount);
      results.push({ id: row.id, data: { ...row.data,
        amount: result.amount.toString(), valuation_rate: result.valuationRate } });
    }
  }
  await syncChildren(client, tenantId, doc.id, "items", results);
  if (!isReceipt) await fulfillSalesOrderReservation(client, doc, lines);
  await setDocProjection(client, doc, {
    status: reposting ? "Đang tính lại giá vốn (reposting)" : "Đã ghi sổ",
    total_amount: total.toString(),
  });
  await emitOutbox(client, tenantId,
    isReceipt ? "purchase_receipt.submitted" : "delivery_note.submitted",
    { name: doc.name, party: partyName, totalAmount: total.toString(), reposting });
}

function hooksFor(kind: Kind) {
  return {
    validate: async (doc: DocumentRecord, client: PoolClient) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!stockStr(doc.data["posting_date"])) throw new KernelError("VALIDATION",
        "Thiếu ngày ghi sổ", { posting_date: "Bắt buộc" });
    },
    onSubmit: (doc: DocumentRecord, client: PoolClient) => submit(doc, client, kind),
    onCancel: async (doc: DocumentRecord, client: PoolClient) => {
      await cancelStockVoucher(client, doc.tenantId, kind, doc.name);
      if (kind === "Delivery Note") {
        await restoreSalesOrderReservation(client, doc);
      }
      await setDocProjection(client, doc, { status: "Đã hủy" });
      await emitOutbox(client, doc.tenantId,
        kind === "Purchase Receipt"
          ? "purchase_receipt.cancelled" : "delivery_note.cancelled",
        { name: doc.name });
    },
  };
}

/** Controller Purchase Receipt + Delivery Note (§4.7). */
export function registerStockReceiptDeliveryHooks(): void {
  registerHooks("Purchase Receipt", hooksFor("Purchase Receipt"));
  registerHooks("Delivery Note", hooksFor("Delivery Note"));
}
