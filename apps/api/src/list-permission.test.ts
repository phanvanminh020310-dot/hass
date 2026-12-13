import { createDocument, migrate, withTenant } from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

const perm = {
  role: "Stock User", permlevel: 0, read: true, write: true, create: true,
  delete: false, submit: true, cancel: false, amend: false, report: true,
  export: false, print: true, share: false, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Stock Entry", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "STE-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "site", label: "Chi nhánh", fieldtype: "Link", options: "Site", inStandardFilter: true },
  ],
  permissions: [perm], controller: "StockEntryController",
};

describe("M1-T08 User Permission qua API list", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant API') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      await createDocument(c, tenantId, def, { title: "Kho A", site: "SITE-A" }, "user-1");
      await createDocument(c, tenantId, def, { title: "Kho B", site: "SITE-B" }, "user-1");
      await createDocument(c, tenantId, def, { title: "Chung", site: null }, "user-1");
    });
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("user giới hạn site A không thấy bản ghi site B, vẫn thấy bản ghi NULL", async () => {
    const app = buildApp({
      jwtSecret: "test-secret",
      pool: db.pool,
      doctypes: [def],
    });
    const jwt = await new SignJWT({
      tenant_id: tenantId,
      role: "Stock User",
      roles: ["Stock User"],
      user_permissions: [{ fieldname: "site", allowedValues: ["SITE-A"] }],
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("test-secret"));
    const res = await app.inject({
      method: "GET",
      url: "/api/Stock%20Entry",
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      data: { name: string; data: { title: string }; permissions: Record<string, boolean> }[];
      meta: { permissions: { can_create: boolean } };
    };
    expect(body.ok).toBe(true);
    expect(body.data.map((d) => d.data.title).sort()).toEqual(["Chung", "Kho A"]);
    expect(body.data[0]?.permissions["can_read"]).toBe(true);
    expect(body.meta.permissions.can_create).toBe(true);
    await app.close();
  });
});
