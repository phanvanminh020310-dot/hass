import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";
import {
  EFFECTIVE_STOCK_COLS, EFFECTIVE_STOCK_FROM, type StockLedgerEntry,
} from "./stock.js";
import { getProjectedQty } from "./stock-reorder.js";

/**
 * Báo cáo kho (M6-T10) đọc SLE hiệu lực (sau correction repost):
 * Balance tổng khớp Σ stock_value_difference và bin; Ageing theo tuổi
 * layer còn tồn (FIFO thật; MA suy luận tiêu hao FIFO để xếp tuổi).
 */
export interface StockBalanceRow {
  itemId: string; itemCode: string; itemName: string;
  warehouseId: string; warehouseCode: string;
  qty: string; stockValue: string; valuationRate: string;
}
export async function stockBalanceReport(
  client: PoolClient, tenantId: string,
  filter: { companyId: string; asOfDate?: string; warehouseId?: string },
): Promise<{ rows: StockBalanceRow[];
  totals: { qty: string; stockValue: string } }> {
  const r = await client.query<{ item_id: string; item_code: string;
    item_name: string; warehouse_id: string; warehouse_code: string;
    qty: string; stock_value: string }>(
    `SELECT e.item_id, i.item_code, i.name AS item_name, e.warehouse_id,
       w.code AS warehouse_code, SUM(e.actual_qty)::text AS qty,
       SUM(COALESCE(c.stock_value_difference, e.stock_value_difference))::text
         AS stock_value
     FROM ${EFFECTIVE_STOCK_FROM}
     JOIN item i ON i.tenant_id=e.tenant_id AND i.id=e.item_id
     JOIN warehouse w ON w.tenant_id=e.tenant_id AND w.id=e.warehouse_id
     WHERE e.tenant_id=$1 AND e.company_id=$2
       AND ($3::date IS NULL OR COALESCE(e.posting_date,
         (e.posting_datetime AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) <= $3)
       AND ($4::uuid IS NULL OR e.warehouse_id=$4)
     GROUP BY e.item_id, i.item_code, i.name, e.warehouse_id, w.code
     HAVING SUM(e.actual_qty) <> 0
        OR SUM(COALESCE(c.stock_value_difference, e.stock_value_difference)) <> 0
     ORDER BY w.code, i.item_code`,
    [tenantId, filter.companyId, filter.asOfDate ?? null,
     filter.warehouseId ?? null]);
  const rows = r.rows.map((row) => {
    const qty = new Decimal(row.qty);
    const value = new Decimal(row.stock_value);
    return { itemId: row.item_id, itemCode: row.item_code,
      itemName: row.item_name, warehouseId: row.warehouse_id,
      warehouseCode: row.warehouse_code, qty: qty.toString(),
      stockValue: value.toString(),
      valuationRate: qty.isZero() ? "0" : value.div(qty).toString() };
  });
  return { rows, totals: {
    qty: rows.reduce((s, x) => s.plus(x.qty), new Decimal(0)).toString(),
    stockValue: rows.reduce(
      (s, x) => s.plus(x.stockValue), new Decimal(0)).toString() } };
}

export interface StockLedgerRow extends StockLedgerEntry {
  itemCode: string; warehouseCode: string;
}
export async function stockLedgerReport(
  client: PoolClient, tenantId: string,
  filter: { companyId: string; itemId?: string; warehouseId?: string;
    fromDate?: string; toDate?: string; limit?: number },
): Promise<{ rows: StockLedgerRow[] }> {
  const r = await client.query<Record<string, string | string[] | null>>(
    `SELECT ${EFFECTIVE_STOCK_COLS}, i.item_code, w.code AS warehouse_code
     FROM ${EFFECTIVE_STOCK_FROM}
     JOIN item i ON i.tenant_id=e.tenant_id AND i.id=e.item_id
     JOIN warehouse w ON w.tenant_id=e.tenant_id AND w.id=e.warehouse_id
     WHERE e.tenant_id=$1 AND e.company_id=$2
       AND ($3::uuid IS NULL OR e.item_id=$3)
       AND ($4::uuid IS NULL OR e.warehouse_id=$4)
       AND ($5::date IS NULL OR COALESCE(e.posting_date,
         (e.posting_datetime AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) >= $5)
       AND ($6::date IS NULL OR COALESCE(e.posting_date,
         (e.posting_datetime AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) <= $6)
     ORDER BY e.posting_datetime, e.creation_seq LIMIT $7`,
    [tenantId, filter.companyId, filter.itemId ?? null,
     filter.warehouseId ?? null, filter.fromDate ?? null,
     filter.toDate ?? null, filter.limit ?? 500]);
  const rows = r.rows.map((row) => {
    const actualQty = String(row["actual_qty"]);
    const diff = String(row["stock_value_difference"]);
    return {
      id: String(row["id"]), companyId: String(row["company_id"]),
      itemId: String(row["item_id"]), warehouseId: String(row["warehouse_id"]),
      postingDatetime: String(row["posting_datetime"]),
      creationSeq: String(row["creation_seq"]), actualQty,
      incomingRate: (row["incoming_rate"] as string | null) ?? null,
      valuationRate: String(row["valuation_rate"]),
      qtyAfterTransaction: String(row["qty_after_transaction"]),
      stockValue: String(row["stock_value"]), stockValueDifference: diff,
      cost: new Decimal(actualQty).lt(0)
        ? new Decimal(diff).negated().toString() : "0",
      voucherType: String(row["voucher_type"]),
      voucherId: String(row["voucher_id"]),
      voucherLineId: (row["voucher_line_id"] as string | null) ?? null,
      batchId: (row["batch_id"] as string | null) ?? null,
      serialIds: (row["serial_ids"] as string[]) ?? [],
      reversesEntryId: (row["reverses_entry_id"] as string | null) ?? null,
      remarks: (row["remarks"] as string | null) ?? null,
      counterAccountId: (row["counter_account_id"] as string | null) ?? null,
      stockAccountId: (row["stock_account_id"] as string | null) ?? null,
      postingDate: (row["posting_date"] as string | null) ?? null,
      itemCode: String(row["item_code"]),
      warehouseCode: String(row["warehouse_code"]),
    };
  });
  return { rows };
}

