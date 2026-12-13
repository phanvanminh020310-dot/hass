import { paymentEntryDef, purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, getDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { outstandingFor } from "./payment-ledger.js";
import { registerPaymentHooks } from "./payment.js";
import { createCustomer, createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T03 Payment Entry receive/pay/transfer", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  beforeAll(async () => {
    registerInvoiceHooks(); registerPaymentHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      await applyChartTemplate(c, tenantId, r.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createCustomer(c, tenantId, { name: "Khách Khác" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function invoice(kind: "Sales Invoice" | "Purchase Invoice", amount: string,
    due: string, party = kind === "Sales Invoice" ? "Công ty ABC" : "Nhà cung cấp XYZ") {
    const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, def, {
        company: "Công ty A",
        ...(kind === "Sales Invoice" ? { customer: party } : { supplier: party }),
        posting_date: "2026-03-01", due_date: due,
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: amount } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    return doc;
  }
  async function payment(data: Record<string, unknown>,
    references: Record<string, unknown>[] = []) {
    return withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-15", ...data,
      }, userId);
      if (references.length) {
        await syncChildren(c, tenantId, created.id, "references",
          references.map((r) => ({ data: r })));
      }
      return created;
    });
  }
  const out = (kind: string, name: string) =>
    withTenant(db.pool, tenantId, (c) => outstandingFor(c, tenantId, kind, name));

  it("T-PAY-1: thu 250 tự phân bổ A 100 hết nợ, B 150 còn 50; cancel mở lại", async () => {
    const a = await invoice("Sales Invoice", "100", "2026-03-05");
    const b = await invoice("Sales Invoice", "200", "2026-03-10");
    const pe = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1110", paid_amount: "250", allocate_automatically: true,
    });
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(submitted.data["total_allocated_amount"]).toBe("250");
    expect(submitted.data["unallocated_amount"]).toBe("0");
    expect(await out("Sales Invoice", a.name)).toBe("0");
    expect(await out("Sales Invoice", b.name)).toBe("50");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: pe.name }));
    expect(gl.reduce((s, e) => s + Number(e.debit), 0)).toBe(250);
    expect(gl.reduce((s, e) => s + Number(e.credit), 0)).toBe(250);
    expect(gl.some((e) => e.partyType === "Customer" && e.partyId === "Công ty ABC")).toBe(true);
    const invB = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, b.id));
    expect(invB.data["outstanding_amount"]).toBe("50");
    expect(invB.data["status"]).toBe("Thanh toán một phần");
    // Hủy hóa đơn B khi còn phân bổ bị chặn
    await expect(withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, salesInvoiceDef, b.id))).rejects.toThrow(/Payment Entry/);
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(await out("Sales Invoice", a.name)).toBe("100");
    expect(await out("Sales Invoice", b.name)).toBe("200");
    const glAfter = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: pe.name }));
    expect(glAfter.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
  });

  it("pay nhà cung cấp: Dr Phải trả / Cr Ngân hàng, outstanding về 0", async () => {
    const inv = await invoice("Purchase Invoice", "300", "2026-03-20");
    const pe = await payment({
      payment_type: "Pay", party_type: "Supplier", party: "Nhà cung cấp XYZ",
      paid_from: "1120", paid_amount: "300",
    }, [{ reference_doctype: "Purchase Invoice", reference_name: inv.name, allocated_amount: "300" }]);
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(await out("Purchase Invoice", inv.name)).toBe("0");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: pe.name }));
    expect(gl.reduce((s, e) => s + Number(e.debit), 0)).toBe(300);
    expect(gl.some((e) => e.partyType === "Supplier")).toBe(true);
  });

  it("transfer tiền mặt → ngân hàng không đụng công nợ", async () => {
    const pe = await payment({
      payment_type: "Internal Transfer", paid_from: "1110", paid_to: "1120",
      paid_amount: "500",
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, paymentEntryDef, pe.id));
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: pe.name }));
    expect(gl).toHaveLength(2);
    expect(gl.every((e) => e.partyType === null)).toBe(true);
    const ledger = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query("SELECT 1 FROM payment_ledger_entry WHERE tenant_id=$1 AND voucher_id=$2",
        [tenantId, pe.name]);
      return r.rows.length;
    });
    expect(ledger).toBe(0);
  });

  it("chặn phân bổ vượt outstanding và hóa đơn của đối tác khác", async () => {
    const inv = await invoice("Sales Invoice", "100", "2026-03-05", "Khách Khác");
    const over = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Khách Khác",
      paid_to: "1110", paid_amount: "150",
    }, [{ reference_doctype: "Sales Invoice", reference_name: inv.name, allocated_amount: "150" }]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentEntryDef, over.id))).rejects.toThrow(/vượt/);
    const wrongParty = await payment({
      payment_type: "Receive", party_type: "Customer", party: "Công ty ABC",
      paid_to: "1110", paid_amount: "50",
    }, [{ reference_doctype: "Sales Invoice", reference_name: inv.name, allocated_amount: "50" }]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentEntryDef, wrongParty.id))).rejects.toThrow(/đối tác/);
  });
});
