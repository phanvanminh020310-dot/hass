import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  customFieldIndexName,
  defineCustomField,
  queryByCustomField,
  setCustomValues,
} from "./custom-field.js";
import { createDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Customer", module: "Selling", isSubmittable: false,
  namingRule: { kind: "field", field: "customer_name" },
  titleField: "customer_name", sortField: "customer_name", searchFields: ["customer_name"],
  fields: [{ fieldname: "customer_name", label: "Tên", fieldtype: "Data", reqd: true }],
  permissions: [perm], controller: "CustomerController",
};

describe("M1-T14 custom field JSONB", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Custom') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("thêm field tùy biến searchable, lọc theo nó dùng index biểu thức", async () => {
    await defineCustomField(db.pool, "Customer", "segment", { searchable: true });
    const a = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { customer_name: "Khách A" }, "user-1"));
    const b = await withTenant(db.pool, tenantId, (c) =>
      createDocument(c, tenantId, def, { customer_name: "Khách B" }, "user-1"));
    await withTenant(db.pool, tenantId, async (c) => {
      await setCustomValues(c, tenantId, a.id, { segment: "VIP" });
      await setCustomValues(c, tenantId, b.id, { segment: "Thường" });
    });

    const vip = await withTenant(db.pool, tenantId, (c) =>
      queryByCustomField(c, tenantId, "Customer", "segment", "VIP"));
    expect(vip.map((d) => d.name)).toEqual(["Khách A"]);

    const explain = await withTenant(db.pool, tenantId, async (c) => {
      await c.query("SET LOCAL enable_seqscan = off");
      const r = await c.query<{ "QUERY PLAN": string }>(
        `EXPLAIN SELECT id FROM document
         WHERE tenant_id = $1 AND doctype = 'Customer' AND custom->>'segment' = 'VIP'`,
        [tenantId],
      );
      return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(explain).toContain(customFieldIndexName("Customer", "segment"));
  });
});
