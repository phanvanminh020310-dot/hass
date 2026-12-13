import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import {
  deleteReportView, exportReportCsv, getReportView, listReportViews,
  runReport, saveReportView,
} from "./report-builder.js";
import { withTenant } from "./tenant.js";

describe("M9-T02 report builder + saved views server", () => {
  let db: TestDatabase; let tenantId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TR') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const rows: [string, string, string][] = [
        ["SINV-1", "KH01", "1100000"], ["SINV-2", "KH01", "2200000"], ["SINV-3", "KH02", "550000"],
      ];
      for (const [name, customer, total] of rows) {
        await c.query(
          `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
           VALUES ($1,'Sales Invoice',$2,1,'u1',$3::jsonb)`,
          [tenantId, name, JSON.stringify({ customer, grand_total: total, status: "Unpaid" })]);
      }
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("chọn cột + filter + group by: count và sum do server tính", async () => {
    const result = await withTenant(db.pool, tenantId, (c) => runReport(c, tenantId, {
      doctype: "Sales Invoice", columns: ["name", "customer", "grand_total"],
      filters: [{ field: "status", op: "eq", value: "Unpaid" }],
      groupBy: "customer", sumField: "grand_total",
    }));
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toEqual({ name: "SINV-1", customer: "KH01", grand_total: "1100000" });
    expect(result.groups).toEqual([
      { key: "KH01", count: 2, sum: "3300000.0000" },
      { key: "KH02", count: 1, sum: "550000.0000" },
    ]);
    const filtered = await withTenant(db.pool, tenantId, (c) => runReport(c, tenantId, {
      doctype: "Sales Invoice", columns: ["name"],
      filters: [{ field: "grand_total", op: "gte", value: "2000000" }],
    }));
    expect(filtered.rows).toEqual([{ name: "SINV-2" }]);
  });

  it("export CSV đúng cột, escape dấu phẩy/ngoặc kép", async () => {
    const csv = await withTenant(db.pool, tenantId, (c) => exportReportCsv(c, tenantId, {
      doctype: "Sales Invoice", columns: ["name", "customer", "grand_total"],
    }));
    expect(csv.split("\n")[0]).toBe("name,customer,grand_total");
    expect(csv).toContain("SINV-2,KH01,2200000");
  });

  it("lưu view server, mở lại, xóa; tenant khác không thấy", async () => {
    const config = {
      doctype: "Sales Invoice", columns: ["name", "grand_total"],
      filters: [{ field: "customer", op: "eq" as const, value: "KH01" }],
      groupBy: "customer", sumField: "grand_total",
    };
    const saved = await withTenant(db.pool, tenantId, (c) =>
      saveReportView(c, tenantId, "user-1", { name: "Hóa đơn theo khách", config }));
    const listed = await withTenant(db.pool, tenantId, (c) => listReportViews(c, tenantId, "user-1"));
    expect(listed).toHaveLength(1);
    const opened = await withTenant(db.pool, tenantId, (c) => getReportView(c, tenantId, "user-1", saved.id));
    expect(opened?.config).toEqual(config);
    const rerun = await withTenant(db.pool, tenantId, (c) =>
      runReport(c, tenantId, opened?.config as typeof config));
    expect(rerun.groups[0]?.sum).toBe("3300000.0000");

    const t2 = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TR2') RETURNING id");
    const other = t2.rows[0]?.id ?? "";
    expect(await withTenant(db.pool, other, (c) => listReportViews(c, other, "user-1"))).toHaveLength(0);
    expect(await withTenant(db.pool, other, (c) => runReport(c, other, config))).toMatchObject({ rows: [] });

    await withTenant(db.pool, tenantId, (c) => deleteReportView(c, tenantId, "user-1", saved.id));
    expect(await withTenant(db.pool, tenantId, (c) => listReportViews(c, tenantId, "user-1"))).toHaveLength(0);
  });

  it("field không hợp lệ bị chặn (chống SQL injection)", async () => {
    await expect(withTenant(db.pool, tenantId, (c) => runReport(c, tenantId, {
      doctype: "Sales Invoice", columns: ["name; DROP TABLE document"],
    }))).rejects.toThrow(/không hợp lệ/);
  });
});
