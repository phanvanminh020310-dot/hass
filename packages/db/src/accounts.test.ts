import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, createAccount, deleteAccount, listAccounts, moveAccount } from "./accounts.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M3-T02 Chart of Accounts", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    companyId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty','CT') RETURNING id", [tenantId]);
      return r.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("thêm tài khoản cây ltree + di chuyển nhánh giữ đúng path con cháu", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const root = await createAccount(c, tenantId, { companyId, accountNumber: "1000", name: "Tài sản", rootType: "Asset", isGroup: true });
      const cash = await createAccount(c, tenantId, { companyId, accountNumber: "1100", name: "Tiền", rootType: "Asset", isGroup: true, parentId: root.id });
      const bank = await createAccount(c, tenantId, { companyId, accountNumber: "1120", name: "Ngân hàng", rootType: "Asset", parentId: cash.id });
      const other = await createAccount(c, tenantId, { companyId, accountNumber: "1200", name: "Phải thu", rootType: "Asset", isGroup: true, parentId: root.id });
      expect(bank.path).toBe("a1000.a1100.a1120");
      await moveAccount(c, tenantId, cash.id, other.id);
      const all = await listAccounts(c, tenantId, companyId);
      const movedBank = all.find((a) => a.accountNumber === "1120");
      expect(movedBank?.path).toBe("a1000.a1200.a1100.a1120");
      expect(movedBank?.parentId).toBe(cash.id);
      // Không di chuyển vào chính con cháu của mình.
      await expect(moveAccount(c, tenantId, other.id, bank.id)).rejects.toThrow();
    });
  });

  it("xóa tài khoản có con bị chặn; xóa lá được", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const all = await listAccounts(c, tenantId, companyId);
      const root = all.find((a) => a.accountNumber === "1000") as { id: string };
      await expect(deleteAccount(c, tenantId, root.id)).rejects.toThrow();
      const leaf = all.find((a) => a.accountNumber === "1120") as { id: string };
      await deleteAccount(c, tenantId, leaf.id);
      expect((await listAccounts(c, tenantId, companyId)).some((a) => a.accountNumber === "1120")).toBe(false);
    });
  });

  it("template COA cấu hình + tài khoản mặc định company (Round Off...)", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const result = await applyChartTemplate(c, tenantId, companyId);
      expect(result.created).toBeGreaterThan(10);
      const again = await applyChartTemplate(c, tenantId, companyId);
      expect(again.created).toBe(0);
      const comp = await c.query<{ round_off: string | null; receivable: string | null }>(
        `SELECT (SELECT account_number FROM account WHERE id=company.round_off_account_id) AS round_off,
                (SELECT account_number FROM account WHERE id=company.default_receivable_account_id) AS receivable
         FROM company WHERE id=$1`, [companyId]);
      expect(comp.rows[0]?.round_off).toBe("5210");
      expect(comp.rows[0]?.receivable).toBe("1310");
    });
  });
});
