import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { seedDev } from "../seed/dev.js";

describe("seed dev", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("tạo 1 tenant, 2 company, 3 site, user theo vai trò; chạy lại idempotent", async () => {
    await seedDev(db.pool);
    await seedDev(db.pool);
    const counts = await db.pool.query<{ t: string; c: string; s: string; u: string }>(
      `SELECT (SELECT count(*) FROM tenant) AS t,
              (SELECT count(*) FROM company) AS c,
              (SELECT count(*) FROM site) AS s,
              (SELECT count(*) FROM app_user) AS u`,
    );
    expect(counts.rows[0]).toEqual({ t: "1", c: "2", s: "3", u: "4" });
    const roles = await db.pool.query<{ role: string }>(
      "SELECT role FROM app_user ORDER BY role",
    );
    expect(roles.rows.map((r) => r.role)).toEqual([
      "Accountant",
      "Sales User",
      "Stock User",
      "System Manager",
    ]);
  });
});
