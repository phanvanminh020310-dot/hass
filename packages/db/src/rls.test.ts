import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("RLS đa tenant", () => {
  let db: TestDatabase;
  let tenantA = "";
  let tenantB = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const a = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant A') RETURNING id",
    );
    const b = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant B') RETURNING id",
    );
    tenantA = a.rows[0]?.id ?? "";
    tenantB = b.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantA, async (client) => {
      await client.query("INSERT INTO company (tenant_id, name, abbr) VALUES ($1, 'Công ty A', 'CTA')", [tenantA]);
    });
    await withTenant(db.pool, tenantB, async (client) => {
      await client.query("INSERT INTO company (tenant_id, name, abbr) VALUES ($1, 'Công ty B', 'CTB')", [tenantB]);
    });
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("tenant A không thấy dữ liệu tenant B", async () => {
    const names = await withTenant(db.pool, tenantA, async (client) => {
      const r = await client.query<{ name: string }>("SELECT name FROM company ORDER BY name");
      return r.rows.map((row) => row.name);
    });
    expect(names).toEqual(["Công ty A"]);
  });

  it("không set tenant thì không thấy bản ghi nào", async () => {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hass_app");
      const r = await client.query("SELECT id FROM company");
      expect(r.rows).toEqual([]);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("ghi chéo tenant bị RLS chặn", async () => {
    await expect(
      withTenant(db.pool, tenantA, async (client) => {
        await client.query("INSERT INTO company (tenant_id, name, abbr) VALUES ($1, 'Xâm nhập', 'XN')", [tenantB]);
      }),
    ).rejects.toThrow();
  });
});
