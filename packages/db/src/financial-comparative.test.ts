import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { balanceSheetComparative, profitLossComparative } from "./financial-reports.js";
import { postGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M9-X3 báo cáo so sánh kỳ trước", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TCMP') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty CMP','CMP') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const ids = new Map((await listAccounts(c, tenantId, companyId)).map((a) => [a.accountNumber, a.id]));
      const id = (n: string) => ids.get(n) as string;
      const v = (vid: string, date: string) => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: vid });
      await postGL(c, tenantId, v("JE-CAP", "2026-02-01"), [
        { accountId: id("1110"), debit: "10000000" }, { accountId: id("4110"), credit: "10000000" }]);
      // Tháng 2: doanh thu 2tr. Tháng 3: doanh thu 3tr, chi 0.5tr.
      await postGL(c, tenantId, v("JE-FEB", "2026-02-10"), [
        { accountId: id("1110"), debit: "2000000" }, { accountId: id("5110"), credit: "2000000" }]);
      await postGL(c, tenantId, v("JE-MAR", "2026-03-10"), [
        { accountId: id("1110"), debit: "3000000" }, { accountId: id("5110"), credit: "3000000" }]);
      await postGL(c, tenantId, v("JE-EXP", "2026-03-12"), [
        { accountId: id("6410"), debit: "500000" }, { accountId: id("1110"), credit: "500000" }]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("P&L tháng 3 so tháng 2: doanh thu +1tr (+50%), lãi 2.5tr so 2tr", async () => {
    const cmp = await withTenant(db.pool, tenantId, (c) =>
      profitLossComparative(c, tenantId, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(cmp.current.totalIncome).toBe("3000000.0000");
    expect(cmp.previous.totalIncome).toBe("2000000.0000");
    expect(cmp.previousFromDate).toBe("2026-02-01");
    expect(cmp.previousToDate).toBe("2026-02-28");
    expect(cmp.variance.income).toBe("1000000.0000");
    expect(cmp.variance.incomePercent).toBe("50.0");
    expect(cmp.variance.netProfit).toBe("500000.0000");
  });

  it("BS 31/3 so 28/2: tài sản tăng 2.5tr, cả hai cân", async () => {
    const cmp = await withTenant(db.pool, tenantId, (c) =>
      balanceSheetComparative(c, tenantId, { companyId, asOfDate: "2026-03-31" }));
    expect(cmp.current.totalAssets).toBe("14500000.0000");
    expect(cmp.previous.totalAssets).toBe("12000000.0000");
    expect(cmp.previousAsOfDate).toBe("2026-02-28");
    expect(cmp.variance.assets).toBe("2500000.0000");
    expect(cmp.current.balanced).toBe(true);
    expect(cmp.previous.balanced).toBe(true);
  });
});
