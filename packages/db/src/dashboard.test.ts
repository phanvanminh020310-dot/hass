import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { dashboard } from "./dashboard.js";
import { postGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M9-T05 dashboard KPI theo vai trò", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TD') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty D','CD') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const ids = new Map((await listAccounts(c, tenantId, companyId)).map((a) => [a.accountNumber, a.id]));
      const id = (n: string) => ids.get(n) as string;
      const v = (vid: string, date: string) => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: vid });
      await postGL(c, tenantId, v("JE-1", "2026-03-01"), [
        { accountId: id("1110"), debit: "10000000" }, { accountId: id("4110"), credit: "10000000" }]);
      await postGL(c, tenantId, v("JE-2", "2026-03-10"), [
        { accountId: id("1310"), debit: "3300000" }, { accountId: id("5110"), credit: "3300000" }]);
      await postGL(c, tenantId, v("JE-3", "2026-03-12"), [
        { accountId: id("6410"), debit: "500000" }, { accountId: id("1110"), credit: "500000" }]);
      // Phải thu còn 3.3tr quá hạn; phải trả 1.1tr.
      await c.query(
        `INSERT INTO payment_ledger_entry (tenant_id, company_id, party_type, party_id,
           voucher_type, voucher_id, against_voucher_type, against_voucher_id,
           amount, amount_in_company_currency, due_date, posting_date)
         VALUES ($1,$2,'Customer','KH01','Sales Invoice','SINV-1','Sales Invoice','SINV-1',
           3300000,3300000,'2026-03-20','2026-03-10'),
                ($1,$2,'Supplier','NCC01','Purchase Invoice','PINV-1','Purchase Invoice','PINV-1',
           1100000,1100000,'2026-04-10','2026-03-10')`,
        [tenantId, companyId]);
      await c.query(
        `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data) VALUES
         ($1,'Sales Order','SO-1',1,'u1','{"per_delivered":"50"}'::jsonb),
         ($1,'Sales Order','SO-2',1,'u1','{"per_delivered":"100"}'::jsonb),
         ($1,'Sales Invoice','SINV-1',1,'u1','{"due_date":"2026-03-20","outstanding_amount":"3300000"}'::jsonb)`,
        [tenantId]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("Accountant thấy đủ KPI tài chính khớp sổ", async () => {
    const data = await withTenant(db.pool, tenantId, (c) =>
      dashboard(c, tenantId, { companyId, roles: ["Accountant"], asOfDate: "2026-03-31" }));
    const card = (key: string) => data.cards.find((x) => x.key === key)?.value;
    expect(card("revenue")).toBe("3300000.0000");
    expect(card("profit")).toBe("2800000.0000");
    expect(card("cash")).toBe("9500000.0000");
    expect(card("receivable")).toBe("3300000.0000");
    expect(card("payable")).toBe("1100000.0000");
    expect(card("overdueInvoices")).toBe("1");
    expect(card("openSalesOrders")).toBe("1");
    const march = data.chart.find((p) => p.period === "2026-03");
    expect(march?.revenue).toBe("3300000.0000");
    expect(march?.expense).toBe("500000.0000");
    expect(Number(march?.revenuePercent)).toBeGreaterThan(0);
  });

  it("Stock User chỉ thấy thẻ kho, không thấy tài chính", async () => {
    const data = await withTenant(db.pool, tenantId, (c) =>
      dashboard(c, tenantId, { companyId, roles: ["Stock User"], asOfDate: "2026-03-31" }));
    const keys = data.cards.map((x) => x.key);
    expect(keys).toContain("stockValue");
    expect(keys).not.toContain("revenue");
    expect(keys).not.toContain("cash");
    expect(data.chart).toHaveLength(0);
  });
});
