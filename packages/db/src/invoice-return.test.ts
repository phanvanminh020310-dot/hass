import { salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createReturnInvoice, registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M4-T07 Credit note (return)", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  beforeAll(async () => {
    registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      await applyChartTemplate(c, tenantId, r.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'bh@x.local','Bán hàng','Sales User') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("trả hàng đảo GL và outstanding gốc về 0; hủy credit note khôi phục", async () => {
    const original = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC", posting_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "10", rate: "100000" } },
      ]);
      await syncChildren(c, tenantId, created.id, "taxes", [
        { data: { charge_type: "ON_NET_TOTAL", rate: "10", account_head: "3330" } },
      ]);
      return submitDocument(c, tenantId, salesInvoiceDef, created.id);
    });
    expect(original.data["outstanding_amount"]).toBe("1100000");

    const credit = await withTenant(db.pool, tenantId, (c) =>
      createReturnInvoice(c, tenantId, "Sales Invoice", original.id, userId, "2026-03-15"));
    const submittedCredit = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesInvoiceDef, credit.id));
    expect(submittedCredit.data["grand_total"]).toBe("-1100000");
    expect(submittedCredit.data["is_return"]).toBe(true);
    expect(submittedCredit.data["return_against"]).toBe(original.name);

    const after = await withTenant(db.pool, tenantId, async (c) => ({
      original: await getDocument(c, tenantId, original.id),
      glOriginal: await listGLEntries(c, tenantId, { voucherType: "Sales Invoice", voucherId: original.name }),
      glCredit: await listGLEntries(c, tenantId, { voucherType: "Sales Invoice", voucherId: credit.name }),
    }));
    expect(after.original.data["outstanding_amount"]).toBe("0");
    const net = [...after.glOriginal, ...after.glCredit]
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(net).toBe(0);
    const receivableNet = [...after.glOriginal, ...after.glCredit]
      .filter((e) => e.partyId === "Công ty ABC")
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(receivableNet).toBe(0);

    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, salesInvoiceDef, credit.id));
    const restored = await withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, original.id));
    expect(restored.data["outstanding_amount"]).toBe("1100000");
  });
});
