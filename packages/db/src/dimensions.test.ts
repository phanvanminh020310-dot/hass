import { journalEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createAccountingDimension, createCostCenter, listCostCenters } from "./dimensions.js";
import { registerJournalEntryHooks } from "./journal.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M3-T07 Cost Center + Accounting Dimension", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = ""; let userId = "";
  beforeAll(async () => {
    registerJournalEntryHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("cost center cây ltree + dimension định nghĩa động", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const root = await createCostCenter(c, tenantId, { companyId, code: "CC-ROOT", name: "Toàn công ty", isGroup: true });
      const sales = await createCostCenter(c, tenantId, { companyId, code: "CC-SALES", name: "Kinh doanh", parentId: root.id });
      expect(sales.path).toBe("cc_root.cc_sales");
      expect((await listCostCenters(c, tenantId, companyId)).length).toBe(2);
      await createAccountingDimension(c, tenantId, { name: "project", label: "Dự án" });
      await createAccountingDimension(c, tenantId, { name: "branch", label: "Chi nhánh" });
    });
  });

  it("JE gắn cost_center + dimensions → GL lưu đúng, lọc được theo dimension", async () => {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, journalEntryDef,
        { company: "Công ty A", posting_date: "2026-03-10", voucher_type: "Journal Entry" }, userId);
      await syncChildren(c, tenantId, created.id, "accounts", [
        { data: { account: "6410", debit: "300000", credit: "0", cost_center: "CC-SALES",
                  dimensions: JSON.stringify({ project: "PRJ-01", branch: "HN" }) } },
        { data: { account: "1110", debit: "0", credit: "300000" } },
      ]);
      return created;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, journalEntryDef, doc.id));
    const rows = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ cost_center_id: string | null; dimensions: Record<string, string> }>(
        `SELECT cost_center_id, dimensions FROM gl_entry
         WHERE tenant_id=$1 AND voucher_id=$2 AND dimensions->>'project'='PRJ-01'`, [tenantId, doc.name]);
      return r.rows;
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cost_center_id).toBeTruthy();
    expect(rows[0]?.dimensions).toEqual({ project: "PRJ-01", branch: "HN" });
  });

  it("dimension chưa định nghĩa bị chặn khi submit", async () => {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, journalEntryDef,
        { company: "Công ty A", posting_date: "2026-03-11", voucher_type: "Journal Entry" }, userId);
      await syncChildren(c, tenantId, created.id, "accounts", [
        { data: { account: "6410", debit: "10", credit: "0", dimensions: JSON.stringify({ unknown_dim: "X" }) } },
        { data: { account: "1110", debit: "0", credit: "10" } },
      ]);
      return created;
    });
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, journalEntryDef, doc.id))).rejects.toThrow(/chiều phân tích|dimension/i);
  });
});
