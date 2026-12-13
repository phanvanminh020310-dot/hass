import {
  applyStockMovement, Decimal, emptyStockState, KernelError, type StockState,
} from "@hass/core";
import type { PoolClient } from "pg";
import { emitOutbox } from "./outbox.js";
import { companyStockAccounts, postMovementGL } from "./stock-gl.js";
import {
  assertStockTarget, EFFECTIVE_STOCK_COLS, EFFECTIVE_STOCK_FROM, lockStock,
  postStock, type StockLedgerEntry, type StockMovementInput,
} from "./stock.js";

/**
 * Repost nhập/xuất lùi ngày (§4.7 bước 1-5). SLE/GL gốc append-only (P2):
 * giá trị tính lại ghi stock_repost_correction, chênh giá vốn ghi GL cặp mới
 * ngày gốc của chứng từ xuất (kỳ khóa → ngày hiện hành). >500 entry bị ảnh
 * hưởng → job nền stock_repost_job trạng thái "reposting" cho UI banner.
 */
export const REPOST_SYNC_LIMIT = 500;
export interface StockRepostInput extends StockMovementInput {
  counterAccountId?: string; stockAccountId?: string;
}
export interface RepostAdjustment {
  ledgerEntryId: string; voucherType: string; voucherId: string;
  oldCost: string; newCost: string; delta: string;
}
export type StockRepostResult =
  | { status: "posted"; entry: StockLedgerEntry;
      adjustments: RepostAdjustment[]; affectedCount: number }
  | { status: "reposting"; jobId: string; affectedCount: number };
export interface StockRepostJob {
  id: string; companyId: string; itemId: string; warehouseId: string;
  voucherType: string; voucherId: string; status: string;
  affectedCount: number; error: string | null; resultEntryId: string | null;
}
interface Row {
  id: string; actual_qty: string; incoming_rate: string | null;
  valuation_rate: string; qty_after_transaction: string; stock_value: string;
  stock_value_difference: string; voucher_type: string; voucher_id: string;
  voucher_line_id: string | null; reverses_entry_id: string | null;
  counter_account_id: string | null; stock_account_id: string | null;
  posting_date: string | null; posting_datetime: string;
}
interface Computed { row: Row | null; valuationRate: string; qtyAfter: string;
  stockValue: string; diff: string; cost: string }
const same = (a: string, b: string) => new Decimal(a).equals(b);

/** Tính lại toàn chuỗi theo thứ tự thời gian; entry mới chèn theo posting_datetime. */
function computeSequence(
  rows: Row[], input: StockRepostInput | null,
  method: "MOVING_AVERAGE" | "FIFO", allowNegative: boolean,
  rateOverrides?: Map<string, string>,
): { computed: Computed[]; insertedIndex: number; finalState: StockState } {
  const at = input ? rows.findIndex((r) => new Date(r.posting_datetime).getTime()
    > new Date(input.postingDatetime).getTime()) : -1;
  const insertedIndex = at === -1 ? rows.length : at;
  const sequence: (Row | null)[] = [...rows];
  if (input) sequence.splice(insertedIndex, 0, null);
  let state = emptyStockState();
  const computed: Computed[] = [];
  for (const row of sequence) {
    const actualQty = row ? row.actual_qty : input?.actualQty ?? "0";
    const qty = new Decimal(actualQty);
    const unitRate = row?.reverses_entry_id
      ? new Decimal(row.stock_value_difference).abs().div(qty.abs()).toString()
      : undefined;
    const result = applyStockMovement(state, {
      actualQty,
      ...(qty.gt(0) ? { incomingRate: row
        ? rateOverrides?.get(row.id) ?? row.incoming_rate ?? unitRate ?? "0"
        : input?.incomingRate ?? "0" } : {}),
      ...(qty.lt(0) && unitRate ? { outgoingRate: unitRate } : {}),
      ...(qty.lt(0) && !row && input?.outgoingRate
        ? { outgoingRate: input.outgoingRate } : {}),
      allowNegativeStock: allowNegative,
      receiptLedgerId: row?.id ?? "inserted",
    }, method);
    state = result.state;
    computed.push({ row, valuationRate: result.valuationRate,
      qtyAfter: result.state.qty, stockValue: result.state.value,
      diff: result.stockValueDifference, cost: result.cost });
  }
  return { computed, insertedIndex, finalState: state };
}

