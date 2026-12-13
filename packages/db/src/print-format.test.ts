import { salesInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { getPrintData, renderPrintHtml } from "./print-format.js";
import { withTenant } from "./tenant.js";

describe("M9-T03 print format + letterhead", () => {
  let db: TestDatabase; let tenantId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TP') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      await c.query("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty Mẫu <script>','CM')", [tenantId]);
      const doc = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
         VALUES ($1,'Sales Invoice','SINV-2026-00001',1,'u1',$2::jsonb) RETURNING id`,
        [tenantId, JSON.stringify({
          company: "Công ty Mẫu <script>", customer: "KH01", posting_date: "2026-03-10",
          currency: "VND", net_total: "250000", total_taxes: "25000", grand_total: "275000",
          outstanding_amount: "275000", status: "Unpaid",
        })]);
      const docId = doc.rows[0]?.id ?? "";
      await c.query(
        `INSERT INTO document_child (tenant_id, parent_id, fieldname, idx, data)
         VALUES ($1,$2,'items',1,$3::jsonb),($1,$2,'items',2,$4::jsonb),($1,$2,'taxes',1,$5::jsonb)`,
        [tenantId, docId,
          JSON.stringify({ item_code: "SP01", description: "Sản phẩm A", qty: "2", rate: "100000", amount: "200000" }),
          JSON.stringify({ item_code: "SP02", description: "Sản phẩm B", qty: "1", rate: "50000", amount: "50000" }),
          JSON.stringify({ description: "VAT 10%", rate: "10", tax_amount: "25000" })]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("HTML hóa đơn: letterhead company, dòng hàng, thuế, tổng đúng số server", async () => {
    const data = await withTenant(db.pool, tenantId, (c) =>
      getPrintData(c, tenantId, "Sales Invoice", "SINV-2026-00001"));
    expect(data?.letterhead.companyName).toBe("Công ty Mẫu <script>");
    const html = renderPrintHtml(salesInvoiceDef, data as NonNullable<typeof data>);
    expect(html).toContain("HÓA ĐƠN BÁN HÀNG");
    expect(html).toContain("SINV-2026-00001");
    expect(html).toContain("Sản phẩm A");
    expect(html).toContain("200.000");
    expect(html).toContain("VAT 10%");
    expect(html).toContain("275.000");
    // Escape HTML: tên công ty chứa thẻ script phải bị vô hiệu.
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("chứng từ không tồn tại/tenant khác trả null", async () => {
    expect(await withTenant(db.pool, tenantId, (c) =>
      getPrintData(c, tenantId, "Sales Invoice", "KHONG-CO"))).toBeNull();
    const t2 = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TP2') RETURNING id");
    const other = t2.rows[0]?.id ?? "";
    expect(await withTenant(db.pool, other, (c) =>
      getPrintData(c, other, "Sales Invoice", "SINV-2026-00001"))).toBeNull();
  });
});
