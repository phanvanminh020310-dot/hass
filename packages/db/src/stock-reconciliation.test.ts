import { purchaseReceiptDef, stockReconciliationDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { getBin, listStockLedger } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { registerStockReconciliationHooks } from "./stock-reconciliation.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T08 Stock Reconciliation", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    registerStockReceiptDeliveryHooks(); registerStockReconciliationHooks();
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
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accounts[a.accountNumber] = a.id;
      }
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
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items", [
        { data: { item_code: "SP-001", qty: "10", basic_rate: "100" } },
        { data: { item_code: "SP-001", qty: "10", basic_rate: "120" } },
      ]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function reconcile(date: string, counted: string, rate?: string) {
    const created = await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, stockReconciliationDef, {
        company: "Công ty A", posting_date: date, warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, d.id, "items", [{ data: {
        item_code: "SP-001", qty: counted,
        ...(rate ? { basic_rate: rate } : {}),
      } }]);
      return d;
    });
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, stockReconciliationDef, created.id));
    return withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, created.id));
  }
  const bin = () => withTenant(db.pool, tenantId, (c) =>
    getBin(c, tenantId, itemId, warehouseId));

  it("đếm 15 < tồn 20: xuất điều chỉnh 5 cost 550, GL Dr điều chỉnh/Cr Stock", async () => {
    expect(await bin()).toMatchObject({ actualQty: "20", stockValue: "2200" });
    const rec = await reconcile("2026-03-05", "15");
    expect(rec.data["total_amount"]).toBe("550");
    expect(await bin()).toMatchObject({
      actualQty: "15", stockValue: "1650", valuationRate: "110" });
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId,
        { voucherType: "Stock Reconciliation", voucherId: rec.name }));
    expect(gl.find((e) => e.accountId === accounts["6422"])?.debit).toBe("550.0000");
    expect(gl.find((e) => e.accountId === accounts["1560"])?.credit).toBe("550.0000");
  });

  it("đếm 18 > tồn 15 giá tham số 120: nhập 3 giá trị 360, rate mới 111.67", async () => {
    const rec = await reconcile("2026-03-06", "18", "120");
    expect(rec.data["total_amount"]).toBe("360");
    const b = await bin();
    expect(b?.actualQty).toBe("18");
    expect(b?.stockValue).toBe("2010");
    expect(Number(b?.valuationRate)).toBeCloseTo(111.6667, 3);
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId,
        { voucherType: "Stock Reconciliation", voucherId: rec.name }));
    expect(gl.find((e) => e.accountId === accounts["1560"])?.debit).toBe("360.0000");
    expect(gl.find((e) => e.accountId === accounts["6422"])?.credit).toBe("360.0000");
    // Hủy khôi phục về 15/1650
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, stockReconciliationDef, rec.id));
    expect(await bin()).toMatchObject({ actualQty: "15", stockValue: "1650" });
  });

  it("đếm bằng tồn: không ghi SLE/GL, tổng 0", async () => {
    const before = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { itemId, warehouseId }));
    const rec = await reconcile("2026-03-07", "15");
    expect(rec.data["total_amount"]).toBe("0");
    const after = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { itemId, warehouseId }));
    expect(after).toHaveLength(before.length);
  });
});
