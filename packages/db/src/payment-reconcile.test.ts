import { paymentEntryDef, salesInvoiceDef } from "@hass/meta";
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
import {
  listUnallocatedPayments, paymentAllocationState, reconcilePayment, unreconcilePayment,
} from "./payment-reconcile.js";
import { createCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T04 advance + reconcile/unreconcile", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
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
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("tạm ứng 500 → reconcile 300 → unreconcile 100 từng bước khớp, cancel mở lại", async () => {
    // Thu tạm ứng trước khi có hóa đơn
    const pe = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, paymentEntryDef, {
        company: "Công ty A", posting_date: "2026-03-01", payment_type: "Receive",
        party_type: "Customer", party: "Công ty ABC", paid_to: "1120", paid_amount: "500",
      }, userId);
      return created;
    });
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(submitted.data["unallocated_amount"]).toBe("500");
    expect(submitted.data["status"]).toBe("Tạm ứng (chưa phân bổ)");
    const unallocated = await withTenant(db.pool, tenantId, (c) =>
      listUnallocatedPayments(c, tenantId,
        { companyId, partyType: "Customer", partyId: "Công ty ABC" }));
    expect(unallocated).toHaveLength(1);
    expect(unallocated[0]?.unallocated).toBe("500");

    // Hóa đơn phát sinh sau: 300
    const inv = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-10", due_date: "2026-03-20",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: "300" } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, salesInvoiceDef, inv.id));

    // Reconcile vượt tạm ứng bị chặn
    await expect(withTenant(db.pool, tenantId, (c) => reconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-15",
      allocations: [{ referenceName: inv.name, allocatedAmount: "600" }],
    }))).rejects.toThrow(/vượt/);

    const state1 = await withTenant(db.pool, tenantId, (c) => reconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-15",
      allocations: [{ referenceName: inv.name, allocatedAmount: "300" }],
    }));
    expect(state1.totalAllocated).toBe("300");
    expect(state1.unallocated).toBe("200");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("0");
    let peDoc = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, pe.id));
    expect(peDoc.data["unallocated_amount"]).toBe("200");
    expect(peDoc.data["status"]).toBe("Tạm ứng một phần");

    // Unreconcile từng phần 100 bằng entry đảo
    const state2 = await withTenant(db.pool, tenantId, (c) => unreconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-16",
      allocations: [{ referenceName: inv.name, allocatedAmount: "100" }],
    }));
    expect(state2.totalAllocated).toBe("200");
    expect(state2.unallocated).toBe("300");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("100");

    // Unreconcile vượt phần đã phân bổ bị chặn
    await expect(withTenant(db.pool, tenantId, (c) => unreconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-16",
      allocations: [{ referenceName: inv.name, allocatedAmount: "250" }],
    }))).rejects.toThrow(/vượt/);

    // Reconcile lại 100 rồi hủy phiếu thu: outstanding mở lại 300, GL ròng 0
    await withTenant(db.pool, tenantId, (c) => reconcilePayment(c, tenantId, {
      paymentId: pe.id, postingDate: "2026-03-17",
      allocations: [{ referenceName: inv.name, allocatedAmount: "100" }],
    }));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("0");
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("300");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Payment Entry", voucherId: pe.name }));
    expect(gl.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
    const state3 = await withTenant(db.pool, tenantId, (c) =>
      paymentAllocationState(c, tenantId, pe.name));
    expect(state3.totalAllocated).toBe("0");
    peDoc = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, pe.id));
    expect(peDoc.data["status"]).toBe("Đã hủy");
  });
});
