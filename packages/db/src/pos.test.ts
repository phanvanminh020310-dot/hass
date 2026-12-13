import {
  posClosingEntryDef, posInvoiceDef, purchaseReceiptDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { outstandingFor } from "./payment-ledger.js";
import { registerPosHooks } from "./pos.js";
import { getBin } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-X1 POS bán tại quầy + đóng ca", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    registerPosHooks(); registerStockReceiptDeliveryHooks();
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
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accounts[a.accountNumber] = a.id;
      }
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'quay@x.local','Thu ngân','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, { name: "Khách lẻ" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "20", basic_rate: "3000" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("bán 10@5000 VAT10 thu tiền mặt 55000; đóng ca thiếu 1000", async () => {
    const pos = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, posInvoiceDef, {
        company: "Công ty A", customer: "Khách lẻ", pos_profile: "Quầy 1",
        posting_date: "2026-03-02", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [{ data: {
        item_code: "SP-001", qty: "10", rate: "5000", warehouse: "KHO-CHINH",
      } }]);
      await syncChildren(c, tenantId, doc.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      await syncChildren(c, tenantId, doc.id, "payments", [{ data: {
        mode_of_payment: "Tiền mặt", account: "1110", amount: "55000",
      } }]);
      return submitDocument(c, tenantId, posInvoiceDef, doc.id);
    });
    expect(pos.data).toMatchObject({
      grand_total: "55000", paid_amount: "55000",
      outstanding_amount: "0", status: "Đã thanh toán",
    });
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "POS Invoice", pos.name))).toBe("0");
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toMatchObject({ actualQty: "10", stockValue: "30000" });
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "POS Invoice", voucherId: pos.name }));
    const debit = gl.reduce((s, e) => s + Number(e.debit), 0);
    const credit = gl.reduce((s, e) => s + Number(e.credit), 0);
    expect(debit).toBe(credit);
    // Tiền mặt Nợ 55000, COGS Nợ 30000.
    expect(gl.filter((e) => e.accountId === accounts["1110"])
      .reduce((s, e) => s + Number(e.debit), 0)).toBe(55000);

    const closing = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, posClosingEntryDef, {
        company: "Công ty A", pos_profile: "Quầy 1",
        posting_date: "2026-03-02", period_start: "2026-03-02",
        period_end: "2026-03-02", counted_cash: "54000",
      }, userId);
      return submitDocument(c, tenantId, posClosingEntryDef, doc.id);
    });
    expect(closing.data).toMatchObject({
      expected_cash: "55000", cash_difference: "-1000",
      total_sales: "55000", invoice_count: 1, status: "Đã đóng ca",
    });
    const closingGl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId,
        { voucherType: "POS Closing Entry", voucherId: closing.name }));
    expect(closingGl.reduce((s, e) => s + Number(e.debit), 0)).toBe(1000);
    expect(closingGl.reduce((s, e) => s + Number(e.credit), 0)).toBe(1000);
  });
});
