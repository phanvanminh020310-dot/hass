import { deliveryNoteDef, purchaseReceiptDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { getBin, listStockLedger } from "./stock.js";
import { listBatches, listSerials } from "./stock-batch.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T07 Serial & Batch FEFO", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let warehouseId = "";
  const items: Record<string, string> = {};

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
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kho@x.local','Thủ kho','Stock User') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      items["LO-001"] = (await createItem(c, tenantId, {
        itemCode: "LO-001", name: "Hàng theo lô", hasBatchNo: true })).id;
      items["SN-001"] = (await createItem(c, tenantId, {
        itemCode: "SN-001", name: "Hàng serial", hasSerialNo: true })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function doc(kind: "Purchase Receipt" | "Delivery Note", date: string,
    lines: Record<string, unknown>[]) {
    const def = kind === "Purchase Receipt" ? purchaseReceiptDef : deliveryNoteDef;
    const created = await withTenant(db.pool, tenantId, async (c) => {
      const d = await createDocument(c, tenantId, def, {
        company: "Công ty A", posting_date: date, warehouse: "KHO-CHINH",
        ...(kind === "Purchase Receipt"
          ? { supplier: "Nhà cung cấp XYZ" } : { customer: "Công ty ABC" }),
      }, userId);
      await syncChildren(c, tenantId, d.id, "items",
        lines.map((data) => ({ data })));
      return d;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, created.id));
    return withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, created.id));
  }

  it("FEFO: xuất 15 không chỉ định lô lấy lô hạn sớm nhất trước (10 + 5)", async () => {
    await doc("Purchase Receipt", "2026-03-01", [
      { item_code: "LO-001", qty: "10", basic_rate: "100",
        batch_no: "LO-MUON", expiry_date: "2027-06-01" },
      { item_code: "LO-001", qty: "10", basic_rate: "120",
        batch_no: "LO-SOM", expiry_date: "2026-09-01" },
    ]);
    const dn = await doc("Delivery Note", "2026-03-02",
      [{ item_code: "LO-001", qty: "15" }]);
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { voucherType: "Delivery Note", voucherId: dn.name }));
    expect(ledger.map((e) => [e.batchId, e.actualQty]))
      .toEqual([["LO-SOM", "-10"], ["LO-MUON", "-5"]]);
    const batches = await withTenant(db.pool, tenantId, (c) =>
      listBatches(c, tenantId, items["LO-001"] ?? "", warehouseId));
    expect(batches.map((b) => [b.batchNo, b.qty]))
      .toEqual([["LO-SOM", "0"], ["LO-MUON", "5"]]);
    // Chỉ định lô quá số lượng lô bị chặn
    await expect(doc("Delivery Note", "2026-03-03",
      [{ item_code: "LO-001", qty: "6", batch_no: "LO-MUON" }]))
      .rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    // Nhập hàng lô mà thiếu số lô bị chặn
    await expect(doc("Purchase Receipt", "2026-03-03",
      [{ item_code: "LO-001", qty: "1", basic_rate: "100" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("serial: xuất 1, xuất lại cùng serial bị chặn, hủy khôi phục rồi xuất lại được", async () => {
    await doc("Purchase Receipt", "2026-03-01",
      [{ item_code: "SN-001", qty: "3", basic_rate: "1000",
         serial_no: "SN-A\nSN-B\nSN-C" }]);
    const dn = await doc("Delivery Note", "2026-03-02",
      [{ item_code: "SN-001", qty: "1", serial_no: "SN-A" }]);
    let serials = await withTenant(db.pool, tenantId, (c) =>
      listSerials(c, tenantId, items["SN-001"] ?? ""));
    expect(serials.map((s) => [s.serialNo, s.status])).toEqual([
      ["SN-A", "Delivered"], ["SN-B", "Active"], ["SN-C", "Active"]]);
    await expect(doc("Delivery Note", "2026-03-03",
      [{ item_code: "SN-001", qty: "1", serial_no: "SN-A" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, deliveryNoteDef, dn.id));
    serials = await withTenant(db.pool, tenantId, (c) =>
      listSerials(c, tenantId, items["SN-001"] ?? ""));
    expect(serials.find((s) => s.serialNo === "SN-A")?.status).toBe("Active");
    await doc("Delivery Note", "2026-03-04",
      [{ item_code: "SN-001", qty: "1", serial_no: "SN-A" }]);
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, items["SN-001"] ?? "", warehouseId));
    expect(bin).toMatchObject({ actualQty: "2", stockValue: "2000" });
    // Số serial không khớp số lượng bị chặn
    await expect(doc("Purchase Receipt", "2026-03-05",
      [{ item_code: "SN-001", qty: "2", basic_rate: "1000", serial_no: "SN-X" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
  });
});