interface ApplyComputedInput {
  companyId: string; itemId: string; warehouseId: string;
  computed: Computed[]; insertedId: string | null; finalState: StockState;
  method: "MOVING_AVERAGE" | "FIFO"; fallbackDate: string; remarks: string;
  glCounterOverrides?: Map<string, string>;
  glVoucher?: { voucherType: string; voucherId: string; postingDate: string };
}
/** Ghi correction + GL chênh + đồng bộ bin/layer cho chuỗi đã tính lại. */
async function applyComputed(
  client: PoolClient, tenantId: string, input: ApplyComputedInput,
): Promise<RepostAdjustment[]> {
  const defaults = await companyStockAccounts(client, tenantId, input.companyId);
  const adjustments: RepostAdjustment[] = [];
  for (const c of input.computed) {
    if (!c.row) continue;
    const row = c.row;
    const changed = !same(c.valuationRate, row.valuation_rate)
      || !same(c.qtyAfter, row.qty_after_transaction)
      || !same(c.stockValue, row.stock_value)
      || !same(c.diff, row.stock_value_difference);
    if (!changed) continue;
    await client.query(
      `INSERT INTO stock_repost_correction (tenant_id, company_id, item_id,
         warehouse_id, ledger_entry_id, inserted_entry_id, valuation_rate,
         qty_after_transaction, stock_value, stock_value_difference, cost)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [tenantId, input.companyId, input.itemId, input.warehouseId, row.id,
       input.insertedId, c.valuationRate, c.qtyAfter, c.stockValue, c.diff, c.cost]);
    const diffDelta = new Decimal(c.diff).minus(row.stock_value_difference);
    const counter = input.glCounterOverrides?.get(row.id)
      ?? row.counter_account_id ?? defaults.cogs;
    const stock = row.stock_account_id ?? defaults.stock;
    if (!diffDelta.isZero() && counter && stock) {
      const glVoucher = input.glCounterOverrides?.has(row.id)
        ? input.glVoucher : undefined;
      await postMovementGL(client, tenantId, {
        companyId: input.companyId,
        postingDate: glVoucher?.postingDate
          ?? row.posting_date ?? row.posting_datetime.slice(0, 10),
        voucherType: glVoucher?.voucherType ?? row.voucher_type,
        voucherId: glVoucher?.voucherId ?? row.voucher_id,
        voucherLineId: row.voucher_line_id, diff: diffDelta,
        counterAccountId: counter, stockAccountId: stock,
        remarks: input.remarks, fallbackDate: input.fallbackDate });
    }
    if (new Decimal(row.actual_qty).lt(0)) {
      const oldCost = new Decimal(row.stock_value_difference).negated();
      const delta = new Decimal(c.cost).minus(oldCost);
      if (!delta.isZero()) adjustments.push({
        ledgerEntryId: row.id, voucherType: row.voucher_type,
        voucherId: row.voucher_id, oldCost: oldCost.toString(),
        newCost: c.cost, delta: delta.toString() });
    }
  }
  await client.query(
    `INSERT INTO bin (tenant_id, company_id, item_id, warehouse_id, actual_qty,
       stock_value, valuation_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, item_id, warehouse_id) DO UPDATE SET
       actual_qty=EXCLUDED.actual_qty, stock_value=EXCLUDED.stock_value,
       valuation_rate=EXCLUDED.valuation_rate, updated_at=now()`,
    [tenantId, input.companyId, input.itemId, input.warehouseId,
     input.finalState.qty, input.finalState.value, input.finalState.rate]);
  if (input.method === "FIFO") {
    await client.query(
      "DELETE FROM stock_layer WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3",
      [tenantId, input.itemId, input.warehouseId]);
    for (const layer of input.finalState.layers) {
      await client.query(
        `INSERT INTO stock_layer (tenant_id, company_id, item_id, warehouse_id,
           remaining_qty, rate, receipt_ledger_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [tenantId, input.companyId, input.itemId, input.warehouseId,
         layer.qty, layer.rate,
         layer.receiptLedgerId === "inserted" ? input.insertedId : layer.receiptLedgerId]);
    }
  }
  return adjustments;
}

