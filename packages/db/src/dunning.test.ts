import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateDunning, listDunning } from "./dunning.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M9-X2 dunning nhắc nợ quá hạn", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TDUN') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty DUN','DUN') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      // SINV-A quá hạn 75 ngày còn 1tr; SINV-B quá hạn 10 ngày còn 500k;
      // SINV-C chưa đến hạn; SINV-D đã trả hết.
      await c.query(
        `INSERT INTO payment_ledger_entry (tenant_id, company_id, party_type, party_id,
           voucher_type, voucher_id, against_voucher_type, against_voucher_id,
           amount, amount_in_company_currency, due_date, posting_date) VALUES
         ($1,$2,'Customer','KH01','Sales Invoice','SINV-A','Sales Invoice','SINV-A',1000000,1000000,'2026-01-15','2026-01-01'),
         ($1,$2,'Customer','KH02','Sales Invoice','SINV-B','Sales Invoice','SINV-B',500000,500000,'2026-03-21','2026-03-01'),
         ($1,$2,'Customer','KH03','Sales Invoice','SINV-C','Sales Invoice','SINV-C',700000,700000,'2026-05-01','2026-03-01'),
         ($1,$2,'Customer','KH04','Sales Invoice','SINV-D','Sales Invoice','SINV-D',900000,900000,'2026-01-15','2026-01-01'),
         ($1,$2,'Customer','KH04','Payment Entry','PAY-1','Sales Invoice','SINV-D',-900000,-900000,NULL,'2026-02-01')`,
        [tenantId, companyId]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("sinh nhắc nợ đúng cấp theo ngày quá hạn, idempotent", async () => {
    const first = await withTenant(db.pool, tenantId, (c) =>
      generateDunning(c, tenantId, { companyId, asOfDate: "2026-03-31" }));
    expect(first.created).toBe(2);
    const list = await withTenant(db.pool, tenantId, (c) => listDunning(c, tenantId, companyId));
    expect(list).toHaveLength(2);
    const a = list.find((n) => n.invoiceName === "SINV-A");
    const b = list.find((n) => n.invoiceName === "SINV-B");
    expect(a?.level).toBe(3);
    expect(a?.outstandingAmount).toBe("1000000.0000");
    expect(a?.daysOverdue).toBe(75);
    expect(b?.level).toBe(1);

    const again = await withTenant(db.pool, tenantId, (c) =>
      generateDunning(c, tenantId, { companyId, asOfDate: "2026-03-31" }));
    expect(again.created).toBe(0);
    expect(await withTenant(db.pool, tenantId, (c) => listDunning(c, tenantId, companyId)))
      .toHaveLength(2);
  });
});
