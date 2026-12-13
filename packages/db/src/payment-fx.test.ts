import { paymentEntryDef, purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCurrency, createExchangeRate, updateCompanyDefaults } from "./accounting-master.js";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries, type GLEntryRecord } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { listPaymentLedger, outstandingFor } from "./payment-ledger.js";
import { registerPaymentHooks } from "./payment.js";
import { reconcilePayment, unreconcilePayment } from "./payment-reconcile.js";
import { createCustomer, createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T05 chênh lệch tỷ giá khi phân bổ", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  const accountNumber = new Map<string, string>();
  beforeAll(async () => {
    registerInvoiceHooks(); registerPaymentHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await createCurrency(c, tenantId, { code: "VND", name: "Đồng Việt Nam", precision: 0 });
      await createCurrency(c, tenantId, { code: "USD", name: "Đô la Mỹ", precision: 2 });
      await updateCompanyDefaults(c, tenantId, companyId, { defaultCurrency: "VND" });
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accountNumber.set(a.id, a.accountNumber);
      }
      await createExchangeRate(c, tenantId,
        { fromCurrency: "USD", toCurrency: "VND", date: "2026-03-01", rate: "26000" });
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function invoice(kind: "Sales Invoice" | "Purchase Invoice") {
    const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, def, {
        company: "Công ty A",
        ...(kind === "Sales Invoice" ? { customer: "Công ty ABC" } : { supplier: "Nhà cung cấp XYZ" }),
        posting_date: "2026-03-01", due_date: "2026-03-10", currency: "USD",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: "100" } }]);
      return created;
    });
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, def, doc.id));
    return { doc, submitted };
  }
  async function payment(data: Record<string, unknown>,
    references: Record<string, unknown>[] = []) {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-15", currency: "USD", ...data,
      }, userId);
      if (references.length) {
        await syncChildren(c, tenantId, created.id, "references",
          references.map((r) => ({ data: r })));
      }
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, paymentEntryDef, doc.id));
    return doc;
  }
  const glOf = (voucherType: string, voucherId: string) =>
    withTenant(db.pool, tenantId, (c) => listGLEntries(c, tenantId, { voucherType, voucherId }));
  const line = (gl: GLEntryRecord[], number: string) =>
    gl.find((e) => accountNumber.get(e.accountId) === number);

  it("hóa đơn USD 100 @26.000: GL quy đổi 2.600.000, ledger nguyên tệ 100", async () => {
    const { doc, submitted } = await invoice("Sales Invoice");
    expect(submitted.data["exchange_rate"]).toBe("26000");
    expect(submitted.data["grand_total"]).toBe("100");
    expect(submitted.data["base_grand_total"]).toBe("2600000");
    const gl = await glOf("Sales Invoice", doc.name);
    expect(line(gl, "1310")?.debit).toBe("2600000.0000");
    expect(line(gl, "5110")?.credit).toBe("2600000.0000");
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listPaymentLedger(c, tenantId, { againstVoucherId: doc.name }));
    expect(ledger[0]?.amount).toBe("100.0000");
    expect(ledger[0]?.amountInCompanyCurrency).toBe("2600000.0000");
    expect(ledger[0]?.currency).toBe("USD");
  });

  it("thu @26.500 lãi tỷ giá 50.000; thu @25.500 lỗ 50.000", async () => {
    const gainInv = await invoice("Sales Invoice");
    const gainPe = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1120", paid_amount: "100", exchange_rate: "26500",
    }, [{ reference_doctype: "Sales Invoice", reference_name: gainInv.doc.name, allocated_amount: "100" }]);
    let gl = await glOf("Payment Entry", gainPe.name);
    expect(line(gl, "1120")?.debit).toBe("2650000.0000");
    expect(line(gl, "1310")?.credit).toBe("2600000.0000");
    expect(line(gl, "5150")?.credit).toBe("50000.0000");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", gainInv.doc.name))).toBe("0");

    const lossInv = await invoice("Sales Invoice");
    const lossPe = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1120", paid_amount: "100", exchange_rate: "25500",
    }, [{ reference_doctype: "Sales Invoice", reference_name: lossInv.doc.name, allocated_amount: "100" }]);
    gl = await glOf("Payment Entry", lossPe.name);
    expect(line(gl, "1120")?.debit).toBe("2550000.0000");
    expect(line(gl, "5150")?.debit).toBe("50000.0000");
    expect(line(gl, "1310")?.credit).toBe("2600000.0000");
  });

  it("chi @26.500 lỗ 50.000; chi @25.500 lãi 50.000", async () => {
    const lossInv = await invoice("Purchase Invoice");
    const lossPe = await payment({
      payment_type: "Pay", party_type: "Supplier", party: "Nhà cung cấp XYZ",
      paid_from: "1120", paid_amount: "100", exchange_rate: "26500",
    }, [{ reference_doctype: "Purchase Invoice", reference_name: lossInv.doc.name, allocated_amount: "100" }]);
    let gl = await glOf("Payment Entry", lossPe.name);
    expect(line(gl, "3310")?.debit).toBe("2600000.0000");
    expect(line(gl, "5150")?.debit).toBe("50000.0000");
    expect(line(gl, "1120")?.credit).toBe("2650000.0000");

    const gainInv = await invoice("Purchase Invoice");
    const gainPe = await payment({
      payment_type: "Pay", party_type: "Supplier", party: "Nhà cung cấp XYZ",
      paid_from: "1120", paid_amount: "100", exchange_rate: "25500",
    }, [{ reference_doctype: "Purchase Invoice", reference_name: gainInv.doc.name, allocated_amount: "100" }]);
    gl = await glOf("Payment Entry", gainPe.name);
    expect(line(gl, "3310")?.debit).toBe("2600000.0000");
    expect(line(gl, "1120")?.credit).toBe("2550000.0000");
    expect(line(gl, "5150")?.credit).toBe("50000.0000");
  });

  it("tạm ứng USD @26.500 reconcile vào hóa đơn @26.000 ghi lãi, unreconcile đảo", async () => {
    const pe = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1120", paid_amount: "100", exchange_rate: "26500",
    });
    const inv = await invoice("Sales Invoice");
    await withTenant(db.pool, tenantId, (c) => reconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-16",
      allocations: [{ referenceName: inv.doc.name, allocatedAmount: "100" }],
    }));
    let gl = await glOf("Payment Entry", pe.name);
    // Dr Ngân hàng 2.65tr, Cr Phải thu 2.65tr (tạm ứng), Dr Phải thu 50k, Cr Lãi 50k
    expect(line(gl, "5150")?.credit).toBe("50000.0000");
    expect(gl.filter((e) => accountNumber.get(e.accountId) === "1310")
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(-2600000);
    await withTenant(db.pool, tenantId, (c) => unreconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-17",
      allocations: [{ referenceName: inv.doc.name, allocatedAmount: "100" }],
    }));
    gl = await glOf("Payment Entry", pe.name);
    expect(gl.filter((e) => accountNumber.get(e.accountId) === "5150")
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.doc.name))).toBe("100");
  });
});
