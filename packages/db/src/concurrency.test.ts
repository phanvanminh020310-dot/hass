import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimIdempotency, completeIdempotency } from "./idempotency.js";
import { createDocument, saveDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Concurrent Doc", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "CD-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [{ fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true }],
  permissions: [perm], controller: "ConcurrentDocController",
};

describe("M1-T05 optimistic lock + idempotency", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Concurrency') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("2 PATCH đồng thời cùng version: 1 thành công, 1 CONFLICT", async () => {
    const doc = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { title: "Gốc" }, "user-1"),
    );
    const results = await Promise.allSettled([
      withTenant(db.pool, tenantId, (c) =>
        saveDocument(c, tenantId, def, doc.id, { title: "A" }, doc.version)),
      withTenant(db.pool, tenantId, (c) =>
        saveDocument(c, tenantId, def, doc.id, { title: "B" }, doc.version)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const reason = (failed[0] as PromiseRejectedResult).reason as { code?: string };
    expect(reason.code).toBe("CONFLICT");
  });

  it("idempotency: claim lần hai trả kết quả đã lưu, không chạy lại", async () => {
    const first = await withTenant(db.pool, tenantId, (c) =>
      claimIdempotency(c, tenantId, "key-1"));
    expect(first.state).toBe("claimed");
    await withTenant(db.pool, tenantId, (c) =>
      completeIdempotency(c, tenantId, "key-1", { ok: true, data: { name: "CD-00001" } }));
    const second = await withTenant(db.pool, tenantId, (c) =>
      claimIdempotency(c, tenantId, "key-1"));
    expect(second.state).toBe("completed");
    if (second.state === "completed") {
      expect(second.response).toEqual({ ok: true, data: { name: "CD-00001" } });
    }
  });
});
