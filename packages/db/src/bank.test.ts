import { paymentEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import {
  createBankAccount, listBankTransactions,
  reconcileBankTransaction, suggestBankMatches, unreconcileBankTransaction,
} from "./bank.js";
import { importBankStatement } from "./bank-statement.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { registerPaymentHooks } from "./payment.js";
import { createCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T07 Bank Account/Transaction + import sao kê", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  let bankAccountId = ""; let paymentName = "";
  beforeAll(async () => {
    registerPaymentHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const bankGl = (await listAccounts(c, tenantId, companyId))
        .find((a) => a.accountNumber === "1120");
      const account = await createBankAccount(c, tenantId, {
        companyId, bankName: "Ngân hàng Mẫu", accountName: "Tài khoản thanh toán",
        accountNumber: "0123456789", currency: "VND",
        ...(bankGl ? { glAccountId: bankGl.id } : {}),
      });
      bankAccountId = account.id;
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      const pe = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-15", payment_type: "Receive",
        party_type: "Customer", party: "Công ty ABC", paid_to: "1120",
        paid_amount: "250", reference_no: "REF1", reference_date: "2026-03-15",
      }, userId);
      paymentName = pe.name;
      await submitDocument(c, tenantId, paymentEntryDef, pe.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  const csv = [
    "date,amount,reference,description",
    "2026-03-15,250,REF1,Thu tien ABC",
    "32/13/2026,100,REF2,Ngay sai",
    "2026-03-16,abc,REF3,So tien sai",
    "16/03/2026,-100,REF4,Chi phi",
  ].join("\n");

  it("dry-run báo lỗi từng dòng và không ghi dữ liệu", async () => {
    const result = await withTenant(db.pool, tenantId, (c) =>
      importBankStatement(c, tenantId, { bankAccountId, csv, dryRun: true }));
    expect(result.dryRun).toBe(true);
    expect(result.totalRows).toBe(4);
    expect(result.validRows).toBe(2);
    expect(result.imported).toBe(0);
    expect(result.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(result.errors[0]?.message).toMatch(/ngày/i);
    expect(result.errors[1]?.message).toMatch(/số tiền/i);
    const txns = await withTenant(db.pool, tenantId, (c) =>
      listBankTransactions(c, tenantId, { bankAccountId }));
    expect(txns).toHaveLength(0);
  });

  it("import thật ghi dòng đúng, import lại bỏ qua trùng, gợi ý khớp + đối soát", async () => {
    const result = await withTenant(db.pool, tenantId, (c) =>
      importBankStatement(c, tenantId, { bankAccountId, csv, dryRun: false }));
    expect(result.imported).toBe(2);
    expect(result.errors).toHaveLength(2);
    const again = await withTenant(db.pool, tenantId, (c) =>
      importBankStatement(c, tenantId, { bankAccountId, csv, dryRun: false }));
    expect(again.imported).toBe(0);
    expect(again.duplicates).toBe(2);

    const txns = await withTenant(db.pool, tenantId, (c) =>
      listBankTransactions(c, tenantId, { bankAccountId }));
    expect(txns).toHaveLength(2);
    const credit = txns.find((t) => t.amount === "250.0000");
    expect(credit?.status).toBe("Unreconciled");
    const suggestions = await withTenant(db.pool, tenantId, (c) =>
      suggestBankMatches(c, tenantId, credit?.id ?? ""));
    expect(suggestions[0]?.paymentEntryName).toBe(paymentName);
    expect(suggestions[0]?.score).toBe(100);
    expect(suggestions[0]?.reasons.join(" ")).toMatch(/số tiền/);
    expect(suggestions[0]?.reasons.join(" ")).toMatch(/tham chiếu/);

    const reconciled = await withTenant(db.pool, tenantId, (c) =>
      reconcileBankTransaction(c, tenantId,
        { bankTransactionId: credit?.id ?? "", paymentEntryName: paymentName }));
    expect(reconciled.status).toBe("Reconciled");
    expect(reconciled.paymentEntryName).toBe(paymentName);
    const after = await withTenant(db.pool, tenantId, (c) =>
      suggestBankMatches(c, tenantId, credit?.id ?? ""));
    expect(after).toHaveLength(0);
    const undone = await withTenant(db.pool, tenantId, (c) =>
      unreconcileBankTransaction(c, tenantId, credit?.id ?? ""));
    expect(undone.status).toBe("Unreconciled");
    expect(undone.paymentEntryName).toBeNull();
  });
});
