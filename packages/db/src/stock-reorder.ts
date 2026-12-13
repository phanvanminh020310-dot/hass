import { Decimal, KernelError } from "@hass/core";
import { materialRequestDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { listChildren, syncChildren } from "./child.js";
import {
  createDocument, registerHooks, type DocumentRecord,
} from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getBin } from "./stock.js";
import {
  resolveStockCompany, setDocProjection, stockDecField, stockStr,
} from "./stock-entry.js";
import { reservedQty } from "./stock-reservation.js";
import { getWarehouse } from "./warehouse.js";

/**
 * Reorder + Material Request (M6-T09): projected qty = tồn thực + số lượng
 * trên Material Request đang mở − reserved Active (M6-X3).
 * Job tạo MR nháp khi projected < mức đặt hàng; idempotent vì MR vừa tạo
 * đã tính vào projected nên chạy lại không tạo trùng.
 */
export interface ProjectedQty {
  actualQty: string; orderedQty: string; reservedQty: string;
  projectedQty: string;
}
export async function setItemReorder(
  client: PoolClient, tenantId: string, input: {
    itemId: string; warehouseId: string; reorderLevel: string;
    reorderQty: string; materialRequestType?: string;
  },
): Promise<void> {
  if (new Decimal(input.reorderQty).lte(0)
    || new Decimal(input.reorderLevel).lt(0)) {
    throw new KernelError("VALIDATION",
      "Mức đặt hàng >= 0 và số lượng đặt > 0", { reorder_qty: input.reorderQty });
  }
  await client.query(
    `INSERT INTO item_reorder (tenant_id, item_id, warehouse_id, reorder_level,
       reorder_qty, material_request_type) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, item_id, warehouse_id) DO UPDATE SET
       reorder_level=EXCLUDED.reorder_level, reorder_qty=EXCLUDED.reorder_qty,
       material_request_type=EXCLUDED.material_request_type`,
    [tenantId, input.itemId, input.warehouseId, input.reorderLevel,
     input.reorderQty, input.materialRequestType ?? "Purchase"]);
}

export async function getProjectedQty(
  client: PoolClient, tenantId: string, itemId: string, warehouseId: string,
): Promise<ProjectedQty> {
  const bin = await getBin(client, tenantId, itemId, warehouseId);
  const actual = new Decimal(bin?.actualQty ?? "0");
  const warehouse = await getWarehouse(client, tenantId, warehouseId);
  const item = (await client.query<{ item_code: string }>(
    "SELECT item_code FROM item WHERE tenant_id=$1 AND id=$2",
    [tenantId, itemId])).rows[0];
  const open = await client.query<{ qty: string }>(
    `SELECT COALESCE(SUM((ch.data->>'qty')::numeric), 0)::text AS qty
     FROM document d JOIN document_child ch
       ON ch.tenant_id=d.tenant_id AND ch.parent_id=d.id AND ch.fieldname='items'
     WHERE d.tenant_id=$1 AND d.doctype='Material Request' AND d.docstatus IN (0,1)
       AND COALESCE(d.data->>'status','') NOT IN ('Đã hoàn thành','Đã hủy')
       AND ch.data->>'item_code'=$2
       AND COALESCE(ch.data->>'target_warehouse', d.data->>'warehouse') IN ($3,$4,$5)`,
    [tenantId, item?.item_code ?? "", warehouse.code, warehouse.name, warehouseId]);
  const ordered = new Decimal(open.rows[0]?.qty ?? "0");
  const reserved = new Decimal(await reservedQty(client, tenantId, itemId, warehouseId));
  return { actualQty: actual.toString(), orderedQty: ordered.toString(),
    reservedQty: reserved.toString(),
    projectedQty: actual.plus(ordered).minus(reserved).toString() };
}

