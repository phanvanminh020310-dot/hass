import { purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createReturnInvoice, registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, getDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { listPaymentLedger, outstandingFor } from "./payment-ledger.js";
import { createCustomer, createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-T01 payment_ledger_entry + outstanding", () => {
  let db: TestDatabase; let tenantId = ""; let otherTenantId = ""; let userId = "";
  beforeAll(async () => {
    registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T'),('T2') RETURNING id");
    tenantId = t.rows[0]?.id ?? ""; otherTenantId = t.rows[1]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      await applyChartTemplate(c, tenantId, r.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeInvoice(kind: "Sales Invoice" | "Purchase Invoice", amount: string) {
    const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, def, {
        company: "Công ty A",
        ...(kind === "Sales Invoice" ? { customer: "Công ty ABC" } : { supplier: "Nhà cung cấp XYZ" }),
        posting_date: "2026-03-01", due_date: "2026-03-05",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "1", rate: amount } },
      ]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    return doc;
  }

  it("submit ghi ledger, outstanding = Σ theo against_voucher, field là bản chiếu", async () => {
    const doc = await makeInvoice("Sales Invoice", "100");
    const entries = await withTenant(db.pool, tenantId, (c) =>
      listPaymentLedger(c, tenantId, { againstVoucherId: doc.name }));
    expect(entries).toHaveLength(1);
    expect(entries[0]?.amount).toBe("100.0000");
    expect(entries[0]?.partyType).toBe("Customer");
    expect(entries[0]?.dueDate).toBe("2026-03-05");
    const outstanding = await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", doc.name));
    expect(outstanding).toBe("100");
    const stored = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, doc.id));
    expect(stored.data["outstanding_amount"]).toBe(outstanding);
    // RLS: tenant khác không thấy ledger
    const other = await withTenant(db.pool, otherTenantId, (c) =>
      listPaymentLedger(c, otherTenantId, { againstVoucherId: doc.name }));
    expect(other).toHaveLength(0);
    // Append-only: UPDATE/DELETE bị trigger chặn
    await expect(withTenant(db.pool, tenantId, (c) =>
      c.query("UPDATE payment_ledger_entry SET amount=1 WHERE tenant_id=$1", [tenantId]),
    )).rejects.toThrow(/append-only/);
    await expect(withTenant(db.pool, tenantId, (c) =>
      c.query("DELETE FROM payment_ledger_entry WHERE tenant_id=$1", [tenantId]),
    )).rejects.toThrow(/append-only/);
  });

  it("credit note ghi đảo giảm outstanding gốc, hủy credit note khôi phục, hủy hóa đơn về 0", async () => {
    const doc = await makeInvoice("Sales Invoice", "200");
    const ret = await withTenant(db.pool, tenantId, (c) =>
      createReturnInvoice(c, tenantId, "Sales Invoice", doc.id, userId, "2026-03-03"));
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, salesInvoiceDef, ret.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", doc.name))).toBe("0");
    let stored = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, doc.id));
    expect(stored.data["outstanding_amount"]).toBe("0");
    expect(stored.data["status"]).toBe("Đã thanh toán");
    // Hủy hóa đơn gốc khi credit note còn hiệu lực bị chặn
    await expect(withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, salesInvoiceDef, doc.id))).rejects.toThrow(/tham chiếu/);
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, salesInvoiceDef, ret.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", doc.name))).toBe("200");
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, salesInvoiceDef, doc.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", doc.name))).toBe("0");
    stored = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, doc.id));
    expect(stored.data["outstanding_amount"]).toBe("0");
  });

  it("hóa đơn mua ghi ledger phía Supplier", async () => {
    const doc = await makeInvoice("Purchase Invoice", "300");
    const entries = await withTenant(db.pool, tenantId, (c) =>
      listPaymentLedger(c, tenantId, { againstVoucherId: doc.name }));
    expect(entries[0]?.partyType).toBe("Supplier");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Purchase Invoice", doc.name))).toBe("300");
  });
});
