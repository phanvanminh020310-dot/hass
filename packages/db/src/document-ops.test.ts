import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  copyDocument,
  mergeDocuments,
  renameDocument,
} from "./document-ops.js";
import { createDocument, getDocument } from "./lifecycle.js";
import { createLink } from "./links.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Ops Doc", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "OPS-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "secret", label: "Không chép", fieldtype: "Data", noCopy: true },
  ],
  permissions: [perm], controller: "OpsDocController",
};

describe("M1-X1 copy/rename/merge", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Ops') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("copy: tên mới theo series, bỏ noCopy, docstatus nháp", async () => {
    const src = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Gốc", secret: "x" }, "user-1"));
    const copy = await withTenant(db.pool, tenantId, (c) =>
      copyDocument(c, tenantId, def, src.id, "user-2"));
    expect(copy.name).not.toBe(src.name);
    expect(copy.docstatus).toBe(0);
    expect(copy.data["title"]).toBe("Gốc");
    expect(copy.data["secret"]).toBeUndefined();
    expect(copy.ownerId).toBe("user-2");
  });

  it("rename: đổi tên nháp, chặn trùng tên", async () => {
    const a = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "A" }, "user-1"));
    const b = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "B" }, "user-1"));
    const renamed = await withTenant(db.pool, tenantId, (c) =>
      renameDocument(c, tenantId, def, a.id, "OPS-DOI-TEN"));
    expect(renamed.name).toBe("OPS-DOI-TEN");
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        renameDocument(c, tenantId, def, b.id, "OPS-DOI-TEN")),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("merge: chuyển document_link sang bản đích, xóa bản nguồn nháp", async () => {
    const target = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Đích" }, "user-1"));
    const source = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Nguồn trùng" }, "user-1"));
    const other = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, def, { title: "Liên quan" }, "user-1");
      await createLink(c, tenantId, {
        fromDoctype: def.name, fromId: source.id, toDoctype: def.name, toId: doc.id,
      });
      return doc;
    });
    await withTenant(db.pool, tenantId, (c) =>
      mergeDocuments(c, tenantId, def, source.id, target.id));
    await expect(
      withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, source.id)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const links = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ from_id: string }>(
        "SELECT from_id FROM document_link WHERE tenant_id = $1 AND to_id = $2",
        [tenantId, other.id],
      );
      return r.rows;
    });
    expect(links[0]?.from_id).toBe(target.id);
  });
});