/**
 * Định giá lại entry nhập (landed cost): tăng giá nhập hiệu lực, tính lại
 * toàn chuỗi, correction + GL chênh (phần đã xuất vào COGS). Append-only.
 */
export async function revalueStockEntries(
  client: PoolClient, tenantId: string, input: {
    companyId: string; itemId: string; warehouseId: string;
    rateOverrides: Map<string, string>;
    glCounterOverrides?: Map<string, string>;
    voucherType: string; voucherId: string; postingDate: string;
  },
): Promise<RepostAdjustment[]> {
  const item = await assertStockTarget(client, tenantId, input);
  await lockStock(client, tenantId, input.itemId, input.warehouseId);
  const rows = (await client.query<Row>(
    `SELECT ${EFFECTIVE_STOCK_COLS} FROM ${EFFECTIVE_STOCK_FROM}
     WHERE e.tenant_id=$1 AND e.item_id=$2 AND e.warehouse_id=$3
     ORDER BY e.posting_datetime, e.creation_seq`,
    [tenantId, input.itemId, input.warehouseId])).rows;
  const { computed, finalState } = computeSequence(rows, null,
    item.valuationMethod, item.allowNegativeStock, input.rateOverrides);
  return applyComputed(client, tenantId, {
    companyId: input.companyId, itemId: input.itemId,
    warehouseId: input.warehouseId, computed, insertedId: null, finalState,
    method: item.valuationMethod,
    fallbackDate: new Date().toISOString().slice(0, 10),
    remarks: `Định giá lại do ${input.voucherType} ${input.voucherId}`,
    ...(input.glCounterOverrides
      ? { glCounterOverrides: input.glCounterOverrides } : {}),
    glVoucher: { voucherType: input.voucherType, voucherId: input.voucherId,
      postingDate: input.postingDate },
  });
}

