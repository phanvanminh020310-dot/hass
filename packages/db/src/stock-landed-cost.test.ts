import {
  deliveryNoteDef, landedCostVoucherDef, purchaseReceiptDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { getBin } from "./stock.js";
import { registerLandedCostHooks } from "./stock-landed-cost.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-X1 Landed Cost Voucher", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = ""; let itemId = ""; let prName = "";
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    registerStockReceiptDeliveryHooks(); registerLandedCostHooks();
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
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      prName = pr.name;
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "10", basic_rate: "100" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
      const dn = await createDocument(c, tenantId, deliveryNoteDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-02", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, dn.id, "items",
        [{ data: { item_code: "SP-001", qty: "5" } }]);
      await submitDocument(c, tenantId, deliveryNoteDef, dn.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("LCV vận chuyển 200 cho PR 10@100 đã xuất 5: rate 120, tồn 5/600, COGS +100", async () => {
    const binBefore = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(binBefore).toMatchObject({ actualQty: "5", stockValue: "500" });
    const lcv = await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, landedCostVoucherDef, {
        company: "Công ty A", posting_date: "2026-03-03",
        purchase_receipt: prName, expense_account: "6410",
        distribution_basis: "Amount",
      }, userId);
      await syncChildren(c, tenantId, d.id, "charges",
        [{ data: { description: "Vận chuyển", amount: "200" } }]);
      return d;
    });
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, landedCostVoucherDef, lcv.id));
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, lcv.id));
    expect(submitted.data["total_charges"]).toBe("200");
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toMatchObject({
      actualQty: "5", stockValue: "600", valuationRate: "120" });
    // GL LCV: Dr Stock 100 (phần còn tồn) + Dr COGS 100 (phần đã xuất) / Cr 6410 200
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { companyId }));
    const net = (account: string) => gl
      .filter((e) => e.accountId === accounts[account])
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(net("1560")).toBe(600);
    expect(net("6320")).toBe(600);
    expect(net("6410")).toBe(-200);
    expect(net("3311")).toBe(-1000);
  });
});
