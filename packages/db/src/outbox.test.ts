import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { emitOutbox, processOutboxOnce } from "./outbox.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Outbox Doc", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "OB-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [{ fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true }],
  permissions: [perm], controller: "OutboxDocController",
};

describe("M1-T12 outbox", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Outbox') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("event ghi cùng transaction; rollback thì không có event", async () => {
    await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Có event" }, "user-1"));
    await expect(
      withTenant(db.pool, tenantId, async (c) => {
        await emitOutbox(c, tenantId, "test.rollback", { x: 1 });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const rows = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ event_type: string }>(
        "SELECT event_type FROM outbox WHERE tenant_id = $1 ORDER BY created_at", [tenantId]);
      return r.rows.map((row) => row.event_type);
    });
    expect(rows).toContain("document.saved");
    expect(rows).not.toContain("test.rollback");
  });

  it("worker xử lý at-least-once nhưng hiệu quả idempotent", async () => {
    const handled: string[] = [];
    const handler = async (event: { id: string; eventType: string }): Promise<void> => {
      if (!handled.includes(event.id)) handled.push(event.id);
    };
    const first = await processOutboxOnce(db.pool, handler);
    const second = await processOutboxOnce(db.pool, handler);
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(0);
    expect(new Set(handled).size).toBe(handled.length);
  });
});
