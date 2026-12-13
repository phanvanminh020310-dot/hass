import type { PermissionDef, RolePermission } from "@hass/core";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { globalSearch, type SearchDocType } from "./search.js";
import { withTenant } from "./tenant.js";

function perm(role: string, over: Partial<RolePermission> = {}): RolePermission {
  return {
    role, permlevel: 0, read: true, write: true, create: true, delete: false,
    submit: false, cancel: false, amend: false, report: true, export: false,
    print: false, share: false, ifOwner: false, ...over,
  };
}

const doctypes: SearchDocType[] = [
  {
    name: "Task", isSubmittable: true, titleField: "title",
    fields: [{ fieldname: "title", fieldtype: "Data" }, { fieldname: "site", fieldtype: "Link" }],
    permissions: [perm("System Manager"), perm("Sales User")],
  } satisfies PermissionDef & SearchDocType,
  {
    name: "Secret Doc", isSubmittable: false, titleField: "title",
    fields: [{ fieldname: "title", fieldtype: "Data" }],
    permissions: [perm("System Manager")],
  },
  {
    name: "Own Doc", isSubmittable: false, titleField: "title",
    fields: [{ fieldname: "title", fieldtype: "Data" }],
    permissions: [perm("Sales User", { ifOwner: true })],
  },
];

describe("M10-T03 global search theo tenant + quyền", () => {
  let db: TestDatabase;
  let tenantId = "";
  let otherTenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    for (const name of ["TSEARCH-A", "TSEARCH-B"]) {
      const t = await db.pool.query<{ id: string }>(
        "INSERT INTO tenant (name) VALUES ($1) RETURNING id", [name]);
      if (name.endsWith("A")) tenantId = t.rows[0]?.id ?? "";
      else otherTenantId = t.rows[0]?.id ?? "";
    }
    const insert = async (tenant: string, doctype: string, name: string,
      owner: string, data: Record<string, unknown>) => {
      await withTenant(db.pool, tenant, (c) => c.query(
        `INSERT INTO document (tenant_id, doctype, name, owner_id, data)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant, doctype, name, owner, JSON.stringify(data)]));
    };
    // Được phép thấy: Task site Hà Nội.
    await insert(tenantId, "Task", "TASK-0001", "user-sales",
      { title: "Hóa đơn bán tháng 12", site: "Chi nhánh Hà Nội" });
    // Ngoài User Permission (site khác).
    await insert(tenantId, "Task", "TASK-0002", "user-sales",
      { title: "Hóa đơn chi nhánh khác", site: "Chi nhánh TP. Hồ Chí Minh" });
    // DocType không có quyền read.
    await insert(tenantId, "Secret Doc", "SEC-0001", "admin",
      { title: "Hóa đơn bí mật" });
    // ifOwner của người khác / của chính mình.
    await insert(tenantId, "Own Doc", "OWN-0001", "nguoi-khac",
      { title: "Hóa đơn của người khác" });
    await insert(tenantId, "Own Doc", "OWN-0002", "user-sales",
      { title: "Hóa đơn của tôi" });
    // Tenant khác.
    await insert(otherTenantId, "Task", "TASK-9999", "user-sales",
      { title: "Hóa đơn tenant khác", site: "Chi nhánh Hà Nội" });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("tìm không dấu khớp có dấu, không lộ bản ghi ngoài quyền", async () => {
    const results = await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, {
        id: "user-sales", roles: ["Sales User"],
        userPermissions: [{ fieldname: "site", allowedValues: ["Chi nhánh Hà Nội"] }],
      }, doctypes, "hoa don"));
    const names = results.map((r) => r.name).sort();
    expect(names).toEqual(["OWN-0002", "TASK-0001"]);
    expect(results.find((r) => r.name === "TASK-0001")?.title)
      .toBe("Hóa đơn bán tháng 12");
  });

  it("System Manager thấy cả DocType bí mật nhưng vẫn trong tenant", async () => {
    const results = await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, {
        id: "admin", roles: ["System Manager"], userPermissions: [],
      }, doctypes, "hóa đơn"));
    const names = results.map((r) => r.name);
    expect(names).toContain("SEC-0001");
    expect(names).toContain("TASK-0002");
    expect(names).not.toContain("TASK-9999");
    // Own Doc chỉ cấp Sales User ifOwner → System Manager không thấy.
    expect(names).not.toContain("OWN-0002");
  });

  it("cập nhật chứng từ thì chỉ mục tìm kiếm cập nhật theo (trigger)", async () => {
    await withTenant(db.pool, tenantId, (c) => c.query(
      `UPDATE document SET data = '{"title":"Phiếu thu tiền mặt","site":"Chi nhánh Hà Nội"}'
       WHERE tenant_id = $1 AND name = 'TASK-0001'`, [tenantId]));
    const user = {
      id: "user-sales", roles: ["Sales User"],
      userPermissions: [{ fieldname: "site", allowedValues: ["Chi nhánh Hà Nội"] }],
    };
    const found = await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, user, doctypes, "phieu thu"));
    expect(found.map((r) => r.name)).toContain("TASK-0001");
    const stale = await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, user, doctypes, "hoa don ban thang"));
    expect(stale.map((r) => r.name)).not.toContain("TASK-0001");
  });

  it("truy vấn rỗng/ngắn trả rỗng, không lỗi", async () => {
    const user = { id: "admin", roles: ["System Manager"], userPermissions: [] };
    expect(await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, user, doctypes, "  "))).toEqual([]);
    expect(await withTenant(db.pool, tenantId, (c) =>
      globalSearch(c, tenantId, user, doctypes, "xyz-khong-co"))).toEqual([]);
  });
});
