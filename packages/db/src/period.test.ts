import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { postGL, reverseGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { lockPeriod, reconcileBalances } from "./period.js";
import { withTenant } from "./tenant.js";

describe("M3-T05 period lock + account_balance projection", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  const ids = new Map<string, string>();
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    companyId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty','CT') RETURNING id", [tenantId]);
      const id = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, id);
      for (const a of await listAccounts(c, tenantId, id)) ids.set(a.accountNumber, a.id);
      return id;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });
  const v = (id: string, date = "2026-03-10") => ({ companyId, postingDate: date, voucherType: "Journal Entry", voucherId: id });

  it("projection cập nhật cùng transaction và đối soát = tổng GL", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await postGL(c, tenantId, v("JE-P1"), [
        { accountId: ids.get("1110") as string, debit: "500000" },
        { accountId: ids.get("5110") as string, credit: "500000" }]);
      await postGL(c, tenantId, v("JE-P2", "2026-04-01"), [
        { accountId: ids.get("6410") as string, debit: "120000" },
        { accountId: ids.get("1110") as string, credit: "120000" }]);
      const bal = await c.query<{ period: string; debit: string; credit: string }>(
        `SELECT period, debit::text, credit::text FROM account_balance
         WHERE tenant_id=$1 AND account_id=$2 ORDER BY period`, [tenantId, ids.get("1110")]);
      expect(bal.rows).toEqual([
        { period: "2026-03", debit: "500000.0000", credit: "0.0000" },
        { period: "2026-04", debit: "0.0000", credit: "120000.0000" }]);
      expect(await reconcileBalances(c, tenantId, companyId)).toEqual([]);
    });
  });

  it("đảo bút toán cập nhật projection, đối soát vẫn khớp", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await reverseGL(c, tenantId, v("JE-P1"), "2026-04-15");
      expect(await reconcileBalances(c, tenantId, companyId)).toEqual([]);
    });
  });

  it("ghi vào đã khóa → PERIOD_CLOSED (postGL và SQL trực tiếp)", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await lockPeriod(c, tenantId, companyId, "2026-03-31");
    });
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await postGL(c, tenantId, v("JE-LOCK", "2026-03-15"), [
        { accountId: ids.get("1110") as string, debit: "10" },
        { accountId: ids.get("5110") as string, credit: "10" }]);
    })).rejects.toThrow(/PERIOD_CLOSED|đã khóa/);
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, debit, credit, voucher_type, voucher_id)
         VALUES ($1,$2,'2026-03-15',$3,10,0,'Journal Entry','JE-SQL'), ($1,$2,'2026-03-15',$4,0,10,'Journal Entry','JE-SQL')`,
        [tenantId, companyId, ids.get("1110"), ids.get("5110")]);
    })).rejects.toThrow(/PERIOD_CLOSED|đã khóa/);
    // Sau ngày khóa vẫn ghi được.
    await withTenant(db.pool, tenantId, async (c) => {
      await postGL(c, tenantId, v("JE-AFTER", "2026-05-01"), [
        { accountId: ids.get("1110") as string, debit: "10" },
        { accountId: ids.get("5110") as string, credit: "10" }]);
      expect(await reconcileBalances(c, tenantId, companyId)).toEqual([]);
    });
  });
});
