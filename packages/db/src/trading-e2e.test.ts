import {
  deliveryNoteDef, materialRequestDef, paymentEntryDef, purchaseInvoiceDef,
  purchaseOrderDef, purchaseReceiptDef, salesInvoiceDef, salesOrderDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { registerPaymentHooks } from "./payment.js";
import { outstandingFor } from "./payment-ledger.js";
import { trialBalance } from "./reports.js";
import { getBin } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

/**
 * M7-T08 kịch bản đầu-cuối (§10): mua 100@600 VAT10% → nhập kho → hóa đơn
 * mua 66.000 → trả NCC; bán 60@1.000 VAT10% → giao → hóa đơn 66.000 → thu.
 * Tính tay: tồn 40/24.000, COGS 36.000, doanh thu 60.000, lãi gộp 24.000,
 * công nợ hai phía 0, TB cân, SRBNB về 0.
 */
describe("M7-T08 E2E đầu-cuối mua → kho → bán → thu tiền", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let companyId = ""; let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};
  const get = (id: string) => withTenant(db.pool, tenantId, (c) =>
    getDocument(c, tenantId, id));

  beforeAll(async () => {
    registerTradingHooks(); registerStockReceiptDeliveryHooks();
    registerInvoiceHooks(); registerPaymentHooks();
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
         VALUES ($1,'admin@x.local','Quản trị','System Manager') RETURNING id`,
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

  async function payment(data: Record<string, unknown>,
    references: Record<string, unknown>[]) {
    return withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-20", ...data,
      }, userId);
      await syncChildren(c, tenantId, created.id, "references",
        references.map((r) => ({ data: r })));
      return submitDocument(c, tenantId, paymentEntryDef, created.id);
    });
  }

  it("toàn chuỗi khớp tính tay: tồn/lãi gộp/công nợ/TB", async () => {
    // --- Mua: MR → PO → PR → PI → trả NCC ---
    const mr = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, materialRequestDef, {
        company: "Công ty A", material_request_type: "Purchase",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [{ data: {
        item_code: "SP-001", qty: "100", warehouse: "KHO-CHINH",
      } }]);
      return submitDocument(c, tenantId, materialRequestDef, doc.id);
    });
    const po = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: mr.id, targetDoctype: "Purchase Order", ownerId: userId,
        extraData: { posting_date: "2026-03-02", supplier: "Nhà cung cấp XYZ" },
      });
      const lines = await c.query<{ id: string; data: Record<string, unknown> }>(
        `SELECT id, data FROM document_child WHERE tenant_id=$1 AND parent_id=$2
         AND fieldname='items'`, [tenantId, mapped.id]);
      await syncChildren(c, tenantId, mapped.id, "items",
        lines.rows.map((row) => ({ id: row.id, data: { ...row.data, rate: "600" } })));
      await syncChildren(c, tenantId, mapped.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      return submitDocument(c, tenantId, purchaseOrderDef, mapped.id);
    });
    expect(po.data["grand_total"]).toBe("66000");
    const pr = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: po.id, targetDoctype: "Purchase Receipt", ownerId: userId,
        extraData: { posting_date: "2026-03-03" },
      });
      return submitDocument(c, tenantId, purchaseReceiptDef, mapped.id);
    });
    expect(pr.data["total_amount"]).toBe("60000");
    const pi = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: pr.id, targetDoctype: "Purchase Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-04", due_date: "2026-04-03" },
      });
      return submitDocument(c, tenantId, purchaseInvoiceDef, mapped.id);
    });
    expect(pi.data["grand_total"]).toBe("66000");
    await payment({
      payment_type: "Pay", party_type: "Supplier", party: "Nhà cung cấp XYZ",
      paid_from: "1120", paid_amount: "66000",
    }, [{ reference_doctype: "Purchase Invoice", reference_name: pi.name,
      allocated_amount: "66000" }]);
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Purchase Invoice", pi.name))).toBe("0");
    expect((await get(po.id)).data).toMatchObject({
      per_received: "100", per_billed: "100", status: "Hoàn thành" });

    // --- Bán: SO → DN → SI → thu khách ---
    const so = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, salesOrderDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-05", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [{ data: {
        item_code: "SP-001", qty: "60", rate: "1000", warehouse: "KHO-CHINH",
      } }]);
      await syncChildren(c, tenantId, doc.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      return submitDocument(c, tenantId, salesOrderDef, doc.id);
    });
    const dn = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: so.id, targetDoctype: "Delivery Note", ownerId: userId,
        extraData: { posting_date: "2026-03-06" },
      });
      return submitDocument(c, tenantId, deliveryNoteDef, mapped.id);
    });
    expect(dn.data["total_amount"]).toBe("36000"); // COGS 60×600
    const si = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: dn.id, targetDoctype: "Sales Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-07", due_date: "2026-04-06" },
      });
      return submitDocument(c, tenantId, salesInvoiceDef, mapped.id);
    });
    expect(si.data["grand_total"]).toBe("66000");
    await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1110", paid_amount: "66000",
    }, [{ reference_doctype: "Sales Invoice", reference_name: si.name,
      allocated_amount: "66000" }]);
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", si.name))).toBe("0");
    expect((await get(so.id)).data).toMatchObject({
      per_delivered: "100", per_billed: "100", status: "Hoàn thành" });

    // --- Đối soát cuối: tồn, TB, SRBNB, lãi gộp ---
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toMatchObject({
      actualQty: "40", stockValue: "24000", valuationRate: "600" });
    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, {
        companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(tb.glCheck.balanced).toBe(true);
    expect(tb.totals.closingDebit).toBe(tb.totals.closingCredit);
    const closing = (number: string) => {
      const row = tb.rows.find((r) => r.accountNumber === number);
      return row ? Number(row.closingDebit) - Number(row.closingCredit) : 0;
    };
    expect(closing("3311")).toBe(0); // SRBNB đối trừ hết
    expect(closing("1560")).toBe(24000); // tồn kho
    const revenue = -closing("5110");
    const cogs = closing("6320") || closing("6410");
    expect(revenue).toBe(60000);
    expect(cogs).toBe(36000);
    expect(revenue - cogs).toBe(24000); // lãi gộp
    expect(accounts["5110"]).toBeTruthy();
  });
});
