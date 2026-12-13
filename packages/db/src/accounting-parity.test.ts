import { journalEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerJournalEntryHooks } from "./journal.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { generalLedger } from "./reports.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M3-X1/X2 parity: opening, đa tiền tệ, finance book", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    registerJournalEntryHooks();
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr,default_currency) VALUES ($1,'Cty','CT','VND') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeJE(data: Record<string, unknown>, rows: Record<string, unknown>[]) {
    return withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, journalEntryDef,
        { company: "Cty", posting_date: "2026-01-01", ...data }, "user-1");
      await syncChildren(c, tenantId, doc.id, "accounts", rows.map((data) => ({ data })));
      return submitDocument(c, tenantId, journalEntryDef, doc.id);
    });
  }

  it("Opening Entry: is_opening=true, đối ứng TK tạm thời 4990", async () => {
    const doc = await makeJE({ voucher_type: "Opening Entry" }, [
      { account: "1110", debit: "5000000" },
      { account: "4990", credit: "5000000" },
    ]);
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherId: doc.name }));
    expect(gl).toHaveLength(2);
    expect(gl.every((e) => e.isOpening)).toBe(true);
  });

  it("JE đa tiền tệ: 100 USD × 26.000 = 2.600.000 VND, lưu nguyên tệ", async () => {
    const doc = await makeJE(
      { posting_date: "2026-02-01", multi_currency: true, currency: "USD", exchange_rate: "26000" },
      [
        { account: "1120", debit_in_account_currency: "100" },
        { account: "5110", credit_in_account_currency: "100" },
      ]);
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherId: doc.name }));
    const bank = gl.find((e) => e.debit !== "0.0000");
    expect(bank?.debit).toBe("2600000.0000");
    expect(bank?.debitInAccountCurrency).toBe("100.0000");
    expect(bank?.accountCurrency).toBe("USD");
    expect(doc.data["total_debit"]).toBe("2600000");
  });

  it("Finance Book: GL lọc theo sổ tài chính", async () => {
    await makeJE({ posting_date: "2026-02-02", finance_book: "IFRS" }, [
      { account: "6410", debit: "700000" },
      { account: "1110", credit: "700000" },
    ]);
    const ifrs = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, financeBook: "IFRS" }));
    expect(ifrs.rows).toHaveLength(2);
    const none = await withTenant(db.pool, tenantId, (c) =>
      generalLedger(c, tenantId, { companyId, financeBook: "VAS" }));
    expect(none.rows).toHaveLength(0);
  });
});
