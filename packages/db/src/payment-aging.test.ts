import { paymentEntryDef, purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { arApAging } from "./payment-aging.js";
import { registerPaymentHooks } from "./payment.js";
import { createCustomer, createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T06 AR/AP aging", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  beforeAll(async () => {
    registerInvoiceHooks(); registerPaymentHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function invoice(kind: "Sales Invoice" | "Purchase Invoice",
    amount: string, posting: string, due: string) {
    const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, def, {
        company: "Công ty A",
        ...(kind === "Sales Invoice" ? { customer: "Công ty ABC" } : { supplier: "Nhà cung cấp XYZ" }),
        posting_date: posting, due_date: due,
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: amount } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    return doc;
  }

  it("bucket 0-30/31-60/61-90/90+ khớp outstanding, gồm AP và trả một phần", async () => {
    const a = await invoice("Sales Invoice", "100", "2026-04-01", "2026-04-10"); // 5 ngày
    await invoice("Sales Invoice", "200", "2026-02-15", "2026-03-01"); // 45 ngày
    await invoice("Sales Invoice", "300", "2026-01-05", "2026-01-20"); // 85 ngày
    await invoice("Sales Invoice", "400", "2025-11-15", "2025-12-01"); // 135 ngày
    await invoice("Purchase Invoice", "500", "2026-03-05", "2026-03-20"); // 26 ngày AP
    // Trả một phần 40 cho hóa đơn A trước ngày báo cáo
    const pe = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-04-12", payment_type: "Receive",
        party_type: "Customer", party: "Công ty ABC", paid_to: "1110", paid_amount: "40",
      }, userId);
      await syncChildren(c, tenantId, created.id, "references",
        [{ data: { reference_doctype: "Sales Invoice", reference_name: a.name, allocated_amount: "40" } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, paymentEntryDef, pe.id));

    const report = await withTenant(db.pool, tenantId, (c) =>
      arApAging(c, tenantId, { companyId, asOfDate: "2026-04-15" }));
    const customer = report.summary.find((s) => s.partyType === "Customer");
    expect(customer?.buckets).toEqual({
      "0-30": "60", "31-60": "200", "61-90": "300", "90+": "400",
    });
    expect(customer?.total).toBe("960");
    const supplier = report.summary.find((s) => s.partyType === "Supplier");
    expect(supplier?.buckets["0-30"]).toBe("500");
    expect(supplier?.total).toBe("500");
    expect(report.totals.total).toBe("1460");
    // Tổng bucket = Σ outstanding từng dòng
    const rowSum = report.rows.reduce((s, r) => s + Number(r.outstanding), 0);
    expect(rowSum).toBe(1460);
    expect(report.rows.find((r) => r.voucherId === a.name)?.ageDays).toBe(5);

    // As-of trước khi trả 40: bucket 0-30 của khách là 100
    const earlier = await withTenant(db.pool, tenantId, (c) =>
      arApAging(c, tenantId, { companyId, asOfDate: "2026-04-11", partyType: "Customer" }));
    expect(earlier.summary[0]?.buckets["0-30"]).toBe("100");
    expect(earlier.summary).toHaveLength(1);
  });
});
