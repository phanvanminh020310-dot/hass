import {
  applyStockMovement, Decimal, emptyStockState, KernelError,
  type StockState, type ValuationMethod,
} from "@hass/core";
import type { PoolClient } from "pg";
import { getWarehouse } from "./warehouse.js";

/** Sổ cái kho (§4.7): postStock ghi SLE + bin/stock_layer (bản chiếu) trong
 * transaction caller (P4), advisory lock (tenant,item,warehouse), hủy = đảo (P2).
 * Nhập lùi ngày phải qua postStockWithRepost (stock-repost.ts), không gọi trực tiếp. */
export interface StockMovementInput {
  companyId: string; itemId: string; warehouseId: string;
  /** Số lượng có dấu (chuỗi decimal): dương nhập, âm xuất. */
  actualQty: string;
  incomingRate?: string;
  /** Giá xuất áp đặt khi đảo nhập (MOVING_AVERAGE); xem core valuation. */
  outgoingRate?: string;
  postingDatetime: string;
  voucherType: string; voucherId: string; voucherLineId?: string;
  batchId?: string; serialIds?: string[];
  reversesEntryId?: string; remarks?: string;
  /** TK đối ứng GL (COGS/SRBNB/điều chỉnh) + TK kho; repost ghi GL chênh lệch. */
  counterAccountId?: string; stockAccountId?: string;
  /** Ngày ghi sổ GL (YYYY-MM-DD); mặc định lấy từ postingDatetime. */
  postingDate?: string;
}
export interface StockLedgerEntry {
  id: string; companyId: string; itemId: string; warehouseId: string;
  postingDatetime: string; creationSeq: string;
  actualQty: string; incomingRate: string | null; valuationRate: string;
  qtyAfterTransaction: string; stockValue: string; stockValueDifference: string;
  /** Giá vốn khi xuất (= -stockValueDifference); nhập = "0". */
  cost: string;
  voucherType: string; voucherId: string; voucherLineId: string | null;
  batchId: string | null; serialIds: string[];
  reversesEntryId: string | null; remarks: string | null;
  counterAccountId: string | null; stockAccountId: string | null;
  postingDate: string | null;
}
export interface BinRecord { companyId: string; itemId: string; warehouseId: string;
  actualQty: string; stockValue: string; valuationRate: string }
export interface StockLayerRecord { id: string; remainingQty: string; rate: string;
  receiptLedgerId: string; seq: string }
interface EntryRow {
  id: string; company_id: string; item_id: string; warehouse_id: string;
  posting_datetime: string; creation_seq: string; actual_qty: string;
  incoming_rate: string | null; valuation_rate: string;
  qty_after_transaction: string; stock_value: string;
  stock_value_difference: string; voucher_type: string; voucher_id: string;
  voucher_line_id: string | null; batch_id: string | null;
  serial_ids: string[]; reverses_entry_id: string | null; remarks: string | null;
  counter_account_id: string | null; stock_account_id: string | null; posting_date: string | null;
}
const COLS = `id, company_id, item_id, warehouse_id,
  to_char(posting_datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    AS posting_datetime,
  creation_seq::text, actual_qty::text, incoming_rate::text, valuation_rate::text,
  qty_after_transaction::text, stock_value::text, stock_value_difference::text,
  voucher_type, voucher_id, voucher_line_id, batch_id, serial_ids,
  reverses_entry_id, remarks, counter_account_id, stock_account_id,
  posting_date::text`;
/** Giá trị hiệu lực sau repost (M6-T04): correction mới nhất thắng SLE gốc. */
export const EFFECTIVE_STOCK_COLS = `e.id, e.company_id, e.item_id, e.warehouse_id,
  to_char(e.posting_datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS posting_datetime,
  e.creation_seq::text, e.actual_qty::text, e.incoming_rate::text,
  COALESCE(c.valuation_rate, e.valuation_rate)::text AS valuation_rate,
  COALESCE(c.qty_after_transaction, e.qty_after_transaction)::text AS qty_after_transaction,
  COALESCE(c.stock_value, e.stock_value)::text AS stock_value,
  COALESCE(c.stock_value_difference, e.stock_value_difference)::text AS stock_value_difference,
  e.voucher_type, e.voucher_id, e.voucher_line_id, e.batch_id, e.serial_ids,
  e.reverses_entry_id, e.remarks, e.counter_account_id, e.stock_account_id, e.posting_date::text`;
