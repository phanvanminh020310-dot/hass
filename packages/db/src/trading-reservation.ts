import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, type ChildRow } from "./child.js";
import type { DocumentRecord } from "./lifecycle.js";
import {
  resolveItemRef, resolveStockCompany, resolveWarehouseRef,
} from "./stock-entry.js";
import { getBin } from "./stock.js";
import { reserveStock, reservedQty } from "./stock-reservation.js";

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const decStr = (v: unknown): string =>
  typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0";

/** Giữ chỗ tồn khả dụng cho SO (không chặn đơn khi thiếu tồn, như ERPNext). */
export async function reserveForSalesOrder(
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

export async function releaseSalesOrderReservations(
  client: PoolClient, tenantId: string, soName: string,
  status: "Released" | "Fulfilled", qty?: string,
): Promise<void> {
  if (qty === undefined) {
    await client.query(
      `UPDATE stock_reservation SET status = $3, updated_at = now()
       WHERE tenant_id = $1 AND reserved_against_type = 'Sales Order'
         AND reserved_against_name = $2 AND status = 'Active'`,
      [tenantId, soName, status]);
    return;
  }
  // Giao một phần: giảm dần reservation Active theo thứ tự tạo.
  let remaining = new Decimal(qty);
  const rows = await client.query<{ id: string; qty: string }>(
    `SELECT id, qty::text FROM stock_reservation
     WHERE tenant_id = $1 AND reserved_against_type = 'Sales Order'
       AND reserved_against_name = $2 AND status = 'Active' ORDER BY created_at`,
    [tenantId, soName]);
  for (const row of rows.rows) {
    if (remaining.lte(0)) break;
    const held = new Decimal(row.qty);
    if (held.lte(remaining)) {
      await client.query(
        "UPDATE stock_reservation SET status='Fulfilled', updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [tenantId, row.id]);
      remaining = remaining.minus(held);
    } else {
      await client.query(
        "UPDATE stock_reservation SET qty = $3, updated_at = now() WHERE tenant_id=$1 AND id=$2",
        [tenantId, row.id, held.minus(remaining).toString()]);
      remaining = new Decimal(0);
    }
  }
}

async function soNameOf(
  client: PoolClient, tenantId: string, line: ChildRow,
): Promise<string | undefined> {
  if (str(line.data["source_doctype"]) === "Sales Order") {
    return str(line.data["source_name"]);
  }
  const soId = str(line.data["sales_order_id"]);
  if (!soId) return undefined;
  const r = await client.query<{ name: string }>(
    "SELECT name FROM document WHERE tenant_id=$1 AND id=$2", [tenantId, soId]);
  return r.rows[0]?.name;
}

/** DN ghi sổ: reservation của SO chuyển Fulfilled theo qty đã giao. */
export async function fulfillSalesOrderReservation(
  client: PoolClient, dn: DocumentRecord, lines: ChildRow[],
): Promise<void> {
  for (const line of lines) {
    if (line.data["delivered_by_supplier"] === true) continue;
    const soName = await soNameOf(client, dn.tenantId, line);
    if (soName) {
      await releaseSalesOrderReservations(
        client, dn.tenantId, soName, "Fulfilled", decStr(line.data["qty"]));
    }
  }
}

/** DN hủy: giữ chỗ lại cho SO còn ghi sổ theo tồn khả dụng sau đảo kho. */
export async function restoreSalesOrderReservation(
  client: PoolClient, dn: DocumentRecord,
): Promise<void> {
  const lines = await listChildren(client, dn.tenantId, dn.id, "items");
  for (const line of lines) {
    if (line.data["delivered_by_supplier"] === true) continue;
    const soId = str(line.data["sales_order_id"])
      ?? (str(line.data["source_doctype"]) === "Sales Order"
        ? str(line.data["source_id"]) : undefined);
    if (!soId) continue;
    const so = await client.query<{ name: string; docstatus: number;
      data: Record<string, unknown> }>(
      "SELECT name, docstatus, data FROM document WHERE tenant_id=$1 AND id=$2",
      [dn.tenantId, soId]);
    const row = so.rows[0];
    if (!row || row.docstatus !== 1) continue;
    const company = await resolveStockCompany(
      client, dn.tenantId, row.data["company"]);
    const warehouseRef = str(line.data["source_warehouse"])
      ?? str(line.data["warehouse"]) ?? str(row.data["warehouse"]);
    if (!warehouseRef) continue;
    const item = await resolveItemRef(client, dn.tenantId, line.data["item_code"]);
    const warehouse = await resolveWarehouseRef(
      client, dn.tenantId, company.id, warehouseRef, "Kho giao hàng");
    const bin = await getBin(client, dn.tenantId, item.id, warehouse.id);
    const available = new Decimal(bin?.actualQty ?? "0")
      .minus(await reservedQty(client, dn.tenantId, item.id, warehouse.id));
    const qty = Decimal.min(new Decimal(decStr(line.data["qty"])), available);
    if (qty.gt(0)) {
      await reserveStock(client, dn.tenantId, {
        companyId: company.id, itemId: item.id, warehouseId: warehouse.id,
        qty: qty.toString(),
        reservedAgainstType: "Sales Order", reservedAgainstName: row.name,
      });
    }
  }
}

export interface StockAvailability {
  itemCode: string; warehouseCode: string;
  actualQty: string; reservedQty: string; availableQty: string;
}

/** Tồn khả dụng = tồn thực − reserved Active (M7-T05, server tính P1). */
export async function stockAvailability(
  client: PoolClient, tenantId: string,
  itemCode: string, warehouseCode: string, companyRef: string,
): Promise<StockAvailability> {
  const company = await resolveStockCompany(client, tenantId, companyRef);
  const item = await resolveItemRef(client, tenantId, itemCode);
  const warehouse = await resolveWarehouseRef(
    client, tenantId, company.id, warehouseCode, "Kho");
  const bin = await getBin(client, tenantId, item.id, warehouse.id);
  const actual = new Decimal(bin?.actualQty ?? "0");
  const reserved = new Decimal(
    await reservedQty(client, tenantId, item.id, warehouse.id));
  return {
    itemCode: item.itemCode, warehouseCode: warehouse.code,
    actualQty: actual.toString(), reservedQty: reserved.toString(),
    availableQty: actual.minus(reserved).toString(),
  };
}
