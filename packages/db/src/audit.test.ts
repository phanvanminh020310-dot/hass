import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listAudit } from "./audit.js";
import { createDocument, saveDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Audited Doc", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AD-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "amount", label: "Số tiền", fieldtype: "Currency" },
  ],
  permissions: [perm], controller: "AuditedDocController",
};

describe("M1-T09 audit log", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Audit') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("sửa chứng từ sinh audit với diff đúng; submit cũng ghi audit", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Bản đầu", amount: "100.00" }, "user-1"));
    await withTenant(db.pool, tenantId, (c) =>
      saveDocument(c, tenantId, def, doc.id, { title: "Bản sửa" }, doc.version));
    await withTenant(db.pool, tenantId, (c) => submitDocument(c, tenantId, def, doc.id));

    const entries = await withTenant(db.pool, tenantId, (c) =>
      listAudit(c, tenantId, def.name, doc.id));
    expect(entries.map((e) => e.action)).toEqual(["create", "save", "submit"]);
    expect(entries[1]?.diff).toEqual({ title: { from: "Bản đầu", to: "Bản sửa" } });
    expect(entries[0]?.actorId).toBe("user-1");
  });

  it("UPDATE/DELETE audit_log bị DB từ chối (append-only)", async () => {
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        c.query("UPDATE audit_log SET action = 'x' WHERE tenant_id = $1", [tenantId])),
    ).rejects.toThrow();
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        c.query("DELETE FROM audit_log WHERE tenant_id = $1", [tenantId])),
    ).rejects.toThrow();
  });
});
