import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addAttachment,
  addComment,
  assignDocument,
  documentCollabSummary,
  listComments,
  shareDocument,
  tagDocument,
} from "./collab.js";
import { createDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Collab Doc", module: "Kernel", isSubmittable: false,
  namingRule: { kind: "series", pattern: "COL-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [{ fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true }],
  permissions: [perm], controller: "CollabDocController",
};

describe("M1-X2 comment/assign/share/tag/attachment", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Collab') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("CRUD cộng tác + tóm tắt đúng, cách ly tenant", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Hồ sơ" }, "user-1"));
    const ref = { doctype: def.name, documentId: doc.id };
    await withTenant(db.pool, tenantId, async (c) => {
      await addComment(c, tenantId, ref, "user-1", "Đã kiểm tra");
      await assignDocument(c, tenantId, ref, "user-2", "user-1");
      await shareDocument(c, tenantId, ref, "user-3", false);
      await tagDocument(c, tenantId, ref, "quan-trong");
      await tagDocument(c, tenantId, ref, "quan-trong");
      await addAttachment(c, tenantId, ref, {
        fileName: "hoa-don.pdf", contentType: "application/pdf",
        sizeBytes: 12345, storageKey: "tenants/x/hoa-don.pdf", uploadedBy: "user-1",
      });
    });
    const summary = await withTenant(db.pool, tenantId, (c) =>
      documentCollabSummary(c, tenantId, ref));
    expect(summary).toEqual({
      comments: 1, assignees: ["user-2"], shares: ["user-3"],
      tags: ["quan-trong"], attachments: 1,
    });
    const comments = await withTenant(db.pool, tenantId, (c) =>
      listComments(c, tenantId, ref));
    expect(comments[0]?.body).toBe("Đã kiểm tra");
  });
});
