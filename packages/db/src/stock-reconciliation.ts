import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getBin } from "./stock.js";
import { parseSerialNos, postStockDetailed } from "./stock-batch.js";
import {
  accountOrDefault, cancelStockVoucher, postingDatetimeOf, resolveItemRef,
  resolveStockCompany, resolveWarehouseRef, setDocProjection, stockDecField,
  stockStr,
} from "./stock-entry.js";
import { assertNotTransitWarehouse } from "./warehouse.js";
import "./period.js";

/**
 * Kiểm kê (M6-T08): điều chỉnh tồn về số đếm. Tăng: nhập theo giá tham số
 * basic_rate (thiếu thì giá vốn hiện tại; tồn 0 mà thiếu giá → chặn).
 * Giảm: xuất theo giá vốn thực. GL đối ứng TK điều chỉnh kho. Hủy = đảo.
 */
async function submit(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const lines = await listChildren(client, tenantId, doc.id, "items");
  if (lines.length === 0) throw new KernelError("VALIDATION",
    "Phiếu kiểm kê chưa có dòng hàng", { items: "Bắt buộc" });
  const stockAccount = await accountOrDefault(client, tenantId, company.id,
    undefined, company.stock, "Hàng tồn kho (Stock In Hand)");
  const datetime = postingDatetimeOf(doc);
  const date = stockStr(doc.data["posting_date"]) as string;
  let total = new Decimal(0);
  let reposting = false;
  const results: { id: string; data: Record<string, unknown> }[] = [];

  for (const row of lines) {
    const item = await resolveItemRef(client, tenantId, row.data["item_code"]);
    const counted = stockDecField(row.data, "qty");
    if (counted.lt(0)) throw new KernelError("VALIDATION",
      "Số đếm không được âm", { qty: counted.toString() });
    const warehouse = await resolveWarehouseRef(client, tenantId, company.id,
      row.data["target_warehouse"] ?? row.data["source_warehouse"]
        ?? row.data["warehouse"] ?? doc.data["warehouse"], "Kho kiểm kê");
    assertNotTransitWarehouse(warehouse);
    const bin = await getBin(client, tenantId, item.id, warehouse.id);
    const currentQty = new Decimal(bin?.actualQty ?? "0");
    const diff = counted.minus(currentQty);
    if (diff.isZero()) {
      results.push({ id: row.id, data: { ...row.data, amount: "0",
        valuation_rate: bin?.valuationRate ?? "0" } });
      continue;
    }
    const counter = await accountOrDefault(client, tenantId, company.id,
      row.data["expense_account"] ?? doc.data["expense_account"],
      company.adjustment, "Điều chỉnh kho");
    let rate: string | undefined;
    if (diff.gt(0)) {
      const paramRate = stockDecField(row.data, "basic_rate");
      const currentRate = new Decimal(bin?.valuationRate ?? "0");
      const chosen = paramRate.gt(0) ? paramRate : currentRate;
      if (chosen.lte(0)) throw new KernelError("VALIDATION",
        "Tăng tồn kiểm kê cần giá tham số basic_rate khi chưa có giá vốn",
        { basic_rate: "Bắt buộc" });
      rate = chosen.toString();
    }
    const result = await postStockDetailed(client, tenantId, {
      companyId: company.id, itemId: item.id, warehouseId: warehouse.id,
      actualQty: diff.toString(),
      ...(rate ? { incomingRate: rate } : {}),
      postingDatetime: datetime, postingDate: date,
      voucherType: "Stock Reconciliation", voucherId: doc.name,
      voucherLineId: row.id,
      ...(typeof row.data["batch_no"] === "string" && row.data["batch_no"]
        ? { batchNo: row.data["batch_no"] } : {}),
      serialNos: parseSerialNos(row.data["serial_no"]),
      ...(typeof row.data["expiry_date"] === "string" && row.data["expiry_date"]
        ? { expiryDate: row.data["expiry_date"] } : {}),
      counterAccountId: counter, stockAccountId: stockAccount,
      remarks: `Kiểm kê ${doc.name}: đếm ${counted.toString()}, sổ ${currentQty.toString()}`,
    });
    reposting = reposting || result.reposting;
    total = total.plus(result.amount);
    results.push({ id: row.id, data: { ...row.data,
      amount: result.amount.toString(), valuation_rate: result.valuationRate } });
  }
  await syncChildren(client, tenantId, doc.id, "items", results);
  await setDocProjection(client, doc, {
    status: reposting ? "Đang tính lại giá vốn (reposting)" : "Đã ghi sổ",
    total_amount: total.toString(),
  });
  await emitOutbox(client, tenantId, "stock_reconciliation.submitted",
    { name: doc.name, totalAmount: total.toString(), reposting });
}

/** Controller Stock Reconciliation (M6-T08). */
export function registerStockReconciliationHooks(): void {
  registerHooks("Stock Reconciliation", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!stockStr(doc.data["posting_date"])) throw new KernelError("VALIDATION",
        "Thiếu ngày kiểm kê", { posting_date: "Bắt buộc" });
    },
    onSubmit: submit,
    onCancel: async (doc, client) => {
      await cancelStockVoucher(client, doc.tenantId,
        "Stock Reconciliation", doc.name);
      await setDocProjection(client, doc, { status: "Đã hủy" });
      await emitOutbox(client, doc.tenantId,
        "stock_reconciliation.cancelled", { name: doc.name });
    },
  });
}
