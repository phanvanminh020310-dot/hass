import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDatabase, type TestDatabase } from "./database.js";

describe("testkit database (Postgres thật)", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("kết nối được và chạy migration rỗng", async () => {
    const version = await db.pool.query<{ version: string }>("SELECT version()");
    expect(version.rows[0]?.version).toContain("PostgreSQL");
    await db.pool.query("CREATE TABLE IF NOT EXISTS _migration_probe (id int primary key)");
    await db.pool.query("INSERT INTO _migration_probe (id) VALUES (1) ON CONFLICT DO NOTHING");
    const rows = await db.pool.query<{ id: number }>("SELECT id FROM _migration_probe");
    expect(rows.rows).toEqual([{ id: 1 }]);
  });
});
