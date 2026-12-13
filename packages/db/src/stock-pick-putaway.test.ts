import { purchaseReceiptDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import {
  generatePickList, setPutawayRule, suggestPutawayWarehouse,
} from "./stock-pick-putaway.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-X2 Pick list FEFO + putaway rule", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let warehouseId = ""; let warehouseBId = ""; let itemId = ""; let serialItemId = "";

  beforeAll(async () => {
    registerStockReceiptDeliveryHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      await applyChartTemplate(c, tenantId, comp.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kho@x.local','Thủ kho','Stock User') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", name: "Tất cả kho", code: "ALL",
        isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", name: "Kho chính", code: "KHO-CHINH",
        parentId: root.id })).id;
      warehouseBId = (await createWarehouse(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", name: "Kho phụ", code: "KHO-PHU",
        parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-LO", name: "Hàng lô", itemGroup: "Thực phẩm",
        hasBatchNo: true })).id;
      serialItemId = (await createItem(c, tenantId, {
        itemCode: "SP-SN", name: "Hàng serial", hasSerialNo: true })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items", [
        { data: { item_code: "SP-LO", qty: "10", basic_rate: "100",
          batch_no: "LO-MUON", expiry_date: "2027-06-01" } },
        { data: { item_code: "SP-LO", qty: "10", basic_rate: "120",
          batch_no: "LO-SOM", expiry_date: "2026-09-01" } },
        { data: { item_code: "SP-SN", qty: "3", basic_rate: "1000",
          serial_no: "SN-A\nSN-B\nSN-C" } },
      ]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("putaway: rule theo mặt hàng thắng rule theo nhóm", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await setPutawayRule(c, tenantId, {
        itemGroup: "Thực phẩm", warehouseId: warehouseBId, priority: 1 });
      const byGroup = await suggestPutawayWarehouse(c, tenantId, itemId);
      expect(byGroup?.warehouseCode).toBe("KHO-PHU");
      await setPutawayRule(c, tenantId, {
        itemId, warehouseId, priority: 5 });
      const byItem = await suggestPutawayWarehouse(c, tenantId, itemId);
      expect(byItem?.warehouseCode).toBe("KHO-CHINH");
      expect(byItem?.source).toBe("item");
      const none = await suggestPutawayWarehouse(c, tenantId, serialItemId);
      expect(none).toBeNull();
    });
  });

  it("pick list FEFO: lấy LO-SOM trước, báo shortfall khi thiếu", async () => {
    const pick = await withTenant(db.pool, tenantId, (c) =>
      generatePickList(c, tenantId, {
        itemId, warehouseId, qty: "15" }));
    expect(pick.lines).toEqual([
      expect.objectContaining({ batchNo: "LO-SOM", qty: "10" }),
      expect.objectContaining({ batchNo: "LO-MUON", qty: "5" }),
    ]);
    expect(pick.shortfallQty).toBe("0");
    const short = await withTenant(db.pool, tenantId, (c) =>
      generatePickList(c, tenantId, { itemId, warehouseId, qty: "25" }));
    expect(short.pickedQty).toBe("20");
    expect(short.shortfallQty).toBe("5");
  });

  it("pick list serial: gợi ý serial Active tại kho", async () => {
    const pick = await withTenant(db.pool, tenantId, (c) =>
      generatePickList(c, tenantId, {
        itemId: serialItemId, warehouseId, qty: "2" }));
    expect(pick.lines[0]?.serialNos).toEqual(["SN-A", "SN-B"]);
    expect(pick.shortfallQty).toBe("0");
  });
});