export const EFFECTIVE_STOCK_FROM = `stock_ledger_entry e LEFT JOIN LATERAL (
  SELECT * FROM stock_repost_correction WHERE tenant_id = e.tenant_id
    AND ledger_entry_id = e.id ORDER BY created_seq DESC LIMIT 1) c ON true`;
function toEntry(r: EntryRow): StockLedgerEntry {
  const cost = new Decimal(r.actual_qty).lt(0)
    ? new Decimal(r.stock_value_difference).negated().toString() : "0";
  return {
    id: r.id, companyId: r.company_id, itemId: r.item_id, warehouseId: r.warehouse_id,
    postingDatetime: r.posting_datetime, creationSeq: r.creation_seq,
    actualQty: r.actual_qty, incomingRate: r.incoming_rate,
    valuationRate: r.valuation_rate, qtyAfterTransaction: r.qty_after_transaction,
    stockValue: r.stock_value, stockValueDifference: r.stock_value_difference,
    cost, voucherType: r.voucher_type, voucherId: r.voucher_id,
    voucherLineId: r.voucher_line_id, batchId: r.batch_id,
    serialIds: r.serial_ids ?? [], reversesEntryId: r.reverses_entry_id,
    remarks: r.remarks, counterAccountId: r.counter_account_id ?? null,
    stockAccountId: r.stock_account_id ?? null, postingDate: r.posting_date ?? null };
}

export async function lockStock(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    [`${tenantId}:${itemId}:${warehouseId}`]);
}

export interface StockItemInfo { itemCode: string; valuationMethod: ValuationMethod;
  allowNegativeStock: boolean }
/** Kiểm tra item/kho hợp lệ để ghi tồn; dùng chung postStock + repost. */
export async function assertStockTarget(
  client: PoolClient, tenantId: string,
  input: { companyId: string; itemId: string; warehouseId: string },
): Promise<StockItemInfo> {
  const item = (await client.query<{
    item_code: string; is_stock_item: boolean; valuation_method: ValuationMethod;
    allow_negative_stock: boolean; disabled: boolean;
  }>(`SELECT item_code, is_stock_item, valuation_method, allow_negative_stock, disabled
      FROM item WHERE tenant_id=$1 AND id=$2`, [tenantId, input.itemId])).rows[0];
  if (!item) throw new KernelError("NOT_FOUND", "Không tìm thấy mặt hàng");
  if (!item.is_stock_item) throw new KernelError("VALIDATION",
    `Mặt hàng ${item.item_code} không phải hàng tồn kho`, { item: "Không tồn kho" });
  if (item.disabled) throw new KernelError("VALIDATION",
    `Mặt hàng ${item.item_code} đã khóa`, { item: "Đã khóa" });
  const warehouse = await getWarehouse(client, tenantId, input.warehouseId);
  if (warehouse.companyId !== input.companyId) throw new KernelError("VALIDATION",
    `Kho ${warehouse.code} thuộc công ty khác`, { warehouse: "Khác công ty" });
  if (warehouse.isGroup) throw new KernelError("VALIDATION",
    `Không ghi tồn vào kho nhóm ${warehouse.code}`, { warehouse: "Kho nhóm" });
  if (warehouse.disabled) throw new KernelError("VALIDATION",
    `Kho ${warehouse.code} đã khóa`, { warehouse: "Đã khóa" });

  return { itemCode: item.item_code, valuationMethod: item.valuation_method,
    allowNegativeStock: item.allow_negative_stock };
}

