import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  amendDocument,
  cancelDocument,
  createDocument,
  registerHooks,
  saveDocument,
  submitDocument,
  updateSubmittedFields,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};

const def: DocTypeDef = {
  name: "Test Voucher",
  module: "Kernel",
  isSubmittable: true,
  namingRule: { kind: "series", pattern: "TV-{#####}" },
  titleField: "title",
  sortField: "title",
  searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "note", label: "Ghi chú", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "secret", label: "Không sao chép", fieldtype: "Data", noCopy: true },
  ],
  permissions: [perm],
  controller: "TestVoucherController",
};

describe("M1-T04 lifecycle engine", () => {
  let db: TestDatabase;
  let tenantId = "";
  const hookLog: string[] = [];

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Lifecycle') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
    registerHooks("Test Voucher", {
      beforeValidate: () => { hookLog.push("before_validate"); },
      validate: () => { hookLog.push("validate"); },
      beforeSave: () => { hookLog.push("before_save"); },
      onUpdate: () => { hookLog.push("on_update"); },
      beforeSubmit: () => { hookLog.push("before_submit"); },
      onSubmit: () => { hookLog.push("on_submit"); },
      beforeCancel: () => { hookLog.push("before_cancel"); },
      onCancel: () => { hookLog.push("on_cancel"); },
    });
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("thứ tự hook save/submit/cancel đúng §4.2", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Chứng từ 1", secret: "x" }, "user-1"),
    );
    expect(doc.name).toBe("TV-00001");
    expect(doc.docstatus).toBe(0);
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, def, doc.id));
    expect(hookLog).toEqual([
      "before_validate", "validate", "before_save", "on_update",
      "validate", "before_submit", "on_submit",
      "before_cancel", "on_cancel",
    ]);
  });

  it("amend từ bản đã hủy: tên -1, -2, bỏ field noCopy, amended_from đúng", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Chứng từ 2", secret: "không chép" }, "user-1"),
    );
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, def, doc.id));
    const amend1 = await withTenant(db.pool, tenantId, (c) =>
      amendDocument(c, tenantId, def, doc.id, "user-1"),
    );
    expect(amend1.name).toBe(`${doc.name}-1`);
    expect(amend1.docstatus).toBe(0);
    expect(amend1.amendedFrom).toBe(doc.name);
    expect(amend1.data["secret"]).toBeUndefined();
    expect(amend1.data["title"]).toBe("Chứng từ 2");

    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, amend1.id));
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, def, amend1.id));
    const amend2 = await withTenant(db.pool, tenantId, (c) =>
      amendDocument(c, tenantId, def, amend1.id, "user-1"),
    );
    expect(amend2.name).toBe(`${doc.name}-2`);
  });

  it("sửa khi docstatus=1 bị chặn trừ allowOnSubmit", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Chứng từ 3" }, "user-1"),
    );
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        saveDocument(c, tenantId, def, doc.id, { title: "Đổi tiêu đề" }, doc.version + 1),
      ),
    ).rejects.toMatchObject({ code: "DOCSTATUS_INVALID" });
    const updated = await withTenant(db.pool, tenantId, (c) =>
      updateSubmittedFields(c, tenantId, def, doc.id, { note: "ghi chú sau ghi sổ" }),
    );
    expect(updated.data["note"]).toBe("ghi chú sau ghi sổ");
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        updateSubmittedFields(c, tenantId, def, doc.id, { title: "không được" }),
      ),
    ).rejects.toMatchObject({ code: "DOCSTATUS_INVALID" });
  });
});
