import { purchaseInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M4-T06 Purchase Invoice", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  const accountNumbers = new Map<string, string>();
  beforeAll(async () => {
    registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      const companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) accountNumbers.set(a.id, a.accountNumber);
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "NVL-001", name: "Nguyên liệu 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("GL Dr Hàng hóa + Dr Thuế đầu vào / Cr Phải trả = 1.100.000, cancel đảo", async () => {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, purchaseInvoiceDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ", posting_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "NVL-001", qty: "10", rate: "100000" } },
      ]);
      await syncChildren(c, tenantId, created.id, "taxes", [
        { data: { charge_type: "ON_NET_TOTAL", rate: "10", account_head: "3330", description: "VAT đầu vào" } },
      ]);
      return created;
    });
    expect(doc.name).toMatch(/^PINV-\d{4}-\d{5}$/);
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseInvoiceDef, doc.id));
    expect(submitted.data["net_total"]).toBe("1000000");
    expect(submitted.data["total_taxes"]).toBe("100000");
    expect(submitted.data["grand_total"]).toBe("1100000");
    expect(submitted.data["outstanding_amount"]).toBe("1100000");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Purchase Invoice", voucherId: doc.name }));
    const byAccount = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(byAccount.get("1560")?.debit)).toBe(1000000);
    expect(Number(byAccount.get("3330")?.debit)).toBe(100000);
    expect(Number(byAccount.get("3310")?.credit)).toBe(1100000);
    expect(byAccount.get("3310")?.partyType).toBe("Supplier");
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, purchaseInvoiceDef, doc.id));
    const after = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Purchase Invoice", voucherId: doc.name }));
    expect(after.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
  });
});
