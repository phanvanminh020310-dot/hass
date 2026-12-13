import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M3-T03 gl_entry invariant §4.5", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = ""; let cashId = ""; let revId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    companyId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty','CT') RETURNING id", [tenantId]);
      const id = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, id);
      const accounts = await listAccounts(c, tenantId, id);
      cashId = accounts.find((a) => a.accountNumber === "1110")?.id ?? "";
      revId = accounts.find((a) => a.accountNumber === "5110")?.id ?? "";
      return id;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function insertPair(client: import("pg").PoolClient, voucher: string, amount: string) {
    await client.query(
      `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, debit, credit, voucher_type, voucher_id)
       VALUES ($1,$2,'2026-03-01',$3,$5,0,'Journal Entry',$4), ($1,$2,'2026-03-01',$6,0,$5,'Journal Entry',$4)`,
      [tenantId, companyId, cashId, voucher, amount, revId]);
  }

  it("property: 1000 voucher ngẫu nhiên cân ΣDr=ΣCr tại commit", async () => {
    const amounts = fc.sample(fc.integer({ min: 1, max: 10_000_000 }), { numRuns: 1000, seed: 42 });
    await withTenant(db.pool, tenantId, async (c) => {
      for (let i = 0; i < amounts.length; i++) {
        await insertPair(c, `JE-PROP-${i}`, String(amounts[i]));
      }
    });
    const r = await withTenant(db.pool, tenantId, async (c) =>
      c.query<{ n: string; diff: string }>(
        `SELECT count(*) AS n, COALESCE(SUM(debit)-SUM(credit),0)::text AS diff FROM gl_entry WHERE tenant_id=$1`, [tenantId]));
    expect(Number(r.rows[0]?.n)).toBe(2000);
    expect(r.rows[0]?.diff).toBe("0.0000");
  });

  it("voucher lệch bị deferred trigger chặn tại commit (UNBALANCED)", async () => {
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, debit, credit, voucher_type, voucher_id)
         VALUES ($1,$2,'2026-03-02',$3,100,0,'Journal Entry','JE-LECH'), ($1,$2,'2026-03-02',$4,0,90,'Journal Entry','JE-LECH')`,
        [tenantId, companyId, cashId, revId]);
    })).rejects.toThrow(/UNBALANCED/);
  });

  it("I2: debit và credit cùng > 0 bị CHECK chặn", async () => {
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, debit, credit, voucher_type, voucher_id)
         VALUES ($1,$2,'2026-03-02',$3,100,100,'Journal Entry','JE-I2')`,
        [tenantId, companyId, cashId]);
    })).rejects.toThrow();
  });

  it("I4: UPDATE/DELETE gl_entry bị trigger chặn", async () => {
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await c.query("UPDATE gl_entry SET debit=1 WHERE tenant_id=$1 AND voucher_id='JE-PROP-0'", [tenantId]);
    })).rejects.toThrow(/append-only/);
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await c.query("DELETE FROM gl_entry WHERE tenant_id=$1 AND voucher_id='JE-PROP-0'", [tenantId]);
    })).rejects.toThrow(/append-only/);
  });

  it("partition theo năm tồn tại", async () => {
    const r = await db.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_inherits WHERE inhparent='gl_entry'::regclass`);
    expect(Number(r.rows[0]?.n)).toBeGreaterThanOrEqual(10);
  });
});
