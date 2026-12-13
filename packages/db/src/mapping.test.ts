import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncChildren } from "./child.js";
import {
  assertMappingAllowance, setTradingSetting, syncMappingAfterTransition,
  updateSourceProgress,
} from "./links.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M7-T01 document mapper + status updater (§4.10)", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let soId = ""; let soLineId = "";

  async function makeDoc(doctype: string, name: string, docstatus: number,
    data: Record<string, unknown>, lines: Record<string, unknown>[]) {
    return withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [tenantId, doctype, name, docstatus, userId, JSON.stringify(data)]);
      const id = r.rows[0]?.id ?? "";
      const children = await syncChildren(c, tenantId, id, "items",
        lines.map((data) => ({ data })));
      return { id, lineIds: children.map((x) => x.id) };
    });
  }
  const soData = () => withTenant(db.pool, tenantId, async (c) => {
    const r = await c.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM document WHERE tenant_id=$1 AND id=$2", [tenantId, soId]);
    return r.rows[0]?.data ?? {};
  });

  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    userId = await withTenant(db.pool, tenantId, async (c) => {
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      return u.rows[0]?.id ?? "";
    });
    const so = await makeDoc("Sales Order", "SO-TEST-1", 1,
      { company: "Công ty A", customer: "ABC", status: "Chờ giao và xuất hóa đơn" },
      [{ item_code: "SP-001", qty: "100", rate: "1000", amount: "100000" }]);
    soId = so.id; soLineId = so.lineIds[0] ?? "";
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("DN giao 40 → per_delivered 40; SI qua DN bill 40 → per_billed SO 40", async () => {
    const dn = await makeDoc("Delivery Note", "DN-TEST-1", 1,
      { company: "Công ty A", customer: "ABC" },
      [{ item_code: "SP-001", qty: "40", source_doctype: "Sales Order",
         source_id: soId, source_line_id: soLineId,
         sales_order_id: soId, sales_order_line_id: soLineId }]);
    await withTenant(db.pool, tenantId, (c) =>
      syncMappingAfterTransition(c, tenantId, { id: dn.id, doctype: "Delivery Note" }));
    expect(await soData()).toMatchObject({
      per_delivered: "40", per_billed: "0", status: "Chờ giao và xuất hóa đơn" });

    const si = await makeDoc("Sales Invoice", "SINV-TEST-1", 1,
      { company: "Công ty A", customer: "ABC" },
      [{ item_code: "SP-001", qty: "40", rate: "1000", amount: "40000",
         source_doctype: "Delivery Note", source_id: dn.id,
         source_line_id: dn.lineIds[0],
         sales_order_id: soId, sales_order_line_id: soLineId }]);
    await withTenant(db.pool, tenantId, (c) =>
      syncMappingAfterTransition(c, tenantId, { id: si.id, doctype: "Sales Invoice" }));
    expect(await soData()).toMatchObject({ per_delivered: "40", per_billed: "40" });
    const dnData = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM document WHERE tenant_id=$1 AND id=$2", [tenantId, dn.id]);
      return r.rows[0]?.data ?? {};
    });
    expect(dnData).toMatchObject({ per_billed: "100", status: "Đã xuất hóa đơn" });
    // document_link ghi đúng chuỗi.
    const links = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM document_link WHERE tenant_id=$1", [tenantId]);
      return r.rows[0]?.n;
    });
    expect(links).toBe("2");
  });

  it("vượt allowance bị chặn; cấu hình allowance 10% cho qua tới 110", async () => {
    const dn2 = await makeDoc("Delivery Note", "DN-TEST-2", 0,
      { company: "Công ty A", customer: "ABC" },
      [{ item_code: "SP-001", qty: "61", source_doctype: "Sales Order",
         source_id: soId, source_line_id: soLineId }]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      assertMappingAllowance(c, tenantId, { id: dn2.id, doctype: "Delivery Note" }),
    )).rejects.toThrowError(/vượt/);
    await withTenant(db.pool, tenantId, (c) =>
      setTradingSetting(c, tenantId, { overDeliveryAllowancePercent: "10" }));
    // 40 đã giao + 61 = 101 ≤ 110: qua.
    await withTenant(db.pool, tenantId, (c) =>
      assertMappingAllowance(c, tenantId, { id: dn2.id, doctype: "Delivery Note" }));
    const dn3 = await makeDoc("Delivery Note", "DN-TEST-3", 0,
      { company: "Công ty A", customer: "ABC" },
      [{ item_code: "SP-001", qty: "71", source_doctype: "Sales Order",
         source_id: soId, source_line_id: soLineId }]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      assertMappingAllowance(c, tenantId, { id: dn3.id, doctype: "Delivery Note" }),
    )).rejects.toThrowError(/vượt/);
  });

  it("cancel DN cập nhật ngược per_delivered về 0", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `UPDATE document SET docstatus=2 WHERE tenant_id=$1
         AND doctype='Delivery Note' AND name='DN-TEST-1'`, [tenantId]);
      await updateSourceProgress(c, tenantId, soId);
    });
    expect(await soData()).toMatchObject({ per_delivered: "0", per_billed: "40" });
  });
});
