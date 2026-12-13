import { salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer } from "./parties.js";
import { createTaxTemplate } from "./tax-templates.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M4-T05 Sales Invoice controller", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  beforeAll(async () => {
    registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      await applyChartTemplate(c, tenantId, r.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'bh@x.local','Bán hàng','Sales User') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
      await createItem(c, tenantId, { itemCode: "SP-002", name: "Sản phẩm 2" });
      await createTaxTemplate(c, tenantId, {
        name: "Thuế T-TAX-1", kind: "SELLING",
        rows: [
          { chargeType: "ON_NET_TOTAL", rate: "10", accountHead: "3330" },
          { chargeType: "ON_PREVIOUS_ROW_TOTAL", rate: "5", rowId: 1, accountHead: "3330" },
          { chargeType: "ON_PREVIOUS_ROW_AMOUNT", rate: "2", rowId: 1, accountHead: "3330" },
        ],
      });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("submit sinh GL Dr Receivable/Cr Revenue/Cr Tax = 289.83 theo T-TAX-1, cancel đảo", async () => {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC", posting_date: "2026-03-10",
        tax_template: "Thuế T-TAX-1",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "2", rate: "100.00" } },
        { data: { item_code: "SP-002", qty: "1", rate: "50.50" } },
      ]);
      return created;
    });
    expect(doc.name).toMatch(/^SINV-\d{4}-\d{5}$/);
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesInvoiceDef, doc.id));
    expect(submitted.data["net_total"]).toBe("250.5");
    expect(submitted.data["grand_total"]).toBe("289.83");
    expect(submitted.data["outstanding_amount"]).toBe("289.83");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Sales Invoice", voucherId: doc.name }));
    const debit = gl.reduce((s, e) => s + Number(e.debit), 0);
    const credit = gl.reduce((s, e) => s + Number(e.credit), 0);
    expect(debit).toBeCloseTo(289.83, 2);
    expect(credit).toBeCloseTo(289.83, 2);
    expect(gl.some((e) => e.partyType === "Customer" && e.partyId === "Công ty ABC")).toBe(true);
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, salesInvoiceDef, doc.id));
    const after = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Sales Invoice", voucherId: doc.name }));
    expect(after.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBeCloseTo(0, 2);
  });

  it("khách hàng không tồn tại bị chặn khi submit", async () => {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Không Có", posting_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "1", rate: "100" } },
      ]);
      return created;
    });
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesInvoiceDef, doc.id))).rejects.toThrow(/Khách hàng không tồn tại/);
  });
});
