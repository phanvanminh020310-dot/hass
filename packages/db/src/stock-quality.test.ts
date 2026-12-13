import { purchaseReceiptDef, qualityInspectionDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { getBin } from "./stock.js";
import { registerQualityInspectionHooks } from "./stock-quality.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-X4 Quality Inspection chặn nhập kho", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let warehouseId = ""; let itemId = "";

  beforeAll(async () => {
    registerStockReceiptDeliveryHooks(); registerQualityInspectionHooks();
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
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'qc@x.local','QC','Stock User') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", name: "Tất cả kho", code: "ALL",
        isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", name: "Kho chính", code: "KHO-CHINH",
        parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-QC", name: "Hàng cần kiểm tra",
        inspectionRequiredBeforePurchase: true })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makePr(qiName?: string): Promise<string> {
    return withTenant(db.pool, tenantId, async (c) => {
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items", [{ data: {
        item_code: "SP-QC", qty: "10", basic_rate: "100",
        ...(qiName ? { quality_inspection: qiName } : {}),
      } }]);
      return pr.id;
    });
  }
  async function makeQi(status: string): Promise<string> {
    return withTenant(db.pool, tenantId, async (c) => {
      const qi = await createDocument(c, tenantId, qualityInspectionDef, {
        company: "Công ty A", item_code: "SP-QC",
        inspection_type: "Incoming", status, report_date: "2026-03-01",
        sample_size: 5,
      }, userId);
      await submitDocument(c, tenantId, qualityInspectionDef, qi.id);
      return qi.name;
    });
  }

  it("PR thiếu QI bị chặn, không ghi tồn", async () => {
    const prId = await makePr();
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseReceiptDef, prId)))
      .rejects.toMatchObject({ code: "VALIDATION" });
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toBeNull();
  });

  it("QI Rejected bị chặn; QI Accepted cho nhập", async () => {
    const rejected = await makeQi("Rejected");
    const prRejected = await makePr(rejected);
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseReceiptDef, prRejected)))
      .rejects.toMatchObject({ code: "VALIDATION" });
    const accepted = await makeQi("Accepted");
    const prOk = await makePr(accepted);
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseReceiptDef, prOk));
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toMatchObject({ actualQty: "10", stockValue: "1000" });
  });
});
