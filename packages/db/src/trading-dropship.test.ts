import {
  deliveryNoteDef, purchaseInvoiceDef, purchaseOrderDef,
  salesInvoiceDef, salesOrderDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { listChildren, syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { trialBalance } from "./reports.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-X3 dropship SO → PO → PI + DN/SI không qua kho", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let companyId = "";
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    registerTradingHooks(); registerStockReceiptDeliveryHooks();
    registerInvoiceHooks();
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
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
      await createSupplier(c, tenantId, { name: "NCC Giao Thẳng" });
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("bán 10@10000 giao thẳng, mua 10@7000: lãi gộp 30000, tồn kho 0", async () => {
    const so = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, salesOrderDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [{ data: {
        item_code: "SP-001", qty: "10", rate: "10000",
        delivered_by_supplier: true, supplier: "NCC Giao Thẳng",
      } }]);
      return submitDocument(c, tenantId, salesOrderDef, doc.id);
    });
    const po = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: so.id, targetDoctype: "Purchase Order", ownerId: userId,
        extraData: { posting_date: "2026-03-02", supplier: "NCC Giao Thẳng" },
      });
      const lines = await listChildren(c, tenantId, mapped.id, "items");
      expect(lines).toHaveLength(1);
      await syncChildren(c, tenantId, mapped.id, "items",
        lines.map((row) => ({ id: row.id, data: { ...row.data, rate: "7000" } })));
      return submitDocument(c, tenantId, purchaseOrderDef, mapped.id);
    });
    expect(po.data["grand_total"]).toBe("70000");
    const pi = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: po.id, targetDoctype: "Purchase Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-03", due_date: "2026-04-02" },
      });
      const lines = await listChildren(c, tenantId, mapped.id, "items");
      // Dropship: giá mua ghi thẳng COGS 6320, không qua SRBNB/kho.
      await syncChildren(c, tenantId, mapped.id, "items",
        lines.map((row) => ({ id: row.id,
          data: { ...row.data, expense_account: "6320" } })));
      return submitDocument(c, tenantId, purchaseInvoiceDef, mapped.id);
    });
    expect(pi.data["grand_total"]).toBe("70000");
    const dn = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: so.id, targetDoctype: "Delivery Note", ownerId: userId,
        extraData: { posting_date: "2026-03-04" },
      });
      return submitDocument(c, tenantId, deliveryNoteDef, mapped.id);
    });
    // DN giao thẳng: không SLE, không GL kho.
    const sle = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query(
        `SELECT 1 FROM stock_ledger_entry WHERE tenant_id=$1
         AND voucher_type='Delivery Note' AND voucher_id=$2`,
        [tenantId, dn.name]);
      return r.rows.length;
    });
    expect(sle).toBe(0);
    const si = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: dn.id, targetDoctype: "Sales Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-05", due_date: "2026-04-04" },
      });
      return submitDocument(c, tenantId, salesInvoiceDef, mapped.id);
    });
    expect(si.data["grand_total"]).toBe("100000");
    const soAfter = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, so.id));
    expect(soAfter.data).toMatchObject({
      per_delivered: "100", per_billed: "100", status: "Hoàn thành" });
    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, {
        companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(tb.glCheck.balanced).toBe(true);
    const closing = (number: string) => {
      const row = tb.rows.find((r) => r.accountNumber === number);
      return row ? Number(row.closingDebit) - Number(row.closingCredit) : 0;
    };
    expect(closing("1560")).toBe(0);
    expect(-closing("5110")).toBe(100000);
    expect(closing("6320")).toBe(70000);
    expect(-closing("5110") - closing("6320")).toBe(30000);
    const piGl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId,
        { voucherType: "Purchase Invoice", voucherId: pi.name }));
    expect(piGl.find((e) => e.accountId === accounts["6320"])?.debit)
      .toBe("70000.0000");
  });
});
