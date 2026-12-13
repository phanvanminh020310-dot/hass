import type { WorkflowDef } from "@hass/core";
import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import { applyWorkflowTransition, listInbox } from "./workflow.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Purchase Order", module: "Buying", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PO-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [{ fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true }],
  permissions: [perm], controller: "PurchaseOrderController",
};

const workflow: WorkflowDef = {
  name: "PO Approval",
  doctype: "Purchase Order",
  initialState: "Nháp",
  states: ["Nháp", "Chờ duyệt", "Đã duyệt", "Từ chối"],
  transitions: [
    { from: "Nháp", to: "Chờ duyệt", action: "Gửi duyệt", roles: ["Buyer"] },
    { from: "Chờ duyệt", to: "Đã duyệt", action: "Duyệt", roles: ["Manager"], forbidSelfApproval: true },
    { from: "Chờ duyệt", to: "Từ chối", action: "Từ chối", roles: ["Manager"] },
  ],
};

describe("M1-T13 workflow", () => {
  let db: TestDatabase;
  let tenantId = "";
  let docId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Workflow') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "PO lớn" }, "buyer-1"));
    docId = doc.id;
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("chuyển trạng thái hợp lệ sinh task inbox cho role duyệt", async () => {
    const state = await withTenant(db.pool, tenantId, (c) =>
      applyWorkflowTransition(c, tenantId, workflow, docId, "Gửi duyệt",
        { id: "buyer-1", roles: ["Buyer"] }));
    expect(state).toBe("Chờ duyệt");
    const inbox = await withTenant(db.pool, tenantId, (c) =>
      listInbox(c, tenantId, ["Manager"]));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.documentName).toBe("PO-00001");
  });

  it("chuyển không hợp lệ và sai role bị chặn", async () => {
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        applyWorkflowTransition(c, tenantId, workflow, docId, "Gửi duyệt",
          { id: "buyer-1", roles: ["Buyer"] })),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        applyWorkflowTransition(c, tenantId, workflow, docId, "Duyệt",
          { id: "buyer-2", roles: ["Buyer"] })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("tự duyệt bị chặn khi cấu hình forbidSelfApproval", async () => {
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        applyWorkflowTransition(c, tenantId, workflow, docId, "Duyệt",
          { id: "buyer-1", roles: ["Manager"] })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const state = await withTenant(db.pool, tenantId, (c) =>
      applyWorkflowTransition(c, tenantId, workflow, docId, "Duyệt",
        { id: "manager-1", roles: ["Manager"] }));
    expect(state).toBe("Đã duyệt");
    const inbox = await withTenant(db.pool, tenantId, (c) =>
      listInbox(c, tenantId, ["Manager"]));
    expect(inbox).toHaveLength(0);
  });
});
