import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { listGLEntries, postGL, reverseGL } from "./gl.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M3-T04 postGL + hủy đảo + round-off", () => {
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
  const voucher = (id: string) => ({ companyId, postingDate: "2026-03-05", voucherType: "Journal Entry", voucherId: id });

  it("post cân + hủy bằng bút toán đảo, tổng về 0, đánh dấu cancelled", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const entries = await postGL(c, tenantId, voucher("JE-1"), [
        { accountId: ids.get("1110") as string, debit: "1000000" },
        { accountId: ids.get("5110") as string, credit: "1000000" },
      ]);
      expect(entries).toHaveLength(2);
      const reversed = await reverseGL(c, tenantId, voucher("JE-1"), "2026-03-06");
      expect(reversed).toHaveLength(2);
      const all = await listGLEntries(c, tenantId, { voucherType: "Journal Entry", voucherId: "JE-1" });
      expect(all).toHaveLength(4);
      const net = all.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
      expect(net).toBe(0);
      expect(all.every((e) => e.cancelled)).toBe(true);
      expect(reversed[0]?.reversesEntryId).toBeTruthy();
    });
  });

  it("chênh 0.01 vào Round Off; chênh 0.02 UNBALANCED và rollback", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const entries = await postGL(c, tenantId, voucher("JE-RO"), [
        { accountId: ids.get("1110") as string, debit: "100.01" },
        { accountId: ids.get("5110") as string, credit: "100" },
      ]);
      expect(entries).toHaveLength(3);
      const roundOff = entries.find((e) => e.accountId === ids.get("5210"));
      expect(roundOff?.credit).toBe("0.0100");
    });
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await postGL(c, tenantId, voucher("JE-BAD"), [
        { accountId: ids.get("1110") as string, debit: "100.02" },
        { accountId: ids.get("5110") as string, credit: "100" },
      ]);
    })).rejects.toThrow(/UNBALANCED|lệch/);
    const left = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Journal Entry", voucherId: "JE-BAD" }));
    expect(left).toEqual([]);
  });

  it("ghi vào tài khoản tổng hợp bị chặn", async () => {
    await expect(withTenant(db.pool, tenantId, async (c) => {
      await postGL(c, tenantId, voucher("JE-GRP"), [
        { accountId: ids.get("1100") as string, debit: "10" },
        { accountId: ids.get("5110") as string, credit: "10" },
      ]);
    })).rejects.toThrow(/tổng hợp/);
  });
});
