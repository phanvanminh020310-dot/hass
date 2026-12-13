import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelDocument,
  createDocument,
  deleteDocument,
  submitDocument,
} from "./lifecycle.js";
import { createLink } from "./links.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
function makeDef(name: string, prefix: string): DocTypeDef {
  return {
    name, module: "Kernel", isSubmittable: true,
    namingRule: { kind: "series", pattern: `${prefix}-{#####}` },
    titleField: "title", sortField: "title", searchFields: ["title"],
    fields: [{ fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true }],
    permissions: [perm], controller: "Controller",
  };
}
const orderDef = makeDef("Sales Order", "SO");
const noteDef = makeDef("Delivery Note", "DN");

describe("M1-T10 document_link", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Links') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("hủy chứng từ nguồn bị chặn LINKED_DOCUMENTS khi đích đã ghi sổ", async () => {
    const order = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, orderDef, { title: "Đơn 1" }, "user-1"));
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, orderDef, order.id));
    const note = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, noteDef, { title: "Giao 1" }, "user-1");
      await createLink(c, tenantId, {
        fromDoctype: "Sales Order", fromId: order.id,
        toDoctype: "Delivery Note", toId: doc.id, qty: "5",
      });
      return doc;
    });
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, noteDef, note.id));

    const err = await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, orderDef, order.id)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "LINKED_DOCUMENTS" });
    expect((err as Error).message).toContain(note.name);

    // Hủy chứng từ đích trước, sau đó hủy nguồn được.
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, noteDef, note.id));
    const cancelled = await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, orderDef, order.id));
    expect(cancelled.docstatus).toBe(2);
  });

  it("delete chỉ cho nháp và chặn khi có liên kết submitted", async () => {
    const draft = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, orderDef, { title: "Nháp xóa" }, "user-1"));
    await withTenant(db.pool, tenantId, (c) => deleteDocument(c, tenantId, orderDef, draft.id));
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, orderDef, { title: "Đã ghi sổ" }, "user-1"));
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, orderDef, submitted.id));
    await expect(
      withTenant(db.pool, tenantId, (c) => deleteDocument(c, tenantId, orderDef, submitted.id)),
    ).rejects.toMatchObject({ code: "DOCSTATUS_INVALID" });
  });
});
