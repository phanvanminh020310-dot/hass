import { salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCustomer } from "./parties.js";
import { createPaymentTermsTemplate } from "./payment-terms.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M4-X1 Payment Terms", () => {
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
      await createPaymentTermsTemplate(c, tenantId, {
        name: "30% ngay, 70% sau 30 ngày",
        rows: [
          { portion: "30", dueDays: 0, description: "Đặt cọc" },
          { portion: "70", dueDays: 30, description: "Phần còn lại" },
        ],
      });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("lịch thanh toán 330.000 + 770.000 = 1.100.000, hạn đúng ngày", async () => {
    const submitted = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, salesInvoiceDef, {
        company: "Công ty A", customer: "Công ty ABC", posting_date: "2026-03-10",
        payment_terms_template: "30% ngay, 70% sau 30 ngày",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { item_code: "SP-001", qty: "10", rate: "100000" } },
      ]);
      await syncChildren(c, tenantId, created.id, "taxes", [
        { data: { charge_type: "ON_NET_TOTAL", rate: "10", account_head: "3330" } },
      ]);
      return submitDocument(c, tenantId, salesInvoiceDef, created.id);
    });
    const schedule = submitted.data["payment_schedule"] as
      { dueDate: string; amount: string }[];
    expect(schedule).toHaveLength(2);
    expect(schedule[0]).toMatchObject({ dueDate: "2026-03-10", amount: "330000" });
    expect(schedule[1]).toMatchObject({ dueDate: "2026-04-09", amount: "770000" });
  });

  it("tổng tỷ lệ khác 100% bị chặn", async () => {
    await expect(withTenant(db.pool, tenantId, (c) =>
      createPaymentTermsTemplate(c, tenantId, {
        name: "Sai", rows: [{ portion: "50", dueDays: 0 }],
      }))).rejects.toThrow(/100%/);
  });
});
