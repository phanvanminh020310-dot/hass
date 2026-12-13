import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import {
  createDeferredRevenue, listDeferredRevenue, recognizeDeferredRevenue,
} from "./deferred-revenue.js";
import { migrate } from "./migrate.js";
import { trialBalance } from "./reports.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M9-X1 deferred revenue", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TDEF') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty DEF','DEF') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("phân bổ 12tr/12 tháng: setup Cr3380, ghi nhận 3 tháng 3tr, idempotent, hết kỳ completed", async () => {
    const created = await withTenant(db.pool, tenantId, (c) => createDeferredRevenue(c, tenantId, {
      companyId, invoiceName: "SINV-DEF-1", amount: "12000000",
      startDate: "2026-01-01", months: 12,
    }));
    expect(created.status).toBe("active");
    expect(created.recognizedAmount).toBe("0.0000");

    const march = await withTenant(db.pool, tenantId, (c) =>
      recognizeDeferredRevenue(c, tenantId, { companyId, upToDate: "2026-03-31" }));
    expect(march).toEqual({ recognized: "3000000.0000", entries: 3 });
    const again = await withTenant(db.pool, tenantId, (c) =>
      recognizeDeferredRevenue(c, tenantId, { companyId, upToDate: "2026-03-31" }));
    expect(again).toEqual({ recognized: "0.0000", entries: 0 });

    const tb = await withTenant(db.pool, tenantId, (c) =>
      trialBalance(c, tenantId, { companyId, fromDate: "2026-01-01", toDate: "2026-03-31" }));
    const deferred = tb.rows.find((r) => r.accountNumber === "3380");
    expect(deferred?.closingCredit).toBe("9000000.0000");
    expect(tb.glCheck.balanced).toBe(true);

    const rest = await withTenant(db.pool, tenantId, (c) =>
      recognizeDeferredRevenue(c, tenantId, { companyId, upToDate: "2026-12-31" }));
    expect(rest).toEqual({ recognized: "9000000.0000", entries: 9 });
    const list = await withTenant(db.pool, tenantId, (c) =>
      listDeferredRevenue(c, tenantId, companyId));
    expect(list[0]?.status).toBe("completed");
    expect(list[0]?.recognizedAmount).toBe("12000000.0000");
  });

  it("trùng hóa đơn bị chặn", async () => {
    await expect(withTenant(db.pool, tenantId, (c) => createDeferredRevenue(c, tenantId, {
      companyId, invoiceName: "SINV-DEF-1", amount: "1000000",
      startDate: "2026-01-01", months: 1,
    }))).rejects.toThrow(/đã có lịch/);
  });
});
