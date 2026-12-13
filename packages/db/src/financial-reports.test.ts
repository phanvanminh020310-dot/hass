import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { balanceSheet, cashFlow, profitLoss } from "./financial-reports.js";
import { postGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { trialBalance } from "./reports.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M9-T01 P&L / Balance Sheet / Cash Flow", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  const ids = new Map<string, string>();
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T9') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty 9','C9') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) ids.set(a.accountNumber, a.id);
      const v = (id: string, date: string) => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: id });
      const id = (n: string) => ids.get(n) as string;
      // Vốn góp tiền mặt 10tr (tài trợ), mua TSCĐ 4tr tiền mặt (đầu tư),
      // bán hàng thu tiền 3.3tr, chi bán hàng 0.5tr (kinh doanh).
      await postGL(c, tenantId, v("JE-CAP", "2026-03-01"), [
        { accountId: id("1110"), debit: "10000000" }, { accountId: id("4110"), credit: "10000000" }]);
      await postGL(c, tenantId, v("JE-FA", "2026-03-05"), [
        { accountId: id("2110"), debit: "4000000" }, { accountId: id("1110"), credit: "4000000" }]);
      await postGL(c, tenantId, v("JE-SALE", "2026-03-10"), [
        { accountId: id("1110"), debit: "3300000" }, { accountId: id("5110"), credit: "3300000" }]);
      await postGL(c, tenantId, v("JE-EXP", "2026-03-12"), [
        { accountId: id("6410"), debit: "500000" }, { accountId: id("1110"), credit: "500000" }]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("P&L khớp GL: doanh thu 3.3tr, chi phí 0.5tr, lãi 2.8tr", async () => {
    const pl = await withTenant(db.pool, tenantId, (c) =>
      profitLoss(c, tenantId, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(pl.totalIncome).toBe("3300000.0000");
    expect(pl.totalExpense).toBe("500000.0000");
    expect(pl.netProfit).toBe("2800000.0000");
    expect(pl.glCheck.balanced).toBe(true);
    expect(pl.incomeRows.find((r) => r.accountNumber === "5110")?.amount).toBe("3300000.0000");
  });

  it("BS cân: tài sản = nợ + vốn + lãi kỳ chưa kết chuyển, khớp TB", async () => {
    const bs = await withTenant(db.pool, tenantId, (c) =>
      balanceSheet(c, tenantId, { companyId, asOfDate: "2026-03-31" }));
    // Tài sản: tiền 8.8tr + TSCĐ 4tr = 12.8tr; vốn 10tr + lãi 2.8tr.
    expect(bs.totalAssets).toBe("12800000.0000");
    expect(bs.totalLiabilities).toBe("0.0000");
    expect(bs.totalEquity).toBe("10000000.0000");
    expect(bs.currentEarnings).toBe("2800000.0000");
    expect(bs.balanced).toBe(true);
    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(tb.glCheck.balanced).toBe(true);
    expect(bs.glCheck.balanced).toBe(true);
  });

  it("Cash Flow 3 hoạt động, đối soát biến động tiền projection", async () => {
    const cf = await withTenant(db.pool, tenantId, (c) =>
      cashFlow(c, tenantId, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(cf.operating).toBe("2800000.0000");
    expect(cf.investing).toBe("-4000000.0000");
    expect(cf.financing).toBe("10000000.0000");
    expect(cf.netChange).toBe("8800000.0000");
    expect(cf.openingCash).toBe("0.0000");
    expect(cf.closingCash).toBe("8800000.0000");
    expect(cf.reconciled).toBe(true);
  });

  it("RLS: tenant khác không thấy số liệu", async () => {
    const t2 = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T9B') RETURNING id");
    const other = t2.rows[0]?.id ?? "";
    const pl = await withTenant(db.pool, other, (c) =>
      profitLoss(c, other, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(pl.totalIncome).toBe("0.0000");
    expect(pl.netProfit).toBe("0.0000");
  });
});
