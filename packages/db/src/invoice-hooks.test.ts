import { salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem, createItemPrice, createPriceList } from "./items.js";
import { createPricingRule } from "./pricing.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M4-X2 credit limit + e-invoice hook", () => {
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
      await createCustomer(c, tenantId, { name: "Công ty ABC", creditLimit: "1000000" });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
      await createPriceList(c, tenantId, { name: "Giá bán lẻ", selling: true });
      await createItemPrice(c, tenantId, { itemCode: "SP-001", priceList: "Giá bán lẻ", rate: "5000", validFrom: "2026-01-01" });
      await createPricingRule(c, tenantId, { name: "ABC giảm 10%", priority: 1, customer: "Công ty ABC", discountPercent: "10" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeInvoice(rate: string) {
    return withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC", posting_date: "2026-03-10",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "1", rate } },
      ]);
      return created;
    });
  }

  it("hóa đơn trong hạn mức ghi sổ + phát event invoice.submitted", async () => {
    const doc = await makeInvoice("600000");
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, salesInvoiceDef, doc.id));
    const events = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ payload: { name: string; grandTotal: string } }>(
        "SELECT payload FROM outbox WHERE tenant_id=$1 AND event_type='invoice.submitted'", [tenantId]);
      return r.rows;
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ name: doc.name, grandTotal: "600000" });
  });

  it("hóa đơn làm dư nợ vượt hạn mức 1.000.000 bị chặn", async () => {
    const doc = await makeInvoice("500000");
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, salesInvoiceDef, doc.id))).rejects.toThrow(/hạn mức tín dụng/);
  });

  it("M4-X3: dòng trống đơn giá tự lấy 5.000 rồi pricing rule giảm 10% → 4.500", async () => {
    const submitted = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC", posting_date: "2026-03-10",
        price_list: "Giá bán lẻ",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "2" } },
      ]);
      return submitDocument(c, tenantId, salesInvoiceDef, created.id);
    });
    expect(submitted.data["grand_total"]).toBe("9000");
  });
});