export async function postStockWithRepost(
  client: PoolClient, tenantId: string, input: StockRepostInput,
  options?: { syncLimit?: number; fallbackDate?: string },
): Promise<StockRepostResult> {
  if (Number.isNaN(Date.parse(input.postingDatetime))) {
    throw new KernelError("VALIDATION", "Thời điểm ghi sổ kho không hợp lệ",
      { posting_datetime: "ISO datetime" });
  }
  const item = await assertStockTarget(client, tenantId, input);
  await lockStock(client, tenantId, input.itemId, input.warehouseId);
  const rows = (await client.query<Row>(
    `SELECT ${EFFECTIVE_STOCK_COLS} FROM ${EFFECTIVE_STOCK_FROM}
     WHERE e.tenant_id=$1 AND e.item_id=$2 AND e.warehouse_id=$3
     ORDER BY e.posting_datetime, e.creation_seq`,
    [tenantId, input.itemId, input.warehouseId])).rows;
  const affected = rows.filter((r) => new Date(r.posting_datetime).getTime()
    > new Date(input.postingDatetime).getTime());
  const postingDate = input.postingDate ?? input.postingDatetime.slice(0, 10);
  const fallbackDate = options?.fallbackDate ?? new Date().toISOString().slice(0, 10);
  const glFor = (diff: Decimal, voucherType: string, voucherId: string,
    date: string, counter: string, stock: string, remarks: string,
    lineId?: string | null) => postMovementGL(client, tenantId, {
      companyId: input.companyId, postingDate: date, voucherType, voucherId,
      voucherLineId: lineId ?? null, diff, counterAccountId: counter,
      stockAccountId: stock, remarks, fallbackDate });

  if (affected.length === 0) {
    const entry = await postStock(client, tenantId, { ...input, postingDate });
    if (input.counterAccountId && input.stockAccountId) {
      await glFor(new Decimal(entry.stockValueDifference), input.voucherType,
        input.voucherId, postingDate, input.counterAccountId,
        input.stockAccountId, input.remarks ?? `Ghi sổ kho ${input.voucherId}`,
        input.voucherLineId);
    }
    return { status: "posted", entry, adjustments: [], affectedCount: 0 };
  }

  // Tính thử trước (kể cả khi xếp job) để tồn âm giữa chừng bị chặn ngay §4.7-4.
  const { computed, insertedIndex, finalState } = computeSequence(
    rows, input, item.valuationMethod, item.allowNegativeStock);
  if (affected.length > (options?.syncLimit ?? REPOST_SYNC_LIMIT)) {
    const job = await client.query<{ id: string }>(
      `INSERT INTO stock_repost_job (tenant_id, company_id, item_id, warehouse_id,
         voucher_type, voucher_id, status, affected_count, payload)
       VALUES ($1,$2,$3,$4,$5,$6,'reposting',$7,$8) RETURNING id`,
      [tenantId, input.companyId, input.itemId, input.warehouseId,
       input.voucherType, input.voucherId, affected.length, JSON.stringify(input)]);
    const jobId = job.rows[0]?.id ?? "";
    await emitOutbox(client, tenantId, "stock.repost_requested", {
      jobId, voucherType: input.voucherType, voucherId: input.voucherId,
      affectedCount: affected.length });
    return { status: "reposting", jobId, affectedCount: affected.length };
  }

  const ins = computed[insertedIndex] as Computed;
  const qty = new Decimal(input.actualQty);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO stock_ledger_entry (tenant_id, company_id, item_id, warehouse_id,
       posting_datetime, actual_qty, incoming_rate, valuation_rate,
       qty_after_transaction, stock_value, stock_value_difference,
       voucher_type, voucher_id, voucher_line_id, batch_id, serial_ids,
       reverses_entry_id, remarks, counter_account_id, stock_account_id, posting_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     RETURNING id`,
    [tenantId, input.companyId, input.itemId, input.warehouseId,
     input.postingDatetime, input.actualQty,
     qty.gt(0) ? input.incomingRate ?? null : null,
     ins.valuationRate, ins.qtyAfter, ins.stockValue, ins.diff,
     input.voucherType, input.voucherId, input.voucherLineId ?? null,
     input.batchId ?? null, JSON.stringify(input.serialIds ?? []),
     input.reversesEntryId ?? null, input.remarks ?? null,
     input.counterAccountId ?? null, input.stockAccountId ?? null, postingDate]);
  const insertedId = inserted.rows[0]?.id ?? "";
  const adjustments = await applyComputed(client, tenantId, {
    companyId: input.companyId, itemId: input.itemId,
    warehouseId: input.warehouseId, computed, insertedId, finalState,
    method: item.valuationMethod, fallbackDate,
    remarks: `Điều chỉnh giá vốn do ghi lùi ngày ${input.voucherId}`,
  });
  if (input.counterAccountId && input.stockAccountId) {
    await glFor(new Decimal(ins.diff), input.voucherType, input.voucherId,
      postingDate, input.counterAccountId, input.stockAccountId,
      input.remarks ?? `Ghi sổ kho ${input.voucherId}`, input.voucherLineId);
  }
  const entry: StockLedgerEntry = {
    id: insertedId, companyId: input.companyId, itemId: input.itemId,
    warehouseId: input.warehouseId, postingDatetime: input.postingDatetime,
    creationSeq: "0", actualQty: input.actualQty,
    incomingRate: qty.gt(0) ? input.incomingRate ?? null : null,
    valuationRate: ins.valuationRate, qtyAfterTransaction: ins.qtyAfter,
    stockValue: ins.stockValue, stockValueDifference: ins.diff, cost: ins.cost,
    voucherType: input.voucherType, voucherId: input.voucherId,
    voucherLineId: input.voucherLineId ?? null, batchId: input.batchId ?? null,
    serialIds: input.serialIds ?? [], reversesEntryId: input.reversesEntryId ?? null,
    remarks: input.remarks ?? null,
    counterAccountId: input.counterAccountId ?? null,
    stockAccountId: input.stockAccountId ?? null, postingDate };
  return { status: "posted", entry, adjustments, affectedCount: affected.length };
}
