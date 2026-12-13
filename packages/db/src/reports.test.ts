import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { createAccountingDimension, createCostCenter } from "./dimensions.js";
import { postGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { generalLedger, trialBalance } from "./reports.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M3-T08 General Ledger + Trial Balance", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  const ids = new Map<string, string>(); let ccId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty','CT') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) ids.set(a.accountNumber, a.id);
      await createAccountingDimension(c, tenantId, { name: "project", label: "Dự án" });
      ccId = (await createCostCenter(c, tenantId, { companyId, code: "CC-SALES", name: "Kinh doanh" })).id;
      const v = (id: string, date: string) => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: id });
      await postGL(c, tenantId, v("JE-OPEN", "2026-01-01"), [
        { accountId: ids.get("1110") as string, debit: "10000000" },
        { accountId: ids.get("4110") as string, credit: "10000000" }]);
      await postGL(c, tenantId, v("JE-SALE", "2026-03-10"), [
        { accountId: ids.get("1310") as string, debit: "3300000", partyType: "Customer", partyId: "KH01" },
        { accountId: ids.get("5110") as string, credit: "3300000", dimensions: { project: "PRJ-01" } }]);
      await postGL(c, tenantId, v("JE-EXP", "2026-03-12"), [
        { accountId: ids.get("6410") as string, debit: "500000", costCenterId: ccId, dimensions: { project: "PRJ-01" } },
        { accountId: ids.get("1110") as string, credit: "500000" }]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("Trial Balance: đầu kỳ/phát sinh/cuối kỳ, tổng Nợ = tổng Có, khớp GL", async () => {
    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, { companyId, fromDate: "2026-03-01", toDate: "2026-03-31" }));
    expect(tb.totals.openingDebit).toBe("10000000.0000");
    expect(tb.totals.openingCredit).toBe("10000000.0000");
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.totals.closingDebit).toBe(tb.totals.closingCredit);
    const cash = tb.rows.find((r) => r.accountNumber === "1110");
    expect(cash?.openingDebit).toBe("10000000.0000");
    expect(cash?.credit).toBe("500000.0000");
    expect(cash?.closingDebit).toBe("9500000.0000");
    expect(tb.glCheck.balanced).toBe(true);
  });

  it("General Ledger: số dư lũy kế + lọc dimension/cost center/party", async () => {
    const gl = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, fromDate: "2026-01-01", toDate: "2026-12-31",
        accountId: ids.get("1110") as string }));
    expect(gl.rows).toHaveLength(2);
    expect(gl.rows[0]?.balance).toBe("10000000.0000");
    expect(gl.rows[1]?.balance).toBe("9500000.0000");
    const byDim = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, dimension: { name: "project", value: "PRJ-01" } }));
    expect(byDim.rows).toHaveLength(2);
    const byCc = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, costCenterId: ccId }));
    expect(byCc.rows).toHaveLength(1);
    expect(byCc.rows[0]?.accountNumber).toBe("6410");
    const byParty = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, partyId: "KH01" }));
    expect(byParty.rows).toHaveLength(1);
  });
});
