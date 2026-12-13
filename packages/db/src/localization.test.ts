import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyCoaTemplate, COA_TEMPLATES, getLocalizationSetting, listEInvoiceIssues,
  queueEInvoice, recordEInvoiceResult, updateLocalizationSetting,
} from "./localization.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M10-T06 localization VN", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = ""; let invoiceId = "";

  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TLOC') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    companyId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Cty Mẫu','CM') RETURNING id",
        [tenantId]);
      return r.rows[0]?.id ?? "";
    });
    invoiceId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
         VALUES ($1, 'Sales Invoice', 'SINV-2026-00001', 1, 'user-1', $2) RETURNING id`,
        [tenantId, JSON.stringify({
          company: "Cty Mẫu", customer: "Khách A", posting_date: "2026-12-13",
          currency: "VND", net_total: "1000000", total_taxes: "100000",
          grand_total: "1100000",
        })]);
      const id = r.rows[0]?.id ?? "";
      await c.query(
        `INSERT INTO document_child (tenant_id, parent_id, fieldname, idx, data)
         VALUES ($1, $2, 'items', 0, $3), ($1, $2, 'taxes', 0, $4)`,
        [tenantId, id,
          JSON.stringify({ item_code: "SP1", item_name: "Sản phẩm 1", qty: "2",
            rate: "500000", amount: "1000000" }),
          JSON.stringify({ description: "Thuế GTGT", rate: "10", tax_amount: "100000" })]);
      return id;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("mẫu COA TT133/TT99 là khung cấu hình chờ kế toán xác nhận, chọn được", async () => {
    expect(COA_TEMPLATES.map((t) => t.code)).toEqual(["TT133", "TT99"]);
    for (const tpl of COA_TEMPLATES) {
      expect(tpl.status).toBe("awaiting_accountant_confirmation");
      expect(tpl.note).toContain("kế toán");
      expect(tpl.accounts.length).toBeGreaterThan(0);
    }
    const result = await withTenant(db.pool, tenantId,
      (c) => applyCoaTemplate(c, tenantId, companyId, "TT133"));
    expect(result.created).toBeGreaterThan(10);
    const setting = await withTenant(db.pool, tenantId,
      (c) => getLocalizationSetting(c, tenantId));
    expect(setting.coaTemplateCode).toBe("TT133");
    expect(setting.locale).toBe("vi-VN");
    await expect(withTenant(db.pool, tenantId,
      (c) => applyCoaTemplate(c, tenantId, companyId, "TT999"))).rejects.toThrow();
  });

  it("hóa đơn điện tử hook: chưa cấu hình provider bị chặn; queue payload khớp, idempotent", async () => {
    await expect(withTenant(db.pool, tenantId,
      (c) => queueEInvoice(c, tenantId, invoiceId))).rejects.toThrow(/nhà cung cấp/);

    await withTenant(db.pool, tenantId, (c) => updateLocalizationSetting(c, tenantId, {
      einvoiceProvider: "provider-mau",
      einvoiceConfig: { series: "C26TAA", templateCode: "1" },
    }));
    const issue = await withTenant(db.pool, tenantId,
      (c) => queueEInvoice(c, tenantId, invoiceId));
    expect(issue.status).toBe("queued");
    expect(issue.payload["invoiceName"]).toBe("SINV-2026-00001");
    expect(issue.payload["grandTotal"]).toBe("1100000");
    expect(issue.payload["customer"]).toBe("Khách A");
    const items = issue.payload["items"] as Record<string, unknown>[];
    expect(items[0]?.["amount"]).toBe("1000000");

    const again = await withTenant(db.pool, tenantId,
      (c) => queueEInvoice(c, tenantId, invoiceId));
    expect(again.id).toBe(issue.id);

    const outbox = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ n: string }>(
        `SELECT count(*) AS n FROM outbox
         WHERE tenant_id = $1 AND event_type = 'einvoice.issue_requested'`, [tenantId]);
      return Number(r.rows[0]?.n ?? "0");
    });
    expect(outbox).toBe(1);

    const done = await withTenant(db.pool, tenantId,
      (c) => recordEInvoiceResult(c, tenantId, issue.id,
        { status: "issued", providerRef: "REF-001" }));
    expect(done.status).toBe("issued");
    expect(done.providerRef).toBe("REF-001");
  });

  it("RLS: tenant khác không thấy issue/cấu hình", async () => {
    const other = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TLOC-B') RETURNING id");
    const tenantB = other.rows[0]?.id ?? "";
    const issues = await withTenant(db.pool, tenantB,
      (c) => listEInvoiceIssues(c, tenantB));
    expect(issues).toEqual([]);
    const setting = await withTenant(db.pool, tenantB,
      (c) => getLocalizationSetting(c, tenantB));
    expect(setting.coaTemplateCode).toBeNull();
  });
});
