import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { getBin } from "./stock.js";
import { listBatches, listSerials } from "./stock-batch.js";

/**
 * Pick List + Putaway (M6-X2, parity ERPNext): gợi ý lấy hàng FEFO theo lô
 * (hạn dùng sớm nhất trước) kèm serial Active, báo shortfall khi thiếu tồn;
 * putaway rule gợi ý kho cất hàng theo mặt hàng/nhóm mặt hàng.
 * Pick list là gợi ý đọc-only: ghi sổ vẫn qua Delivery Note/Stock Entry
 * (FEFO ở tầng ghi sổ đã ép ở M6-T07), không giữ chỗ tồn tại đây.
 */
export interface PutawaySuggestion {
  warehouseId: string; warehouseCode: string; source: "item" | "item_group";
}

export async function setPutawayRule(
  client: PoolClient, tenantId: string, input: {
    itemId?: string; itemGroup?: string; warehouseId: string; priority?: number;
  },
): Promise<void> {
  if ((input.itemId === undefined) === (input.itemGroup === undefined)) {
    throw new KernelError("VALIDATION",
      "Putaway rule phải theo đúng một trong: mặt hàng hoặc nhóm mặt hàng");
  }
  let groupId: string | null = null;
  if (input.itemGroup) {
    const g = await client.query<{ id: string }>(
      "SELECT id FROM item_group WHERE tenant_id=$1 AND name=$2",
      [tenantId, input.itemGroup]);
    groupId = g.rows[0]?.id ?? null;
    if (!groupId) throw new KernelError("VALIDATION",
      `Nhóm mặt hàng không tồn tại: ${input.itemGroup}`,
      { item_group: input.itemGroup });
  }
  const wh = await client.query<{ id: string }>(
    `SELECT id FROM warehouse WHERE tenant_id=$1 AND id=$2
       AND is_group=false AND disabled=false`, [tenantId, input.warehouseId]);
  if (!wh.rows[0]) throw new KernelError("VALIDATION",
    "Kho cất hàng không hợp lệ", { warehouse: input.warehouseId });
  if (input.itemId) {
    await client.query(
      `INSERT INTO putaway_rule (tenant_id, item_id, warehouse_id, priority)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, item_id) WHERE item_id IS NOT NULL
       DO UPDATE SET warehouse_id=EXCLUDED.warehouse_id,
         priority=EXCLUDED.priority`,
      [tenantId, input.itemId, input.warehouseId, input.priority ?? 1]);
  } else {
    await client.query(
      `INSERT INTO putaway_rule (tenant_id, item_group_id, warehouse_id, priority)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, item_group_id) WHERE item_group_id IS NOT NULL
       DO UPDATE SET warehouse_id=EXCLUDED.warehouse_id,
         priority=EXCLUDED.priority`,
      [tenantId, groupId, input.warehouseId, input.priority ?? 1]);
  }
}

export async function suggestPutawayWarehouse(
  client: PoolClient, tenantId: string, itemId: string,
): Promise<PutawaySuggestion | null> {
  const rows = await client.query<{
    warehouse_id: string; code: string; source: "item" | "item_group";
  }>(
    `SELECT r.warehouse_id, w.code,
       CASE WHEN r.item_id IS NOT NULL THEN 'item' ELSE 'item_group' END AS source
     FROM putaway_rule r
     JOIN warehouse w ON w.id=r.warehouse_id
     JOIN item i ON i.id=$2 AND i.tenant_id=$1
     WHERE r.tenant_id=$1 AND w.disabled=false
       AND (r.item_id=$2 OR r.item_group_id=i.item_group_id)
     ORDER BY (r.item_id IS NOT NULL) DESC, r.priority ASC LIMIT 1`,
    [tenantId, itemId]);
  const row = rows.rows[0];
  return row ? { warehouseId: row.warehouse_id, warehouseCode: row.code,
    source: row.source } : null;
}

export interface PickListLine {
  batchNo: string | null; expiryDate: string | null; qty: string;
  serialNos: string[];
}
export interface PickList {
  itemId: string; warehouseId: string; requestedQty: string;
  pickedQty: string; shortfallQty: string; lines: PickListLine[];
}

export async function generatePickList(
  client: PoolClient, tenantId: string, input: {
    itemId: string; warehouseId: string; qty: string;
  },
): Promise<PickList> {
  const requested = new Decimal(input.qty);
  if (requested.lte(0)) throw new KernelError("VALIDATION",
    "Số lượng lấy hàng phải lớn hơn 0", { qty: input.qty });
  const item = await client.query<{ has_batch_no: boolean; has_serial_no: boolean }>(
    "SELECT has_batch_no, has_serial_no FROM item WHERE tenant_id=$1 AND id=$2",
    [tenantId, input.itemId]);
  if (!item.rows[0]) throw new KernelError("VALIDATION",
    "Mặt hàng không tồn tại", { item: input.itemId });
  const bin = await getBin(client, tenantId, input.itemId, input.warehouseId);
  const available = new Decimal(bin?.actualQty ?? "0");
  const picked = Decimal.min(requested, Decimal.max(available, 0));
  const lines: PickListLine[] = [];
  if (item.rows[0].has_batch_no) {
    // listBatches đã sắp FEFO (hạn dùng sớm nhất trước, không hạn cuối).
    let remaining = picked;
    for (const batch of await listBatches(client, tenantId,
      input.itemId, input.warehouseId)) {
      if (remaining.lte(0)) break;
      const batchQty = new Decimal(batch.qty);
      if (batchQty.lte(0)) continue;
      const take = Decimal.min(batchQty, remaining);
      lines.push({ batchNo: batch.batchNo, expiryDate: batch.expiryDate,
        qty: take.toString(), serialNos: [] });
      remaining = remaining.minus(take);
    }
  } else if (picked.gt(0)) {
    lines.push({ batchNo: null, expiryDate: null, qty: picked.toString(),
      serialNos: [] });
  }
  if (item.rows[0].has_serial_no && picked.gt(0)) {
    if (!picked.isInteger()) throw new KernelError("VALIDATION",
      "Hàng serial phải lấy số lượng nguyên", { qty: input.qty });
    const serials = (await listSerials(client, tenantId, input.itemId))
      .filter((s) => s.status === "Active"
        && s.warehouseId === input.warehouseId)
      .slice(0, picked.toNumber()).map((s) => s.serialNo);
    const first = lines[0];
    if (first) first.serialNos = serials;
  }
  return { itemId: input.itemId, warehouseId: input.warehouseId,
    requestedQty: requested.toString(), pickedQty: picked.toString(),
    shortfallQty: requested.minus(picked).toString(), lines };
}
