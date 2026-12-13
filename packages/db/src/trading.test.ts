import {
  purchaseReceiptDef, quotationDef, salesOrderDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { reservedQty } from "./stock-reservation.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-T02 Quotation → Sales Order + reservation", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let companyId = ""; let warehouseId = ""; let itemId = "";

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
      companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      // Nhập kho 50@100 để SO giữ chỗ.
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "50", basic_rate: "100" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("Quotation 100@1000 + VAT 10% = 110000; SO map 60 → per_ordered 60, reserve 50", async () => {
    const quotation = await withTenant(db.pool, tenantId, async (c) => {
      const q = await createDocument(c, tenantId, quotationDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-02", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, q.id, "items", [{ data: {
        item_code: "SP-001", qty: "100", rate: "1000", warehouse: "KHO-CHINH",
      } }]);
      await syncChildren(c, tenantId, q.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      return submitDocument(c, tenantId, quotationDef, q.id);
    });
    expect(quotation.data).toMatchObject({
      total_amount: "100000", grand_total: "110000", status: "Đã gửi",
      per_ordered: "0",
    });

    const so = await withTenant(db.pool, tenantId, async (c) => {
      const lines = await c.query<{ id: string }>(
        `SELECT id FROM document_child WHERE tenant_id=$1 AND parent_id=$2
         AND fieldname='items'`, [tenantId, quotation.id]);
      const mapped = await mapDocument(c, tenantId, {
        sourceId: quotation.id, targetDoctype: "Sales Order", ownerId: userId,
        qtyByLine: { [lines.rows[0]?.id ?? ""]: "60" },
        extraData: { posting_date: "2026-03-03" },
      });
      return submitDocument(c, tenantId, salesOrderDef, mapped.id);
    });
    expect(so.data).toMatchObject({
      total_amount: "60000", grand_total: "66000",
      status: "Chờ giao và xuất hóa đơn", per_delivered: "0", per_billed: "0",
    });
    const qAfter = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, quotation.id));
    expect(qAfter.data).toMatchObject({ per_ordered: "60", status: "Đặt hàng một phần" });
    // Tồn 50, SO 60 → giữ chỗ 50 (không chặn đơn).
    expect(await withTenant(db.pool, tenantId, (c) =>
      reservedQty(c, tenantId, itemId, warehouseId))).toBe("50");

    // Map tiếp: còn lại đúng 40.
    const so2 = await withTenant(db.pool, tenantId, (c) =>
      mapDocument(c, tenantId, {
        sourceId: quotation.id, targetDoctype: "Sales Order", ownerId: userId,
        extraData: { posting_date: "2026-03-04" },
      }));
    const so2Lines = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ data: Record<string, unknown> }>(
        `SELECT data FROM document_child WHERE tenant_id=$1 AND parent_id=$2
         AND fieldname='items'`, [tenantId, so2.id]);
      return r.rows;
    });
    expect(so2Lines[0]?.data).toMatchObject({
      qty: "40", rate: "1000", source_doctype: "Quotation",
      source_name: quotation.name,
    });

    // Hủy SO1: reservation giải phóng, per_ordered về 0 (SO2 còn nháp).
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, salesOrderDef, so.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      reservedQty(c, tenantId, itemId, warehouseId))).toBe("0");
    const qFinal = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, quotation.id));
    expect(qFinal.data).toMatchObject({ per_ordered: "0" });
  });
});
