import { purchaseReceiptDef, stockEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import { createDocument, getDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { getBin } from "./stock.js";
import { registerStockEntryHooks } from "./stock-entry.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { getProjectedQty } from "./stock-reorder.js";
import {
  releaseReservation, reserveStock,
} from "./stock-reservation.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-X3 Reservation + in-transit", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = ""; let targetId = ""; let transitId = ""; let itemId = "";

  beforeAll(async () => {
    registerStockEntryHooks(); registerStockReceiptDeliveryHooks();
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
      targetId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho phụ", code: "KHO-PHU", parentId: root.id })).id;
      transitId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho đang vận chuyển", code: "KHO-TRANSIT",
        parentId: root.id, isTransit: true })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "15", basic_rate: "100" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("reserve 10/15: projected 5, reserve thêm 6 bị chặn, release khôi phục", async () => {
    const reservation = await withTenant(db.pool, tenantId, (c) =>
      reserveStock(c, tenantId, { companyId, itemId, warehouseId, qty: "10",
        reservedAgainstType: "Sales Order", reservedAgainstName: "SO-00001" }));
    const projected = await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, itemId, warehouseId));
    expect(projected).toMatchObject({
      actualQty: "15", reservedQty: "10", projectedQty: "5" });
    await expect(withTenant(db.pool, tenantId, (c) =>
      reserveStock(c, tenantId, { companyId, itemId, warehouseId, qty: "6" })))
      .rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    await withTenant(db.pool, tenantId, (c) =>
      releaseReservation(c, tenantId, reservation.id));
    const after = await withTenant(db.pool, tenantId, (c) =>
      getProjectedQty(c, tenantId, itemId, warehouseId));
    expect(after).toMatchObject({ reservedQty: "0", projectedQty: "15" });
  });

  it("in-transit hai bước: nguồn→transit→đích, tồn đích chỉ tăng khi nhận", async () => {
    const step1 = await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, stockEntryDef, {
        company: "Công ty A", stock_entry_type: "Material Transfer",
        posting_date: "2026-03-02", from_warehouse: "KHO-CHINH",
        add_to_transit: true, transit_warehouse: "KHO-TRANSIT",
      }, userId);
      await syncChildren(c, tenantId, d.id, "items",
        [{ data: { item_code: "SP-001", qty: "5" } }]);
      await submitDocument(c, tenantId, stockEntryDef, d.id);
      return getDocument(c, tenantId, d.id);
    });
    expect(step1.data["status"]).toBe("Đang vận chuyển (in-transit)");
    const bins = await withTenant(db.pool, tenantId, async (c) => ({
      source: await getBin(c, tenantId, itemId, warehouseId),
      transit: await getBin(c, tenantId, itemId, transitId),
      target: await getBin(c, tenantId, itemId, targetId),
    }));
    expect(bins.source?.actualQty).toBe("10");
    expect(bins.transit).toMatchObject({ actualQty: "5", stockValue: "500" });
    expect(bins.target).toBeNull();
    // Xuất thường tại kho transit bị chặn.
    await expect(withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, stockEntryDef, {
        company: "Công ty A", stock_entry_type: "Material Issue",
        posting_date: "2026-03-03", from_warehouse: "KHO-TRANSIT",
      }, userId);
      await syncChildren(c, tenantId, d.id, "items",
        [{ data: { item_code: "SP-001", qty: "1" } }]);
      await submitDocument(c, tenantId, stockEntryDef, d.id);
    })).rejects.toMatchObject({ code: "VALIDATION" });
    await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, stockEntryDef, {
        company: "Công ty A", stock_entry_type: "Material Transfer",
        posting_date: "2026-03-04", from_warehouse: "KHO-TRANSIT",
        to_warehouse: "KHO-PHU",
      }, userId);
      await syncChildren(c, tenantId, d.id, "items",
        [{ data: { item_code: "SP-001", qty: "5" } }]);
      await submitDocument(c, tenantId, stockEntryDef, d.id);
    });
    const after = await withTenant(db.pool, tenantId, async (c) => ({
      transit: await getBin(c, tenantId, itemId, transitId),
      target: await getBin(c, tenantId, itemId, targetId),
    }));
    expect(after.transit?.actualQty).toBe("0");
    expect(after.target).toMatchObject({ actualQty: "5", stockValue: "500" });
  });
});
