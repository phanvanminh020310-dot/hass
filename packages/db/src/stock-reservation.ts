import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { getBin, lockStock } from "./stock.js";

/**
 * Stock Reservation (M6-X3, parity ERPNext): giữ chỗ tồn cho Sales Order/
 * chứng từ khác; khả dụng = tồn thực − reserved Active, không giữ vượt.
 * Projected qty trừ reserved (stock-reorder). Giải phóng khi hủy đơn,
 * Fulfilled khi đã giao hàng.
 */
export interface StockReservation {
  id: string; companyId: string; itemId: string; warehouseId: string;
  qty: string; reservedAgainstType: string | null;
  reservedAgainstName: string | null; status: string;
}
interface Row {
  id: string; company_id: string; item_id: string; warehouse_id: string;
  qty: string; reserved_against_type: string | null;
  reserved_against_name: string | null; status: string;
}
const toRecord = (r: Row): StockReservation => ({
  id: r.id, companyId: r.company_id, itemId: r.item_id,
  warehouseId: r.warehouse_id, qty: r.qty,
  reservedAgainstType: r.reserved_against_type,
  reservedAgainstName: r.reserved_against_name, status: r.status,
});

export async function reservedQty(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<string> {
  const r = await client.query<{ qty: string }>(
    `SELECT COALESCE(SUM(qty),0)::text AS qty FROM stock_reservation
     WHERE tenant_id=$1 AND item_id=$2 AND warehouse_id=$3 AND status='Active'`,
    [tenantId, itemId, warehouseId]);
  return r.rows[0]?.qty ?? "0";
}

export async function reserveStock(
  client: PoolClient, tenantId: string, input: {
    companyId: string; itemId: string; warehouseId: string; qty: string;
    reservedAgainstType?: string; reservedAgainstName?: string;
  },
): Promise<StockReservation> {
  const qty = new Decimal(input.qty);
  if (qty.lte(0)) throw new KernelError("VALIDATION",
    "Số lượng giữ chỗ phải lớn hơn 0", { qty: input.qty });
  await lockStock(client, tenantId, input.itemId, input.warehouseId);
  const bin = await getBin(client, tenantId, input.itemId, input.warehouseId);
  const available = new Decimal(bin?.actualQty ?? "0")
    .minus(await reservedQty(client, tenantId, input.itemId, input.warehouseId));
  if (qty.gt(available)) throw new KernelError("INSUFFICIENT_STOCK",
    `Tồn khả dụng không đủ để giữ chỗ: còn ${available.toString()}, giữ ${qty.toString()}`,
    { qty: `Khả dụng ${available.toString()}` });
  const r = await client.query<Row>(
    `INSERT INTO stock_reservation (tenant_id, company_id, item_id,
       warehouse_id, qty, reserved_against_type, reserved_against_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [tenantId, input.companyId, input.itemId, input.warehouseId, qty.toString(),
     input.reservedAgainstType ?? null, input.reservedAgainstName ?? null]);
  return toRecord(r.rows[0] as Row);
}

async function setStatus(
  client: PoolClient, tenantId: string, id: string, status: string,
): Promise<StockReservation> {
  const r = await client.query<Row>(
    `UPDATE stock_reservation SET status=$3, updated_at=now()
     WHERE tenant_id=$1 AND id=$2 AND status='Active' RETURNING *`,
    [tenantId, id, status]);
  if (!r.rows[0]) throw new KernelError("DOCSTATUS_INVALID",
    "Giữ chỗ không tồn tại hoặc không còn Active", { reservation: id });
  return toRecord(r.rows[0]);
}
export function releaseReservation(
  client: PoolClient, tenantId: string, id: string,
): Promise<StockReservation> {
  return setStatus(client, tenantId, id, "Released");
}
export function fulfillReservation(
  client: PoolClient, tenantId: string, id: string,
): Promise<StockReservation> {
  return setStatus(client, tenantId, id, "Fulfilled");
}

export async function listReservations(
  client: PoolClient, tenantId: string, filters?: {
    itemId?: string; warehouseId?: string; status?: string;
  },
): Promise<StockReservation[]> {
  const r = await client.query<Row>(
    `SELECT * FROM stock_reservation WHERE tenant_id=$1
       AND ($2::uuid IS NULL OR item_id=$2)
       AND ($3::uuid IS NULL OR warehouse_id=$3)
       AND ($4::text IS NULL OR status=$4)
     ORDER BY created_at`,
    [tenantId, filters?.itemId ?? null, filters?.warehouseId ?? null,
     filters?.status ?? null]);
  return r.rows.map(toRecord);
}
