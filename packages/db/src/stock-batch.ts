import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import type { StockLedgerEntry } from "./stock.js";
import {
  postStockWithRepost, type StockRepostInput,
} from "./stock-repost.js";

/**
 * Serial & Batch (M6-T07): nhập bắt buộc lô/serial theo cờ item, xuất FEFO
 * (hạn dùng sớm nhất trước, tách SLE theo lô), serial chỉ xuất khi Active
 * tại kho xuất nên không xuất hai lần. Lô/serial ghi đồng bộ trong cùng
 * transaction, không xếp job repost (trạng thái serial phải khớp SLE).
 */
export type StockPurpose =
  | "receipt" | "issue" | "transfer-out" | "transfer-in";
export interface DetailedMovementInput extends StockRepostInput {
  batchNo?: string; serialNos?: string[]; expiryDate?: string;
  purpose?: StockPurpose; forceSync?: boolean;
}
export interface DetailedResult {
  amount: Decimal; valuationRate: string; reposting: boolean;
  entries: StockLedgerEntry[];
}
export interface BatchRecord {
  batchNo: string; expiryDate: string | null; qty: string;
}
export interface SerialRecord {
  serialNo: string; status: string; warehouseId: string | null;
  batchNo: string | null;
}

export function parseSerialNos(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
}

