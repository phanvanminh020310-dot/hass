import { materialRequestDef, purchaseReceiptDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { listChildren, syncChildren } from "./child.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import {
  checkReorderLevels, getProjectedQty, registerMaterialRequestHooks,
  setItemReorder,
} from "./stock-reorder.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T09 Reorder + Material Request tự động + projected qty", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = ""; let itemId = ""; let item2Id = "";

  beforeAll(async () => {
    registerStockReceiptDeliveryHooks(); registerMaterialRequestHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kho@x.local','Thủ kho','Stock User') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      item2Id = (await createItem(c, tenantId, {
        itemCode: "SP-002", name: "Sản phẩm 2" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items", [
        { data: { item_code: "SP-001", qty: "5", basic_rate: "100" } },
        { data: { item_code: "SP-002", qty: "50", basic_rate: "100" } },
      ]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
      await setItemReorder(c, tenantId, {
        itemId, warehouseId, reorderLevel: "10", reorderQty: "20" });
      await setItemReorder(c, tenantId, {
        itemId: item2Id, warehouseId, reorderLevel: "10", reorderQty: "20" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("tồn 5 < mức 10: tạo MR 20, projected 25; chạy lại idempotent không trùng", async () => {
    const first = await withTenant(db.pool, tenantId, (c) =>
      checkReorderLevels(c, tenantId, { companyId, userId }));
    expect(first.created).toHaveLength(1);
    expect(first.created[0]?.lines).toEqual([
      { itemCode: "SP-001", qty: "20", warehouseCode: "KHO-CHINH" }]);
    const mrId = first.created[0]?.id ?? "";
    const mr = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, mrId));
    expect(mr.doctype).toBe("Material Request");
    expect(mr.data["status"]).toBe("Chờ xử lý");
    const projected = await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, itemId, warehouseId));
    expect(projected).toEqual({
      actualQty: "5", orderedQty: "20", reservedQty: "0", projectedQty: "25" });
    const second = await withTenant(db.pool, tenantId, (c) =>
      checkReorderLevels(c, tenantId, { companyId, userId }));
    expect(second.created).toHaveLength(0);
    // SP-002 tồn 50 trên mức: không có MR
    const projected2 = await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, item2Id, warehouseId));
    expect(projected2.projectedQty).toBe("50");
  });

  it("MR ghi sổ vẫn tính projected; hủy MR thì job tạo lại MR mới", async () => {
    const mrs = await withTenant(db.pool, tenantId, (c) => c.query<{ id: string }>(
      `SELECT id FROM document WHERE tenant_id=$1 AND doctype='Material Request'
         AND docstatus=0`, [tenantId]));
    const mrId = mrs.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, materialRequestDef, mrId));
    expect((await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, itemId, warehouseId))).projectedQty).toBe("25");
    const lines = await withTenant(db.pool, tenantId, (c) =>
      listChildren(c, tenantId, mrId, "items"));
    expect(lines[0]?.data["qty"]).toBe("20");
    await withTenant(db.pool, tenantId, (c) => c.query(
      "UPDATE document SET docstatus=2 WHERE tenant_id=$1 AND id=$2",
      [tenantId, mrId]));
    expect((await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, itemId, warehouseId))).projectedQty).toBe("5");
    const again = await withTenant(db.pool, tenantId, (c) =>
      checkReorderLevels(c, tenantId, { companyId, userId }));
    expect(again.created).toHaveLength(1);
  });
});
