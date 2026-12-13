import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { budgetVariance, createBudget } from "./budget.js";
import { closePeriod } from "./closing.js";
import { postGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { trialBalance } from "./reports.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M3-X3/X4 Budget + Period Closing", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  const ids = new Map<string, string>();
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty','CT') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) ids.set(a.accountNumber, a.id);
      const v = (id: string, date: string) => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: id });
      await postGL(c, tenantId, v("JE-1", "2026-06-01"), [
        { accountId: ids.get("1310") as string, debit: "10000000" },
        { accountId: ids.get("5110") as string, credit: "10000000" }]);
      await postGL(c, tenantId, v("JE-2", "2026-06-02"), [
        { accountId: ids.get("6410") as string, debit: "3000000" },
        { accountId: ids.get("1110") as string, credit: "3000000" }]);
      await createBudget(c, tenantId, {
        companyId, accountId: ids.get("6410") as string, fiscalYear: 2026, amount: "4000000",
      });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("Budget variance: thực chi 3tr / ngân sách 4tr = 75%, còn 1tr", async () => {
    const rows = await withTenant(db.pool, tenantId, (c) =>
      budgetVariance(c, tenantId, { companyId, fiscalYear: 2026 }));
    const row = rows.find((r) => r.accountNumber === "6410");
    expect(row?.budget).toBe("4000000.0000");
    expect(row?.actual).toBe("3000000.0000");
    expect(row?.remaining).toBe("1000000.0000");
    expect(row?.usedPercent).toBe("75.00");
  });

  it("Period Closing: kết chuyển lãi 7tr về 4210, khóa kỳ, idempotent", async () => {
    const result = await withTenant(db.pool, tenantId, (c) =>
      closePeriod(c, tenantId, { companyId, periodEndDate: "2026-12-31" }));
    expect(result.voucherId).toBe("PCV-CT-2026-12-31");
    expect(result.netProfit).toBe("7000000.0000");
    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, { companyId, fromDate: "2026-01-01", toDate: "2026-12-31" }));
    const income = tb.rows.find((r) => r.accountNumber === "5110");
    const expense = tb.rows.find((r) => r.accountNumber === "6410");
    const retained = tb.rows.find((r) => r.accountNumber === "4210");
    expect(income?.closingDebit).toBe("0.0000"); expect(income?.closingCredit).toBe("0.0000");
    expect(expense?.closingDebit).toBe("0.0000"); expect(expense?.closingCredit).toBe("0.0000");
    expect(retained?.closingCredit).toBe("7000000.0000");
    expect(tb.totals.closingDebit).toBe(tb.totals.closingCredit);
    // Idempotent: chạy lại không ghi thêm
    const again = await withTenant(db.pool, tenantId, (c) =>
      closePeriod(c, tenantId, { companyId, periodEndDate: "2026-12-31" }));
    expect(again.alreadyClosed).toBe(true);
    // Kỳ đã khóa: ghi sổ vào 2026 bị chặn
    await expect(withTenant(db.pool, tenantId, (c) =>
      postGL(c, tenantId,
        { companyId, postingDate: "2026-12-15", voucherType: "Journal Entry", voucherId: "JE-LATE" },
        [{ accountId: ids.get("1110") as string, debit: "1" },
         { accountId: ids.get("5110") as string, credit: "1" }])))
      .rejects.toThrow(/PERIOD_CLOSED|đã khóa/);
  });
});
