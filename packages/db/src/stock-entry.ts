import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { listChildren, syncChildren, type ChildRow } from "./child.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { listStockLedger } from "./stock.js";
import { parseSerialNos, postStockDetailed, restoreSerialsOnCancel,
  type DetailedMovementInput, type StockPurpose } from "./stock-batch.js";
import { postStockWithRepost } from "./stock-repost.js";
import { cancelStockRepostJobs } from "./stock-repost-jobs.js";
import { assertNotTransitWarehouse, getWarehouse,
  type WarehouseRecord } from "./warehouse.js";
import "./period.js";
/** Controller chứng từ kho (§4.7): SLE + GL cùng transaction (P4), hủy = đảo (P2). */
export interface StockCompany { id: string; name: string; stock: string | null;
  cogs: string | null; srbnb: string | null; adjustment: string | null }
export const stockStr = (v: unknown) => (typeof v === "string" && v ? v : undefined);
export function stockDecField(data: Record<string, unknown>, field: string): Decimal {
  const v = data[field];
  if (v === undefined || v === null || v === "") return new Decimal(0);
  try { return new Decimal(String(v)); } catch {
    throw new KernelError("VALIDATION", `Trường ${field} không phải số hợp lệ`,
      { [field]: String(v) });
  }
}
export async function resolveStockCompany(
  client: PoolClient, tenantId: string, ref: unknown,
): Promise<StockCompany> {
  if (typeof ref !== "string" || !ref) {
    throw new KernelError("VALIDATION", "Thiếu công ty", { company: "Bắt buộc" });
  }
  const r = await client.query<{ id: string; name: string;
    stock_account_id: string | null; cogs_account_id: string | null;
    srbnb_account_id: string | null; stock_adjustment_account_id: string | null }>(
    `SELECT id, name, stock_account_id, cogs_account_id, srbnb_account_id,
       stock_adjustment_account_id FROM company
     WHERE tenant_id=$1 AND (name=$2 OR abbr=$2 OR id::text=$2) LIMIT 1`,
    [tenantId, ref]);
  const row = r.rows[0];
  if (!row) throw new KernelError("VALIDATION", `Công ty không tồn tại: ${ref}`, { company: "Không tồn tại" });
  return { id: row.id, name: row.name, stock: row.stock_account_id,
    cogs: row.cogs_account_id, srbnb: row.srbnb_account_id,
    adjustment: row.stock_adjustment_account_id };
}
export async function resolveWarehouseRef(
  client: PoolClient, tenantId: string, companyId: string,
  ref: unknown, label: string,
): Promise<WarehouseRecord> {
  const value = stockStr(ref);
  if (!value) throw new KernelError("VALIDATION", `Thiếu ${label}`, { warehouse: "Bắt buộc" });
  const r = await client.query<{ id: string }>(
    `SELECT id FROM warehouse WHERE tenant_id=$1 AND company_id=$2
       AND (code=$3 OR name=$3 OR id::text=$3) LIMIT 1`,
    [tenantId, companyId, value]);
  if (!r.rows[0]) throw new KernelError("VALIDATION", `${label} không tồn tại: ${value}`, { warehouse: value });
  return getWarehouse(client, tenantId, r.rows[0].id);
}
export async function resolveItemRef(
  client: PoolClient, tenantId: string, ref: unknown,
): Promise<{ id: string; itemCode: string; name: string }> {
  const value = stockStr(ref);
  if (!value) throw new KernelError("VALIDATION", "Thiếu mã hàng", { item_code: "Bắt buộc" });
  const r = await client.query<{ id: string; item_code: string; name: string }>(
    `SELECT id, item_code, name FROM item WHERE tenant_id=$1
       AND (item_code=$2 OR id::text=$2) LIMIT 1`, [tenantId, value]);
  if (!r.rows[0]) throw new KernelError("VALIDATION", `Mặt hàng không tồn tại: ${value}`, { item_code: value });
  return { id: r.rows[0].id, itemCode: r.rows[0].item_code, name: r.rows[0].name };
}
export async function accountOrDefault(
  client: PoolClient, tenantId: string, companyId: string,
  ref: unknown, fallback: string | null, label: string,
): Promise<string> {
  const value = stockStr(ref);
  if (value) return (await findAccount(client, tenantId, companyId, value)).id;
  if (fallback) return fallback;
  throw new KernelError("VALIDATION", `Chưa cấu hình tài khoản mặc định: ${label}`, { account: label });
}
export function postingDatetimeOf(doc: DocumentRecord): string {
  const date = stockStr(doc.data["posting_date"]);
  if (!date) throw new KernelError("VALIDATION", "Thiếu ngày ghi sổ", { posting_date: "Bắt buộc" });
  const time = stockStr(doc.data["posting_time"]) ?? "12:00";
  return `${date}T${time.length === 5 ? `${time}:00` : time}+07:00`;
}
export async function setDocProjection(client: PoolClient,
  doc: DocumentRecord, patch: Record<string, unknown>): Promise<void> {
  Object.assign(doc.data, patch);
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
}
/** Hủy chứng từ kho: hủy job repost đang chờ + đảo mọi SLE chưa đảo (P2). */
export async function cancelStockVoucher(client: PoolClient, tenantId: string,
  voucherType: string, voucherId: string): Promise<void> {
  await cancelStockRepostJobs(client, tenantId, voucherType, voucherId);
  const entries = await listStockLedger(client, tenantId,
    { voucherType, voucherId, limit: 10000 });
  const reversedIds = new Set(entries.map((e) => e.reversesEntryId).filter(Boolean));
  const now = new Date().toISOString();
  for (const entry of [...entries].reverse()) {
    if (entry.reversesEntryId || reversedIds.has(entry.id)) continue;
    const qty = new Decimal(entry.actualQty);
    const unit = new Decimal(entry.stockValueDifference).abs()
      .div(qty.abs()).toString();
    await postStockWithRepost(client, tenantId, {
      companyId: entry.companyId, itemId: entry.itemId,
      warehouseId: entry.warehouseId, actualQty: qty.negated().toString(),
      ...(qty.gt(0) ? { outgoingRate: unit } : { incomingRate: unit }),
      postingDatetime: now, postingDate: now.slice(0, 10),
      voucherType, voucherId,
      ...(entry.voucherLineId ? { voucherLineId: entry.voucherLineId } : {}),
      ...(entry.batchId ? { batchId: entry.batchId } : {}),
      serialIds: entry.serialIds, reversesEntryId: entry.id,
      ...(entry.counterAccountId ? { counterAccountId: entry.counterAccountId } : {}),
      ...(entry.stockAccountId ? { stockAccountId: entry.stockAccountId } : {}),
      remarks: `Đảo chứng từ kho ${voucherId} khi hủy`,
    }, { syncLimit: Number.MAX_SAFE_INTEGER });
    await restoreSerialsOnCancel(client, tenantId, entry);
  }
}
type LineResult = { row: ChildRow; amount: Decimal; valuationRate: string };
async function postLine(client: PoolClient, doc: DocumentRecord,
  company: StockCompany, input: DetailedMovementInput, forceSync = false) {
  // Transfer/manufacture ghi đồng bộ kể cả >500 entry (cần giá vốn chân xuất).
  void company;
  return postStockDetailed(client, doc.tenantId, { ...input, forceSync });
}
async function submitStockEntry(doc: DocumentRecord,
  client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const type = stockStr(doc.data["stock_entry_type"]) ?? "";
  const lines = await listChildren(client, tenantId, doc.id, "items");
  if (lines.length === 0) throw new KernelError("VALIDATION", "Phiếu kho chưa có dòng hàng", { items: "Bắt buộc" });
  const stockAccount = await accountOrDefault(client, tenantId, company.id,
    undefined, company.stock, "Hàng tồn kho (Stock In Hand)");
  const datetime = postingDatetimeOf(doc);
  const date = stockStr(doc.data["posting_date"]) as string;
  const results: LineResult[] = [];
  let reposting = false;
  let total = new Decimal(0);
  const addToTransit = doc.data["add_to_transit"] === true;
  const base = async (row: ChildRow) => {
    const item = await resolveItemRef(client, tenantId, row.data["item_code"]);
    const qty = stockDecField(row.data, "qty");
    if (qty.lte(0)) throw new KernelError("VALIDATION", "Số lượng dòng hàng phải lớn hơn 0", { qty: qty.toString() });
    return { item, qty };
  };
  const counterOf = (row: ChildRow, fallback: string | null, label: string) =>
    accountOrDefault(client, tenantId, company.id,
      row.data["expense_account"], fallback, label);
  const movement = (row: ChildRow, itemId: string, warehouseId: string,
    actualQty: Decimal, counter: string, rate?: string,
    purpose?: StockPurpose): DetailedMovementInput => ({
      companyId: company.id, itemId, warehouseId,
      actualQty: actualQty.toString(),
      ...(rate !== undefined
        ? (actualQty.gt(0) ? { incomingRate: rate } : { outgoingRate: rate }) : {}),
      postingDatetime: datetime, postingDate: date,
      voucherType: "Stock Entry", voucherId: doc.name, voucherLineId: row.id,
      ...(typeof row.data["batch_no"] === "string" && row.data["batch_no"]
        ? { batchNo: row.data["batch_no"] } : {}),
      serialNos: parseSerialNos(row.data["serial_no"]),
      ...(typeof row.data["expiry_date"] === "string" && row.data["expiry_date"]
        ? { expiryDate: row.data["expiry_date"] } : {}),
      ...(purpose ? { purpose } : {}),
      counterAccountId: counter, stockAccountId: stockAccount,
      remarks: `${type} ${doc.name}`,
    });
  if (type === "Manufacture") {
    const consumed = lines.filter((r) => r.data["is_finished_item"] !== true);
    const finished = lines.filter((r) => r.data["is_finished_item"] === true);
    if (consumed.length === 0 || finished.length === 0) {
      throw new KernelError("VALIDATION", "Manufacture cần dòng nguyên liệu và dòng thành phẩm (is_finished_item)",
        { items: "Thiếu nguyên liệu/thành phẩm" });
    }
    let consumedCost = new Decimal(0);
    for (const row of consumed) {
      const { item, qty } = await base(row);
      const wh = await resolveWarehouseRef(client, tenantId, company.id,
        row.data["source_warehouse"] ?? doc.data["from_warehouse"], "Kho xuất");
      assertNotTransitWarehouse(wh);
      const counter = await counterOf(row, company.adjustment, "Điều chỉnh kho");
      const r = await postLine(client, doc, company,
        movement(row, item.id, wh.id, qty.negated(), counter), true);
      reposting = reposting || r.reposting;
      consumedCost = consumedCost.plus(r.amount);
      results.push({ row, amount: r.amount, valuationRate: r.valuationRate });
    }
    const finishedQty = finished.reduce(
      (s, r) => s.plus(stockDecField(r.data, "qty")), new Decimal(0));
    for (const row of finished) {
      const { item, qty } = await base(row);
      const wh = await resolveWarehouseRef(client, tenantId, company.id,
        row.data["target_warehouse"] ?? doc.data["to_warehouse"], "Kho nhập");
      assertNotTransitWarehouse(wh);
      const counter = await counterOf(row, company.adjustment, "Điều chỉnh kho");
      const rate = finishedQty.isZero() ? "0"
        : consumedCost.div(finishedQty).toString();
      const r = await postLine(client, doc, company,
        movement(row, item.id, wh.id, qty, counter, rate), true);
      reposting = reposting || r.reposting;
      results.push({ row, amount: r.amount, valuationRate: r.valuationRate });
    }
    total = consumedCost;
  } else {
    for (const row of lines) {
      const { item, qty } = await base(row);
      if (type === "Material Receipt") {
        const rate = stockDecField(row.data, "basic_rate");
        if (rate.lte(0)) throw new KernelError("VALIDATION", "Nhập kho phải có đơn giá nhập lớn hơn 0", { basic_rate: "Bắt buộc" });
        const wh = await resolveWarehouseRef(client, tenantId, company.id,
          row.data["target_warehouse"] ?? doc.data["to_warehouse"], "Kho nhập");
        assertNotTransitWarehouse(wh);
        const counter = await counterOf(row, company.adjustment, "Điều chỉnh kho");
        const r = await postLine(client, doc, company,
          movement(row, item.id, wh.id, qty, counter, rate.toString()));
        reposting = reposting || r.reposting;
        total = total.plus(r.amount);
        results.push({ row, amount: r.amount, valuationRate: r.valuationRate });
      } else if (type === "Material Issue") {
        const wh = await resolveWarehouseRef(client, tenantId, company.id,
          row.data["source_warehouse"] ?? doc.data["from_warehouse"], "Kho xuất");
        assertNotTransitWarehouse(wh);
        const counter = await counterOf(row, company.adjustment, "Điều chỉnh kho");
        const r = await postLine(client, doc, company,
          movement(row, item.id, wh.id, qty.negated(), counter));
        reposting = reposting || r.reposting;
        total = total.plus(r.amount);
        results.push({ row, amount: r.amount, valuationRate: r.valuationRate });
      } else if (type === "Material Transfer") {
        const source = await resolveWarehouseRef(client, tenantId, company.id,
          row.data["source_warehouse"] ?? doc.data["from_warehouse"], "Kho xuất");
        const target = await resolveWarehouseRef(client, tenantId, company.id,
          addToTransit ? doc.data["transit_warehouse"]
            : row.data["target_warehouse"] ?? doc.data["to_warehouse"], "Kho nhập");
        if (addToTransit && !target.isTransit) throw new KernelError("VALIDATION",
          "add_to_transit cần transit_warehouse là kho in-transit",
          { transit_warehouse: target.code });
        if (!addToTransit && target.isTransit) throw new KernelError("VALIDATION",
          "Chuyển vào kho in-transit phải bật add_to_transit",
          { transit_warehouse: target.code });
        if (source.id === target.id) throw new KernelError("VALIDATION", "Chuyển kho cần kho xuất và kho nhập khác nhau",
          { target_warehouse: "Trùng kho xuất" });
        // Đối ứng = TK kho: GL ròng 0 trong cùng công ty, tổng giá trị giữ nguyên.
        const out = await postLine(client, doc, company,
          movement(row, item.id, source.id, qty.negated(), stockAccount,
            undefined, "transfer-out"), true);
        const unit = qty.isZero() ? "0" : out.amount.div(qty).toString();
        let intoReposting = false;
        // Chân nhập soi gương từng phân bổ lô/serial của chân xuất.
        for (const outEntry of out.entries) {
          const outQty = new Decimal(outEntry.actualQty).abs();
          const legUnit = outQty.isZero() ? unit
            : new Decimal(outEntry.stockValueDifference).abs().div(outQty).toString();
          const into = await postLine(client, doc, company, {
            ...movement(row, item.id, target.id, outQty, stockAccount,
              legUnit, "transfer-in"),
            ...(outEntry.batchId ? { batchNo: outEntry.batchId } : {}),
            serialNos: outEntry.serialIds,
          }, true);
          intoReposting = intoReposting || into.reposting;
        }
        reposting = reposting || out.reposting || intoReposting;
        total = total.plus(out.amount);
        results.push({ row, amount: out.amount, valuationRate: unit });
      } else {
        throw new KernelError("VALIDATION", `Loại phiếu kho không hợp lệ: ${type}`, { stock_entry_type: type });
      }
    }
  }
  await syncChildren(client, tenantId, doc.id, "items", results.map((r) => ({
    id: r.row.id,
    data: { ...r.row.data, amount: r.amount.toString(),
      valuation_rate: r.valuationRate },
  })));
  await setDocProjection(client, doc, {
    status: reposting ? "Đang tính lại giá vốn (reposting)"
      : addToTransit ? "Đang vận chuyển (in-transit)" : "Đã ghi sổ",
    total_amount: total.toString(),
  });
  await emitOutbox(client, tenantId, "stock_entry.submitted", {
    name: doc.name, type, totalAmount: total.toString(), reposting });
}
/** Controller Stock Entry: receipt/issue/transfer/manufacture + GL (§4.7). */
export function registerStockEntryHooks(): void {
  registerHooks("Stock Entry", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!stockStr(doc.data["posting_date"])) throw new KernelError("VALIDATION", "Thiếu ngày ghi sổ", { posting_date: "Bắt buộc" });
    },
    onSubmit: submitStockEntry,
    onCancel: async (doc, client) => {
      await cancelStockVoucher(client, doc.tenantId, "Stock Entry", doc.name);
      await setDocProjection(client, doc, { status: "Đã hủy" });
      await emitOutbox(client, doc.tenantId, "stock_entry.cancelled",
        { name: doc.name });
    },
  });
}
