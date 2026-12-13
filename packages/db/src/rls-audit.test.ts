import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";

/**
 * M10-T08 rà RLS tự động: mọi bảng nghiệp vụ có tenant_id phải bật + force
 * RLS và có policy. Bảng hệ thống không có tenant_id (tenant, _migrations)
 * là ngoại lệ có chủ đích, liệt kê rõ.
 */
describe("M10-T08 rà RLS mọi bảng", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("không bảng tenant nào thiếu RLS/policy", async () => {
    const r = await db.pool.query<{
      table_name: string; has_tenant: boolean; rls: boolean;
      force_rls: boolean; policies: string;
    }>(
      `SELECT c.relname AS table_name,
         EXISTS (SELECT 1 FROM information_schema.columns col
           WHERE col.table_schema = 'public' AND col.table_name = c.relname
             AND col.column_name = 'tenant_id') AS has_tenant,
         c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
         (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         AND NOT c.relispartition
       ORDER BY c.relname`);
    expect(r.rows.length).toBeGreaterThan(50);
    const missing = r.rows.filter((row) =>
      row.has_tenant && (!row.rls || !row.force_rls || Number(row.policies) === 0));
    expect(missing).toEqual([]);
    const noTenant = r.rows.filter((row) => !row.has_tenant)
      .map((row) => row.table_name).sort();
    // Ngoại lệ hệ thống: bảng tenant gốc + sổ migration, không chứa dữ liệu tenant.
    expect(noTenant).toEqual(["_migrations", "tenant"]);
  });

  it("partition con của gl_entry cũng có RLS/policy", async () => {
    const r = await db.pool.query<{ relname: string; rls: boolean; policies: string }>(
      `SELECT c.relname, c.relrowsecurity AS rls,
         (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relispartition AND c.relkind = 'r'`);
    expect(r.rows.length).toBeGreaterThan(0);
    const missing = r.rows.filter((row) => !row.rls || Number(row.policies) === 0);
    expect(missing).toEqual([]);
  });
});
