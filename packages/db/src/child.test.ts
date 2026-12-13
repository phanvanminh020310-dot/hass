import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listChildren, syncChildren } from "./child.js";
import { createDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Parent Doc", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PD-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "items", label: "Dòng", fieldtype: "Table", options: "Child Row" },
  ],
  permissions: [perm], controller: "ParentDocController",
};

describe("M1-T06 child table persistence", () => {
  let db: TestDatabase;
  let tenantId = "";
  let parentId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Child') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Cha" }, "user-1"));
    parentId = doc.id;
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("thêm/sửa/xóa/đổi thứ tự dòng giữ id", async () => {
    const first = await withTenant(db.pool, tenantId, (c) =>
      syncChildren(c, tenantId, parentId, "items", [
        { data: { item: "A", qty: "1" } },
        { data: { item: "B", qty: "2" } },
        { data: { item: "C", qty: "3" } },
      ]));
    expect(first.map((r) => r.idx)).toEqual([1, 2, 3]);
    const [a, b, cRow] = first as [typeof first[0], typeof first[0], typeof first[0]];

    // Đổi thứ tự C lên đầu, sửa qty của A, xóa B, thêm D.
    const second = await withTenant(db.pool, tenantId, (c) =>
      syncChildren(c, tenantId, parentId, "items", [
        { id: cRow.id, data: { item: "C", qty: "3" } },
        { id: a.id, data: { item: "A", qty: "10" } },
        { data: { item: "D", qty: "4" } },
      ]));
    expect(second.map((r) => r.data["item"])).toEqual(["C", "A", "D"]);
    expect(second[0]?.id).toBe(cRow.id);
    expect(second[1]?.id).toBe(a.id);
    expect(second[1]?.data["qty"]).toBe("10");
    expect(second.map((r) => r.idx)).toEqual([1, 2, 3]);
    expect(second.some((r) => r.id === b.id)).toBe(false);

    const listed = await withTenant(db.pool, tenantId, (c) =>
      listChildren(c, tenantId, parentId, "items"));
    expect(listed.map((r) => r.id)).toEqual(second.map((r) => r.id));
  });
});
