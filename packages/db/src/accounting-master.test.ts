import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createCurrency, createExchangeRate, createFiscalYear, getExchangeRate,
  listCurrencies, updateCompanyDefaults,
} from "./accounting-master.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M3-T01 Company/Fiscal Year/Currency/Exchange Rate", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = ""; let otherTenant = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T1') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    const o = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T2') RETURNING id");
    otherTenant = o.rows[0]?.id ?? "";
    companyId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      return r.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("CRUD currency + company default_currency", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await createCurrency(c, tenantId, { code: "VND", name: "Đồng Việt Nam", symbol: "₫", precision: 0 });
      await createCurrency(c, tenantId, { code: "USD", name: "Đô la Mỹ", symbol: "$", precision: 2 });
      await updateCompanyDefaults(c, tenantId, companyId, { defaultCurrency: "VND" });
      const list = await listCurrencies(c, tenantId);
      expect(list.map((x) => x.code)).toEqual(["USD", "VND"]);
      const comp = await c.query<{ default_currency: string }>("SELECT default_currency FROM company WHERE id=$1", [companyId]);
      expect(comp.rows[0]?.default_currency).toBe("VND");
    });
  });

  it("fiscal year chồng lấp bị exclusion constraint chặn", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await createFiscalYear(c, tenantId, { companyId, name: "2026", startDate: "2026-01-01", endDate: "2026-12-31" });
    });
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await createFiscalYear(c, tenantId, { companyId, name: "2026B", startDate: "2026-06-01", endDate: "2027-05-31" });
    })).rejects.toThrow();
    // Kỳ năm sau không chồng lấp thì được.
    await withTenant(db.pool, tenantId, async (c) => {
      await createFiscalYear(c, tenantId, { companyId, name: "2027", startDate: "2027-01-01", endDate: "2027-12-31" });
    });
  });

  it("exchange rate: gần nhất ≤ ngày và nghịch đảo", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await createExchangeRate(c, tenantId, { fromCurrency: "USD", toCurrency: "VND", date: "2026-01-01", rate: "25000" });
      await createExchangeRate(c, tenantId, { fromCurrency: "USD", toCurrency: "VND", date: "2026-06-01", rate: "26000" });
      expect(await getExchangeRate(c, tenantId, "USD", "VND", "2026-03-15")).toBe("25000");
      expect(await getExchangeRate(c, tenantId, "USD", "VND", "2026-06-01")).toBe("26000");
      expect(await getExchangeRate(c, tenantId, "VND", "VND", "2026-06-01")).toBe("1");
      const inv = await getExchangeRate(c, tenantId, "VND", "USD", "2026-06-01");
      expect(Number(inv)).toBeCloseTo(1 / 26000, 10);
    });
  });

  it("RLS: tenant khác không thấy currency", async () => {
    const list = await withTenant(db.pool, otherTenant, (c) => listCurrencies(c, otherTenant));
    expect(list).toEqual([]);
  });
});