export interface CreatedMaterialRequest {
  id: string; name: string;
  lines: { itemCode: string; qty: string; warehouseCode: string }[];
}
export async function checkReorderLevels(
  client: PoolClient, tenantId: string,
  input: { companyId: string; userId: string },
): Promise<{ created: CreatedMaterialRequest[] }> {
  const company = await resolveStockCompany(client, tenantId, input.companyId);
  const rows = (await client.query<{ item_id: string; item_code: string;
    warehouse_id: string; warehouse_code: string; reorder_level: string;
    reorder_qty: string; material_request_type: string }>(
    `SELECT r.item_id, i.item_code, r.warehouse_id, w.code AS warehouse_code,
       r.reorder_level::text, r.reorder_qty::text, r.material_request_type
     FROM item_reorder r
     JOIN item i ON i.tenant_id=r.tenant_id AND i.id=r.item_id
     JOIN warehouse w ON w.tenant_id=r.tenant_id AND w.id=r.warehouse_id
     WHERE r.tenant_id=$1 AND w.company_id=$2 AND NOT i.disabled AND NOT w.disabled
     ORDER BY w.code, i.item_code`, [tenantId, company.id])).rows;
  const groups = new Map<string, { warehouseCode: string; type: string;
    lines: { itemCode: string; qty: string; warehouseCode: string }[] }>();
  for (const row of rows) {
    const projected = await getProjectedQty(client, tenantId,
      row.item_id, row.warehouse_id);
    const level = new Decimal(row.reorder_level);
    const projectedQty = new Decimal(projected.projectedQty);
    if (projectedQty.gte(level)) continue;
    const qty = Decimal.max(new Decimal(row.reorder_qty),
      level.minus(projectedQty));
    const key = `${row.warehouse_code}|${row.material_request_type}`;
    const group = groups.get(key) ?? { warehouseCode: row.warehouse_code,
      type: row.material_request_type, lines: [] };
    group.lines.push({ itemCode: row.item_code, qty: qty.toString(),
      warehouseCode: row.warehouse_code });
    groups.set(key, group);
  }
  const created: CreatedMaterialRequest[] = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const group of groups.values()) {
    const doc = await createDocument(client, tenantId, materialRequestDef, {
      company: company.name, material_request_type: group.type,
      posting_date: today, warehouse: group.warehouseCode,
      status: "Chờ xử lý",
      remarks: "Tự động tạo do tồn dưới mức đặt hàng (reorder)",
    }, input.userId);
    await syncChildren(client, tenantId, doc.id, "items",
      group.lines.map((line) => ({ data: {
        item_code: line.itemCode, qty: line.qty,
        target_warehouse: line.warehouseCode } })));
    await emitOutbox(client, tenantId, "material_request.auto_created",
      { name: doc.name, lines: group.lines });
    created.push({ id: doc.id, name: doc.name, lines: group.lines });
  }
  return { created };
}

/** Controller Material Request: validate dòng hàng, trạng thái theo vòng đời. */
export function registerMaterialRequestHooks(): void {
  registerHooks("Material Request", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!stockStr(doc.data["posting_date"])) throw new KernelError("VALIDATION",
        "Thiếu ngày yêu cầu", { posting_date: "Bắt buộc" });
    },
    beforeSubmit: async (doc: DocumentRecord, client) => {
      const lines = await listChildren(client, doc.tenantId, doc.id, "items");
      if (lines.length === 0) throw new KernelError("VALIDATION",
        "Yêu cầu vật tư chưa có dòng hàng", { items: "Bắt buộc" });
      for (const row of lines) {
        if (stockDecField(row.data, "qty").lte(0)) {
          throw new KernelError("VALIDATION",
            "Số lượng yêu cầu phải lớn hơn 0", { qty: "Phải > 0" });
        }
      }
      await setDocProjection(client, doc, { status: "Đã ghi sổ" });
    },
    onCancel: async (doc, client) => {
      await setDocProjection(client, doc, { status: "Đã hủy" });
    },
  });
}
