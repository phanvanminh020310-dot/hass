import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryDocuments } from "./list-query.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M1-T11 list query engine", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant List') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `INSERT INTO document (tenant_id, doctype, name, owner_id, data)
         SELECT $1, 'Bulk Doc', 'BULK-' || lpad(g::text, 6, '0'), 'user-1',
                jsonb_build_object('title', 'Mặt hàng ' || g, 'site', CASE WHEN g % 2 = 0 THEN 'SITE-A' ELSE 'SITE-B' END, 'qty', g)
         FROM generate_series(1, 100000) AS g`,
        [tenantId],
      );
    });
    await db.pool.query("ANALYZE document");
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("filter AND + sort + keyset pagination không trùng/mất dòng", async () => {
    const page1 = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", {
        filters: [{ field: "site", op: "eq", value: "SITE-A" }],
        sort: { field: "name", direction: "asc" },
        limit: 10,
      }));
    expect(page1.rows).toHaveLength(10);
    expect(page1.rows[0]?.name).toBe("BULK-000002");
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", {
        filters: [{ field: "site", op: "eq", value: "SITE-A" }],
        sort: { field: "name", direction: "asc" },
        limit: 10,
        ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
      }));
    expect(page2.rows[0]?.name).toBe("BULK-000022");
    const names = new Set([...page1.rows, ...page2.rows].map((r) => r.name));
    expect(names.size).toBe(20);
  });

  it("filter OR + search trigram + điều kiện quyền", async () => {
    const result = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", {
        filters: [
          { field: "name", op: "eq", value: "BULK-000001" },
          { field: "name", op: "eq", value: "BULK-000003" },
        ],
        filterLogic: "OR",
        userPermissions: [{ fieldname: "site", allowedValues: ["SITE-B"] }],
        limit: 10,
      }));
    expect(result.rows.map((r) => r.name)).toEqual(["BULK-000001", "BULK-000003"]);

    const searched = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", { search: "BULK-099999", limit: 5 }));
    expect(searched.rows.map((r) => r.name)).toEqual(["BULK-099999"]);
  });

  it("100k bản ghi: trả trang < 100ms (sau warm-up)", async () => {
    await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", { limit: 20 }));
    const start = performance.now();
    const page = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Bulk Doc", {
        filters: [{ field: "site", op: "eq", value: "SITE-A" }],
        limit: 20,
      }));
    const elapsed = performance.now() - start;
    expect(page.rows).toHaveLength(20);
    expect(elapsed).toBeLessThan(100);
  });
});