export const AGEING_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
export type AgeingBucket = typeof AGEING_BUCKETS[number];
export interface StockAgeingRow {
  itemId: string; itemCode: string; warehouseId: string; warehouseCode: string;
  buckets: Record<AgeingBucket, { qty: string; value: string }>;
}
function bucketOf(days: number): AgeingBucket {
  return days <= 30 ? "0-30" : days <= 60 ? "31-60" : days <= 90 ? "61-90" : "90+";
}
export async function stockAgeingReport(
  client: PoolClient, tenantId: string,
  filter: { companyId: string; asOfDate: string },
): Promise<{ rows: StockAgeingRow[];
  totals: Record<AgeingBucket, { qty: string; value: string }> }> {
  const entries = await stockLedgerReport(client, tenantId, {
    companyId: filter.companyId, toDate: filter.asOfDate, limit: 100000 });
  const asOf = new Date(`${filter.asOfDate}T00:00:00Z`).getTime();
  // Suy luận layer còn tồn: nhập xếp hàng, xuất tiêu hao FIFO theo thời gian.
  const layers = new Map<string, { row: StockLedgerRow; date: string;
    qty: Decimal; rate: Decimal }[]>();
  for (const entry of entries.rows) {
    const key = `${entry.itemId}|${entry.warehouseId}`;
    const queue = layers.get(key) ?? [];
    const qty = new Decimal(entry.actualQty);
    if (qty.gt(0)) {
      queue.push({ row: entry,
        date: entry.postingDate ?? entry.postingDatetime.slice(0, 10),
        qty, rate: new Decimal(entry.incomingRate ?? entry.valuationRate) });
    } else {
      let remaining = qty.abs();
      while (remaining.gt(0) && queue.length > 0) {
        const first = queue[0] as { qty: Decimal };
        const taken = Decimal.min(first.qty, remaining);
        first.qty = first.qty.minus(taken);
        remaining = remaining.minus(taken);
        if (first.qty.isZero()) queue.shift();
      }
    }
    layers.set(key, queue);
  }
  const empty = () => Object.fromEntries(AGEING_BUCKETS.map(
    (b) => [b, { qty: new Decimal(0), value: new Decimal(0) }])) as
    Record<AgeingBucket, { qty: Decimal; value: Decimal }>;
  const totalsDec = empty();
  const rows: StockAgeingRow[] = [];
  for (const queue of layers.values()) {
    if (queue.length === 0) continue;
    const buckets = empty();
    for (const layer of queue) {
      const days = Math.floor(
        (asOf - new Date(`${layer.date}T00:00:00Z`).getTime()) / 86400000);
      const bucket = bucketOf(Math.max(0, days));
      const value = layer.qty.times(layer.rate);
      buckets[bucket].qty = buckets[bucket].qty.plus(layer.qty);
      buckets[bucket].value = buckets[bucket].value.plus(value);
      totalsDec[bucket].qty = totalsDec[bucket].qty.plus(layer.qty);
      totalsDec[bucket].value = totalsDec[bucket].value.plus(value);
    }
    const first = queue[0]?.row as StockLedgerRow;
    rows.push({ itemId: first.itemId, itemCode: first.itemCode,
      warehouseId: first.warehouseId, warehouseCode: first.warehouseCode,
      buckets: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, {
        qty: buckets[b].qty.toString(), value: buckets[b].value.toString() }])) as
        StockAgeingRow["buckets"] });
  }
  rows.sort((a, b) => a.warehouseCode.localeCompare(b.warehouseCode)
    || a.itemCode.localeCompare(b.itemCode));
  return { rows, totals: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, {
    qty: totalsDec[b].qty.toString(),
    value: totalsDec[b].value.toString() }])) as
    Record<AgeingBucket, { qty: string; value: string }> };
}

export interface BinViewRow extends StockBalanceRow {
  projectedQty: string; orderedQty: string;
}
/** Bin view cho UI: tồn thực + giá trị + projected qty (M6-T09/T11). */
export async function listBinView(
  client: PoolClient, tenantId: string, companyId: string,
): Promise<BinViewRow[]> {
  const balance = await stockBalanceReport(client, tenantId, { companyId });
  const rows: BinViewRow[] = [];
  for (const row of balance.rows) {
    const projected = await getProjectedQty(client, tenantId,
      row.itemId, row.warehouseId);
    rows.push({ ...row, projectedQty: projected.projectedQty,
      orderedQty: projected.orderedQty });
  }
  return rows;
}
