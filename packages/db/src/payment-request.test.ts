import { paymentEntryDef, paymentRequestDef, salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, getDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { outstandingFor } from "./payment-ledger.js";
import { registerPaymentHooks } from "./payment.js";
import { createPaymentFromRequest, registerPaymentRequestHooks } from "./payment-request.js";
import { createCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M5-X2 Payment Request", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  beforeAll(async () => {
    registerInvoiceHooks(); registerPaymentHooks(); registerPaymentRequestHooks();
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
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("yêu cầu → tạo phiếu thu → ghi sổ → Đã thanh toán; hủy phiếu mở lại yêu cầu", async () => {
    const inv = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-01", due_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        [{ data: { item_code: "SP-001", qty: "1", rate: "100" } }]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, salesInvoiceDef, inv.id));

    const request = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, paymentRequestDef, {
        company: "Công ty A", party_type: "Customer", party: "Công ty ABC",
        amount: "100", currency: "VND", posting_date: "2026-03-05",
        reference_doctype: "Sales Invoice", reference_name: inv.name,
      }, userId));
    expect(request.name).toMatch(/^PREQ-\d{4}-\d{5}$/);
    const submittedReq = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, paymentRequestDef, request.id));
    expect(submittedReq.data["status"]).toBe("Đã yêu cầu");

    const pe = await withTenant(db.pool, tenantId, (c) =>
      createPaymentFromRequest(c, tenantId, request.id, userId,
        { accountCode: "1120", postingDate: "2026-03-15" }));
    expect(pe.data["payment_type"]).toBe("Receive");
    expect(pe.data["paid_amount"]).toBe("100");
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, paymentEntryDef, pe.id));
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("0");
    let reqDoc = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, request.id));
    expect(reqDoc.data["status"]).toBe("Đã thanh toán");
    expect(reqDoc.data["payment_entry"]).toBe(pe.name);

    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, paymentEntryDef, pe.id));
    reqDoc = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, request.id));
    expect(reqDoc.data["status"]).toBe("Đã yêu cầu");
    expect(await withTenant(db.pool, tenantId, (c) =>
      outstandingFor(c, tenantId, "Sales Invoice", inv.name))).toBe("100");
  });
});
