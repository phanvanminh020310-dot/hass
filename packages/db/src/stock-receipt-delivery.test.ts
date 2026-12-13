import { deliveryNoteDef, purchaseReceiptDef } from "@hass/meta";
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
import { createCustomer, createSupplier } from "./parties.js";
import { getBin } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T06 Purchase Receipt / Delivery Note + GL vĩnh viễn", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};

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
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function doc(kind: "Purchase Receipt" | "Delivery Note", date: string,
    lines: Record<string, unknown>[], party = kind === "Purchase Receipt"
      ? "Nhà cung cấp XYZ" : "Công ty ABC") {
    const def = kind === "Purchase Receipt" ? purchaseReceiptDef : deliveryNoteDef;
    const created = await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, def, {
        company: "Công ty A", posting_date: date, warehouse: "KHO-CHINH",
        ...(kind === "Purchase Receipt" ? { supplier: party } : { customer: party }),
      }, userId);
      await syncChildren(c, tenantId, d.id, "items",
        lines.map((data) => ({ data })));
      return d;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, created.id));
    return withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, created.id));
  }
  const bin = () => withTenant(db.pool, tenantId, (c) =>
    getBin(c, tenantId, itemId, warehouseId));
  const glOf = (type: string, name: string) => withTenant(db.pool, tenantId, (c) =>
    listGLEntries(c, tenantId, { voucherType: type, voucherId: name }));

  it("PR 10@100 + 10@120: Dr Stock/Cr SRBNB 2200; DN xuất 5: Dr COGS/Cr Stock 550 giá thực", async () => {
    const pr1 = await doc("Purchase Receipt", "2026-03-01",
      [{ item_code: "SP-001", qty: "10", basic_rate: "100" }]);
    const pr2 = await doc("Purchase Receipt", "2026-03-02",
      [{ item_code: "SP-001", qty: "10", basic_rate: "120" }]);
    expect(pr1.data["total_amount"]).toBe("1000");
    expect(pr2.data["total_amount"]).toBe("1200");
    expect(await bin()).toMatchObject({
      actualQty: "20", stockValue: "2200", valuationRate: "110" });
    for (const [pr, amount] of [[pr1, "1000.0000"], [pr2, "1200.0000"]] as const) {
      const gl = await glOf("Purchase Receipt", pr.name);
      expect(gl.find((e) => e.accountId === accounts["1560"])?.debit).toBe(amount);
      expect(gl.find((e) => e.accountId === accounts["3311"])?.credit).toBe(amount);
    }
    const dn = await doc("Delivery Note", "2026-03-03",
      [{ item_code: "SP-001", qty: "5" }]);
    expect(dn.data["total_amount"]).toBe("550");
    expect(await bin()).toMatchObject({ actualQty: "15", stockValue: "1650" });
    const glDn = await glOf("Delivery Note", dn.name);
    expect(glDn.find((e) => e.accountId === accounts["6320"])?.debit).toBe("550.0000");
    expect(glDn.find((e) => e.accountId === accounts["1560"])?.credit).toBe("550.0000");

    // Hủy DN đảo SLE+GL, tồn và GL kho khôi phục
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, deliveryNoteDef, dn.id));
    expect(await bin()).toMatchObject({ actualQty: "20", stockValue: "2200" });
    const glAfter = await glOf("Delivery Note", dn.name);
    const cogsNet = glAfter.filter((e) => e.accountId === accounts["6320"])
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(cogsNet).toBe(0);
  });

  it("đối tác không tồn tại / thiếu giá nhập bị chặn, không ghi tồn", async () => {
    await expect(doc("Purchase Receipt", "2026-03-04",
      [{ item_code: "SP-001", qty: "1", basic_rate: "100" }], "NCC Không Có"))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(doc("Delivery Note", "2026-03-04",
      [{ item_code: "SP-001", qty: "1" }], "Khách Không Có"))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(doc("Purchase Receipt", "2026-03-04",
      [{ item_code: "SP-001", qty: "1" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
    expect(await bin()).toMatchObject({ actualQty: "20", stockValue: "2200" });
  });
});
