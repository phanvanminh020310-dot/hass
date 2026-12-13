import {
  leadDef, opportunityDef, quotationDef, salesOrderDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { convertLeadToOpportunity, registerCrmHooks } from "./crm.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { getCustomer } from "./parties.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import "./period.js";

describe("M7-X2 CRM Lead → Opportunity → Quotation → SO", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";

  beforeAll(async () => {
    registerTradingHooks(); registerCrmHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      await applyChartTemplate(c, tenantId, comp.rows[0]?.id ?? "");
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("chuyển đổi lead tạo khách+cơ hội, báo giá cập nhật giai đoạn, thành SO", async () => {
    const lead = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, leadDef, {
        lead_name: "Anh Tuấn", company_name: "Công ty Tuấn Phát",
        email: "tuan@tuanphat.local", source: "Website", company: "Công ty A",
      }, userId));
    const opportunity = await withTenant(db.pool, tenantId, (c) =>
      convertLeadToOpportunity(c, tenantId, lead.id, userId, {
        opportunityAmount: "100000", probability: "60",
      }));
    expect(opportunity.data).toMatchObject({
      customer: "Công ty Tuấn Phát", lead: lead.name,
      opportunity_amount: "100000", sales_stage: "Tiếp cận",
    });
    expect(await withTenant(db.pool, tenantId, (c) =>
      getCustomer(c, tenantId, "Công ty Tuấn Phát"))).toBeTruthy();
    const leadAfter = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, lead.id));
    expect(leadAfter.data["status"]).toBe("Đã chuyển đổi");
    await expect(withTenant(db.pool, tenantId, (c) =>
      convertLeadToOpportunity(c, tenantId, lead.id, userId)),
    ).rejects.toThrowError(/đã được chuyển đổi/);

    const submittedOpp = await withTenant(db.pool, tenantId, async (c) => {
      await syncChildren(c, tenantId, opportunity.id, "items", [{ data: {
        item_code: "SP-001", qty: "20", rate: "5000",
      } }]);
      return submitDocument(c, tenantId, opportunityDef, opportunity.id);
    });
    expect(submittedOpp.data["status"]).toBe("Đang theo đuổi");

    const quotation = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: opportunity.id, targetDoctype: "Quotation", ownerId: userId,
        extraData: { posting_date: "2026-03-02" },
      });
      return submitDocument(c, tenantId, quotationDef, mapped.id);
    });
    expect(quotation.data).toMatchObject({
      customer: "Công ty Tuấn Phát", opportunity: opportunity.name,
      grand_total: "100000",
    });
    const oppAfter = await withTenant(db.pool, tenantId, (c) =>
      getDocument(c, tenantId, opportunity.id));
    expect(oppAfter.data).toMatchObject({
      status: "Đã báo giá", sales_stage: "Báo giá" });

    const so = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: quotation.id, targetDoctype: "Sales Order", ownerId: userId,
        extraData: { posting_date: "2026-03-03" },
      });
      return submitDocument(c, tenantId, salesOrderDef, mapped.id);
    });
    expect(so.data["grand_total"]).toBe("100000");
  });
});