async function batchQty(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<BatchRecord[]> {
  const r = await client.query<{ batch_no: string; expiry_date: string | null;
    qty: string }>(
    `SELECT b.batch_no, b.expiry_date::text,
       COALESCE(SUM(e.actual_qty), 0)::text AS qty
     FROM batch b LEFT JOIN stock_ledger_entry e
       ON e.tenant_id=b.tenant_id AND e.item_id=b.item_id
      AND e.warehouse_id=$3 AND e.batch_id=b.batch_no
     WHERE b.tenant_id=$1 AND b.item_id=$2 AND NOT b.disabled
     GROUP BY b.batch_no, b.expiry_date
     ORDER BY b.expiry_date NULLS LAST, b.batch_no`,
    [tenantId, itemId, warehouseId]);
  return r.rows.map((b) => ({ batchNo: b.batch_no,
    expiryDate: b.expiry_date, qty: b.qty }));
}
export function listBatches(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<BatchRecord[]> {
  return batchQty(client, tenantId, itemId, warehouseId);
}
export async function listSerials(
  client: PoolClient, tenantId: string, itemId: string,
): Promise<SerialRecord[]> {
  const r = await client.query<{ serial_no: string; status: string;
    warehouse_id: string | null; batch_no: string | null }>(
    `SELECT serial_no, status, warehouse_id, batch_no FROM serial_no
     WHERE tenant_id=$1 AND item_id=$2 ORDER BY serial_no`, [tenantId, itemId]);
  return r.rows.map((s) => ({ serialNo: s.serial_no, status: s.status,
    warehouseId: s.warehouse_id, batchNo: s.batch_no }));
}

async function applySerials(
  client: PoolClient, tenantId: string, input: DetailedMovementInput,
  purpose: StockPurpose,
): Promise<void> {
  const serialNos = input.serialNos ?? [];
  for (const serialNo of serialNos) {
    const existing = (await client.query<{ status: string;
      warehouse_id: string | null }>(
      `SELECT status, warehouse_id FROM serial_no
       WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$3 FOR UPDATE`,
      [tenantId, input.itemId, serialNo])).rows[0];
    if (purpose === "receipt") {
      if (existing && existing.status !== "Inactive") {
        throw new KernelError("VALIDATION",
          `Serial ${serialNo} đã tồn tại (${existing.status})`,
          { serial_no: serialNo });
      }
      await client.query(
        `INSERT INTO serial_no (tenant_id, item_id, serial_no, batch_no,
           warehouse_id, status) VALUES ($1,$2,$3,$4,$5,'Active')
         ON CONFLICT (tenant_id, item_id, serial_no) DO UPDATE SET
           batch_no=EXCLUDED.batch_no, warehouse_id=EXCLUDED.warehouse_id,
           status='Active', updated_at=now()`,
        [tenantId, input.itemId, serialNo, input.batchNo ?? null,
         input.warehouseId]);
    } else if (purpose === "transfer-in") {
      if (!existing || existing.status !== "Active"
        || (existing.warehouse_id && existing.warehouse_id !== input.warehouseId)) {
        throw new KernelError("VALIDATION",
          `Serial ${serialNo} không ở trạng thái chuyển kho hợp lệ`,
          { serial_no: serialNo });
      }
      await client.query(
        `UPDATE serial_no SET warehouse_id=$3, updated_at=now()
         WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$4`,
        [tenantId, input.itemId, input.warehouseId, serialNo]);
    } else {
      // issue / transfer-out: chỉ serial Active tại đúng kho mới xuất được.
      if (!existing || existing.status !== "Active"
        || existing.warehouse_id !== input.warehouseId) {
        throw new KernelError("VALIDATION",
          `Serial ${serialNo} không khả dụng tại kho xuất (đã xuất hoặc ở kho khác)`,
          { serial_no: serialNo });
      }
      await client.query(
        `UPDATE serial_no SET status=$3, warehouse_id=NULL, updated_at=now()
         WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$4`,
        [tenantId, input.itemId,
         purpose === "issue" ? "Delivered" : "Active", serialNo]);
    }
  }
}

/** Khôi phục serial khi hủy chứng từ (đảo movement gốc). */
export async function restoreSerialsOnCancel(
  client: PoolClient, tenantId: string, entry: StockLedgerEntry,
): Promise<void> {
  const isTransfer = entry.counterAccountId !== null
    && entry.counterAccountId === entry.stockAccountId;
  for (const serialNo of entry.serialIds) {
    if (new Decimal(entry.actualQty).lt(0)) {
      // Đảo xuất/chuyển-ra: serial về Active tại kho gốc.
      await client.query(
        `UPDATE serial_no SET status='Active', warehouse_id=$3, updated_at=now()
         WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$4`,
        [tenantId, entry.itemId, entry.warehouseId, serialNo]);
    } else if (isTransfer) {
      // Đảo chuyển-vào: serial về trạng thái đang chuyển (chưa có kho).
      await client.query(
        `UPDATE serial_no SET status='Active', warehouse_id=NULL, updated_at=now()
         WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$3`,
        [tenantId, entry.itemId, serialNo]);
    } else {
      // Đảo nhập: serial ngừng hiệu lực.
      await client.query(
        `UPDATE serial_no SET status='Inactive', warehouse_id=NULL, updated_at=now()
         WHERE tenant_id=$1 AND item_id=$2 AND serial_no=$3`,
        [tenantId, entry.itemId, serialNo]);
    }
  }
}

export async function postStockDetailed(
  client: PoolClient, tenantId: string, input: DetailedMovementInput,
): Promise<DetailedResult> {
  const item = (await client.query<{ has_batch_no: boolean;
    has_serial_no: boolean }>(
    "SELECT has_batch_no, has_serial_no FROM item WHERE tenant_id=$1 AND id=$2",
    [tenantId, input.itemId])).rows[0];
  const hasBatch = item?.has_batch_no ?? false;
  const hasSerial = item?.has_serial_no ?? false;
  const qty = new Decimal(input.actualQty);
  const absQty = qty.abs();
  const purpose: StockPurpose = input.purpose
    ?? (qty.gt(0) ? "receipt" : "issue");
  const serialNos = input.serialNos ?? [];
  if (hasSerial) {
    if (!absQty.isInteger() || serialNos.length !== absQty.toNumber()) {
      throw new KernelError("VALIDATION",
        `Số serial (${serialNos.length}) phải bằng số lượng (${absQty.toString()})`,
        { serial_no: "Không khớp số lượng" });
    }
    if (new Set(serialNos).size !== serialNos.length) {
      throw new KernelError("VALIDATION", "Serial bị trùng trong dòng hàng",
        { serial_no: "Trùng" });
    }
  }
  // Phân bổ lô: nhập/chuyển-vào một lô; xuất/chuyển-ra FEFO nếu không chỉ định.
  let allocations: { batchNo?: string; qty: Decimal }[] = [{ qty: absQty }];
  if (hasBatch) {
    if (purpose === "receipt" || purpose === "transfer-in") {
      if (!input.batchNo) throw new KernelError("VALIDATION",
        "Mặt hàng theo lô phải có số lô khi nhập", { batch_no: "Bắt buộc" });
      await client.query(
        `INSERT INTO batch (tenant_id, item_id, batch_no, expiry_date)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, item_id, batch_no) DO UPDATE SET
           expiry_date=COALESCE(EXCLUDED.expiry_date, batch.expiry_date)`,
        [tenantId, input.itemId, input.batchNo, input.expiryDate ?? null]);
      allocations = [{ batchNo: input.batchNo, qty: absQty }];
    } else {
      const batches = await batchQty(client, tenantId,
        input.itemId, input.warehouseId);
      if (input.batchNo) {
        const found = batches.find((b) => b.batchNo === input.batchNo);
        if (!found || new Decimal(found.qty).lt(absQty)) {
          throw new KernelError("INSUFFICIENT_STOCK",
            `Lô ${input.batchNo} còn ${found?.qty ?? "0"}, xuất ${absQty.toString()}`,
            { batch_no: input.batchNo });
        }
        allocations = [{ batchNo: input.batchNo, qty: absQty }];
      } else {
        allocations = [];
        let remaining = absQty;
        for (const batch of batches) {
          if (remaining.isZero()) break;
          const available = new Decimal(batch.qty);
          if (available.lte(0)) continue;
          const taken = Decimal.min(available, remaining);
          allocations.push({ batchNo: batch.batchNo, qty: taken });
          remaining = remaining.minus(taken);
        }
        if (remaining.gt(0)) throw new KernelError("INSUFFICIENT_STOCK",
          `Tồn theo lô không đủ: thiếu ${remaining.toString()}`,
          { batch_no: "FEFO không đủ tồn" });
      }
    }
  }
  await applySerials(client, tenantId, input, purpose);
  const forceSync = input.forceSync || hasBatch || hasSerial;
  const entries: StockLedgerEntry[] = [];
  let amount = new Decimal(0);
  let reposting = false;
  // Serial gắn vào SLE đầu tiên khi tách lô (tổng serial vẫn truy vết được).
  for (const [index, alloc] of allocations.entries()) {
    const result = await postStockWithRepost(client, tenantId, {
      ...input,
      actualQty: (qty.gt(0) ? alloc.qty : alloc.qty.negated()).toString(),
      ...(alloc.batchNo ? { batchId: alloc.batchNo } : {}),
      serialIds: index === 0 ? serialNos : [],
    }, forceSync ? { syncLimit: Number.MAX_SAFE_INTEGER } : undefined);
    if (result.status === "reposting") { reposting = true; continue; }
    entries.push(result.entry);
    amount = amount.plus(
      new Decimal(result.entry.stockValueDifference).abs());
  }
  return { amount, reposting, entries,
    valuationRate: entries[entries.length - 1]?.valuationRate ?? "0" };
}
