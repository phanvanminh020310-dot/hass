import { purchaseReceiptDef, salesOrderDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { setTradingSetting } from "./links.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { stockAvailability } from "./trading-reservation.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-T05 credit limit + tồn khả dụng khi tạo SO", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";

  beforeAll(async () => {
    registerTradingHooks(); registerStockReceiptDeliveryHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      const companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, {
        name: "Công ty ABC", creditLimit: "100000" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "50", basic_rate: "600" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeSO(qty: string) {
    return withTenant(db.pool, tenantId, async (c) => {
      const so = await createDocument(c, tenantId, salesOrderDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-02", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, so.id, "items", [{ data: {
        item_code: "SP-001", qty, rate: "1000", warehouse: "KHO-CHINH",
      } }]);
      await syncChildren(c, tenantId, so.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      return so;
    });
  }

  it("SO 66000 qua (cảnh báo thiếu tồn 50<60); SO2 vượt limit Block chặn; Warn cho qua", async () => {
    const so1 = await makeSO("60");
    const submitted1 = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesOrderDef, so1.id));
    expect(submitted1.data["grand_total"]).toBe("66000");
    expect(String(submitted1.data["stock_warning"])).toContain("khả dụng 50");
    expect(submitted1.data["credit_warning"]).toBeUndefined();

    const availability = await withTenant(db.pool, tenantId, (c) =>
      stockAvailability(c, tenantId, "SP-001", "KHO-CHINH", "Công ty A"));
    expect(availability).toMatchObject({
      actualQty: "50", reservedQty: "50", availableQty: "0" });

    const so2 = await makeSO("60");
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesOrderDef, so2.id)),
    ).rejects.toThrowError(/hạn mức tín dụng/);

    await withTenant(db.pool, tenantId, (c) =>
      setTradingSetting(c, tenantId, { creditLimitAction: "Warn" }));
    const submitted2 = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesOrderDef, so2.id));
    expect(String(submitted2.data["credit_warning"]))
      .toContain("132000 > hạn mức 100000");
  });
});
