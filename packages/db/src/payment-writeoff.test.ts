import { paymentEntryDef, purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries, type GLEntryRecord } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { outstandingFor } from "./payment-ledger.js";
import { registerPaymentHooks } from "./payment.js";
import { createCustomer, createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-X1 write-off + khấu trừ trên Payment Entry", () => {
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
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accountNumber.set(a.id, a.accountNumber);
      }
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
        posting_date: "2026-03-01", due_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: "100" } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    return doc;
  }
  async function payment(data: Record<string, unknown>, refName: string, refType: string) {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-15", ...data,
      }, userId);
      await syncChildren(c, tenantId, created.id, "references",
        [{ data: { reference_doctype: refType, reference_name: refName, allocated_amount: "100" } }]);
      return created;
    });
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentEntryDef, doc.id));
    return { doc, submitted };
  }
  const line = (gl: GLEntryRecord[], number: string) =>
    gl.find((e) => accountNumber.get(e.accountId) === number);

  it("thu 90 + xóa nợ 10 hết hóa đơn 100, GL Dr Tiền 90 Dr Chi phí 10 Cr Phải thu 100", async () => {
    const inv = await invoice("Sales Invoice");
    const { doc, submitted } = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1110", paid_amount: "90",
      write_off_amount: "10", write_off_account: "6420",
    }, inv.name, "Sales Invoice");
    expect(submitted.data["unallocated_amount"]).toBe("0");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("0");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: doc.name }));
    expect(line(gl, "1110")?.debit).toBe("90.0000");
    expect(line(gl, "6420")?.debit).toBe("10.0000");
    expect(line(gl, "1310")?.credit).toBe("100.0000");
  });

  it("chi 90 + khấu trừ thuế 10 hết hóa đơn mua 100, GL Dr Phải trả 100 Cr Ngân hàng 90 Cr Thuế 10", async () => {
    const inv = await invoice("Purchase Invoice");
    const { doc } = await payment({
      payment_type: "Pay", party_type: "Supplier", party: "Nhà cung cấp XYZ",
      paid_from: "1120", paid_amount: "90",
      deduction_amount: "10", deduction_account: "3330",
    }, inv.name, "Purchase Invoice");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Purchase Invoice", inv.name))).toBe("0");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: doc.name }));
    expect(line(gl, "3310")?.debit).toBe("100.0000");
    expect(line(gl, "1120")?.credit).toBe("90.0000");
    expect(line(gl, "3330")?.credit).toBe("10.0000");
  });
});