export async function postStock(
  client: PoolClient, tenantId: string, input: StockMovementInput,
): Promise<StockLedgerEntry> {
  if (Number.isNaN(Date.parse(input.postingDatetime))) {
    throw new KernelError("VALIDATION", "Thời điểm ghi sổ kho không hợp lệ",
      { posting_datetime: "ISO datetime" });
  }
  const item = await assertStockTarget(client, tenantId, input);
  const itemInfo = { valuation_method: item.valuationMethod, allow_negative_stock: item.allowNegativeStock };
  await lockStock(client, tenantId, input.itemId, input.warehouseId);
  const binRow = (await client.query<{
    actual_qty: string; stock_value: string; valuation_rate: string;
  }>(`SELECT actual_qty::text, stock_value::text, valuation_rate::text FROM bin
      WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3 FOR UPDATE`,
    [tenantId, input.itemId, input.warehouseId])).rows[0];
  const layerRows = (await client.query<{
    id: string; remaining_qty: string; rate: string; receipt_ledger_id: string;
  }>(`SELECT id, remaining_qty::text, rate::text, receipt_ledger_id FROM stock_layer
      WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3 ORDER BY seq`,
    [tenantId, input.itemId, input.warehouseId])).rows;
  const state: StockState = binRow ? {
    qty: binRow.actual_qty, value: binRow.stock_value, rate: binRow.valuation_rate,
    layers: itemInfo.valuation_method === "FIFO"
      ? layerRows.map((l) => ({
          qty: l.remaining_qty, rate: l.rate, receiptLedgerId: l.receipt_ledger_id }))
      : [],
  } : emptyStockState();

  const result = applyStockMovement(state, {
    actualQty: input.actualQty,
    ...(input.incomingRate !== undefined ? { incomingRate: input.incomingRate } : {}),
    ...(input.outgoingRate !== undefined ? { outgoingRate: input.outgoingRate } : {}),
    allowNegativeStock: itemInfo.allow_negative_stock,
  }, itemInfo.valuation_method);

  const inserted = (await client.query<EntryRow>(
    `INSERT INTO stock_ledger_entry (tenant_id, company_id, item_id, warehouse_id,
       posting_datetime, actual_qty, incoming_rate, valuation_rate,
       qty_after_transaction, stock_value, stock_value_difference,
       voucher_type, voucher_id, voucher_line_id, batch_id, serial_ids,
       reverses_entry_id, remarks, counter_account_id, stock_account_id, posting_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     RETURNING ${COLS}`,
    [tenantId, input.companyId, input.itemId, input.warehouseId,
     input.postingDatetime, input.actualQty,
     new Decimal(input.actualQty).gt(0) ? input.incomingRate ?? null : null,
     result.valuationRate, result.state.qty, result.state.value,
     result.stockValueDifference, input.voucherType, input.voucherId,
     input.voucherLineId ?? null, input.batchId ?? null,
     JSON.stringify(input.serialIds ?? []), input.reversesEntryId ?? null,
     input.remarks ?? null, input.counterAccountId ?? null,
     input.stockAccountId ?? null,
     input.postingDate ?? input.postingDatetime.slice(0, 10)])).rows[0] as EntryRow;

  if (itemInfo.valuation_method === "FIFO") {
    const existing = new Map(layerRows.map((l) => [l.receipt_ledger_id, l]));
    const kept = new Set<string>();
    for (const layer of result.state.layers) {
      if (layer.receiptLedgerId === null) {
        await client.query(
          `INSERT INTO stock_layer (tenant_id, company_id, item_id, warehouse_id,
             remaining_qty, rate, receipt_ledger_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [tenantId, input.companyId, input.itemId, input.warehouseId,
           layer.qty, layer.rate, inserted.id]);
      } else {
        kept.add(layer.receiptLedgerId);
        const before = existing.get(layer.receiptLedgerId);
        if (before && !new Decimal(before.remaining_qty).equals(layer.qty)) {
          await client.query(
            "UPDATE stock_layer SET remaining_qty=$2 WHERE tenant_id=$1 AND id=$3",
            [tenantId, layer.qty, before.id]);
        }
      }
    }
    for (const row of layerRows) {
      if (!kept.has(row.receipt_ledger_id)) {
        await client.query(
          "DELETE FROM stock_layer WHERE tenant_id=$1 AND id=$2", [tenantId, row.id]);
      }
    }
  }

  await client.query(
    `INSERT INTO bin (tenant_id, company_id, item_id, warehouse_id,
       actual_qty, stock_value, valuation_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, item_id, warehouse_id) DO UPDATE SET
       actual_qty=EXCLUDED.actual_qty, stock_value=EXCLUDED.stock_value,
       valuation_rate=EXCLUDED.valuation_rate, updated_at=now()`,
    [tenantId, input.companyId, input.itemId, input.warehouseId,
     result.state.qty, result.state.value, result.state.rate]);
  return toEntry(inserted);
}

/** Hủy một entry kho bằng entry đảo (P2); chặn đảo hai lần cùng entry. */
export async function reverseStockEntry(
  client: PoolClient, tenantId: string, entryId: string,
  input: { postingDatetime: string; voucherType: string; voucherId: string;
    remarks?: string },
): Promise<StockLedgerEntry> {
  const original = (await client.query<EntryRow>(
    `SELECT ${EFFECTIVE_STOCK_COLS} FROM ${EFFECTIVE_STOCK_FROM}
     WHERE e.tenant_id=$1 AND e.id=$2`,
    [tenantId, entryId])).rows[0];
  if (!original) throw new KernelError("NOT_FOUND", "Không tìm thấy bản ghi sổ kho");
  await lockStock(client, tenantId, original.item_id, original.warehouse_id);
  const already = await client.query(
    "SELECT 1 FROM stock_ledger_entry WHERE tenant_id=$1 AND reverses_entry_id=$2",
    [tenantId, entryId]);
  if ((already.rowCount ?? 0) > 0) {
    throw new KernelError("CONFLICT", "Bản ghi sổ kho đã được đảo trước đó");
  }
  const qty = new Decimal(original.actual_qty);
  const unitRate = qty.gt(0)
    ? original.incoming_rate ?? original.valuation_rate
    : new Decimal(original.stock_value_difference).abs().div(qty.abs()).toString();
  return postStock(client, tenantId, {
    companyId: original.company_id, itemId: original.item_id,
    warehouseId: original.warehouse_id,
    actualQty: qty.negated().toString(),
    ...(qty.gt(0) ? { outgoingRate: unitRate } : { incomingRate: unitRate }),
    postingDatetime: input.postingDatetime,
    voucherType: input.voucherType, voucherId: input.voucherId,
    ...(original.batch_id ? { batchId: original.batch_id } : {}),
    serialIds: original.serial_ids ?? [],
    reversesEntryId: original.id,
    remarks: input.remarks
      ?? `Đảo sổ kho ${original.voucher_type} ${original.voucher_id}`,
  });
}

export async function getBin(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<BinRecord | null> {
  const r = await client.query<{
    company_id: string; actual_qty: string; stock_value: string;
    valuation_rate: string;
  }>(`SELECT company_id, actual_qty::text, stock_value::text, valuation_rate::text
      FROM bin WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3`,
    [tenantId, itemId, warehouseId]);
  const row = r.rows[0];
  return row ? { companyId: row.company_id, itemId, warehouseId,
    actualQty: row.actual_qty, stockValue: row.stock_value,
    valuationRate: row.valuation_rate } : null;
}

export async function listStockLayers(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<StockLayerRecord[]> {
  const r = await client.query<{
    id: string; remaining_qty: string; rate: string;
    receipt_ledger_id: string; seq: string;
  }>(`SELECT id, remaining_qty::text, rate::text, receipt_ledger_id, seq::text
      FROM stock_layer WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3
      ORDER BY seq`, [tenantId, itemId, warehouseId]);
  return r.rows.map((l) => ({ id: l.id, remainingQty: l.remaining_qty, rate: l.rate,
    receiptLedgerId: l.receipt_ledger_id, seq: l.seq }));
}

export async function listStockLedger(
  client: PoolClient, tenantId: string,
  filter: { itemId?: string; warehouseId?: string;
    voucherType?: string; voucherId?: string; limit?: number },
): Promise<StockLedgerEntry[]> {
  const r = await client.query<EntryRow>(
    `SELECT ${EFFECTIVE_STOCK_COLS} FROM ${EFFECTIVE_STOCK_FROM}
     WHERE e.tenant_id=$1 AND ($2::uuid IS NULL OR e.item_id=$2)
       AND ($3::uuid IS NULL OR e.warehouse_id=$3)
       AND ($4::text IS NULL OR e.voucher_type=$4)
       AND ($5::text IS NULL OR e.voucher_id=$5)
     ORDER BY e.posting_datetime, e.creation_seq LIMIT $6`,
    [tenantId, filter.itemId ?? null, filter.warehouseId ?? null,
     filter.voucherType ?? null, filter.voucherId ?? null, filter.limit ?? 500]);
  return r.rows.map((row) => toEntry(row));
}
