import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { hashPassword } from "@hass/core";
import { migrate, withTenant } from "@hass/db";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import type { SpanRecord } from "./observability.js";

const run = promisify(execFile);
interface Envelope<T> { ok: boolean; data: T; error?: { code: string; message: string } }

describe("M10-T05 quan sát/vận hành", () => {
  let db: TestDatabase;
  let tenantId = "";
  let userId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TOBS') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    userId = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id, email, display_name, role, password_hash)
         VALUES ($1, 'obs@mau.local', 'Obs', 'System Manager', $2) RETURNING id`,
        [tenantId, hashPassword("hass-dev")]);
      return r.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("health sâu: DB + migration version; metrics có token; trace header + span export", async () => {
    const spans: SpanRecord[] = [];
    const app = buildApp({
      jwtSecret: "test-secret", pool: db.pool,
      observability: { enabled: true, exporter: "memory", sink: spans, metricsToken: "m-token" },
    });
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    const h = (health.json() as Envelope<{
      status: string; db: string; migrationVersion: string; migrationsApplied: number;
    }>).data;
    expect(h.status).toBe("ok");
    expect(h.db).toBe("ok");
    expect(h.migrationVersion).toMatch(/^\d{4}_.*\.sql$/);
    expect(h.migrationsApplied).toBeGreaterThan(40);
    expect(health.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);

    const noToken = await app.inject({ method: "GET", url: "/metrics" });
    expect(noToken.statusCode).toBe(401);
    const metrics = await app.inject({
      method: "GET", url: "/metrics", headers: { "x-metrics-token": "m-token" },
    });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain("hass_http_requests_total");
    expect(metrics.body).toContain('route="/health"');
    expect(metrics.body).toContain("hass_http_request_duration_ms");
    expect(spans.some((s) => s.name.includes("/health"))).toBe(true);
    await app.close();
  });

  it("audit đăng nhập: fail/success/reset/API key create+revoke vào audit_log", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    await app.inject({ method: "POST", url: "/auth/login",
      payload: { email: "obs@mau.local", password: "sai" } });
    const login = await app.inject({ method: "POST", url: "/auth/login",
      payload: { email: "obs@mau.local", password: "hass-dev" } });
    expect(login.statusCode).toBe(200);
    const { token } = (login.json() as Envelope<{ token: string }>).data;
    const headers = { authorization: `Bearer ${token}` };
    await app.inject({ method: "POST", url: "/auth/password-reset/request",
      payload: { email: "obs@mau.local" } });
    const key = await app.inject({ method: "POST", url: "/auth/api-keys", headers,
      payload: { name: "obs-key", scopes: ["read"] } });
    expect(key.statusCode).toBe(201);
    const keyId = (key.json() as Envelope<{ id: string }>).data.id;
    const revoked = await app.inject({
      method: "DELETE", url: `/auth/api-keys/${keyId}`, headers });
    expect(revoked.statusCode).toBe(200);

    const actions = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE tenant_id = $1 AND doctype = 'Auth'
         ORDER BY created_at, id`, [tenantId]);
      return r.rows.map((row) => row.action);
    });
    expect(actions).toContain("login_failed");
    expect(actions).toContain("login_success");
    expect(actions).toContain("password_reset_requested");
    expect(actions).toContain("api_key_created");
    expect(actions).toContain("api_key_revoked");
    expect(userId).toBeTruthy();
    await app.close();
  });

  it("backup → xóa dữ liệu → restore → đếm khớp (embedded PG thật)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hass-backup-"));
    const file = join(dir, "backup.json");
    const script = join(process.cwd(), "..", "..", "scripts", "backup-restore.sh");
    const env = { ...process.env, DATABASE_URL: db.connectionString };
    await run("bash", [script, "backup", file], { env });
    expect(existsSync(file)).toBe(true);
    const before = await db.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM app_user WHERE tenant_id = $1", [tenantId]);
    expect(Number(before.rows[0]?.n)).toBe(1);
    // Xóa dữ liệu thật (kể cả bảng FK tới user) rồi restore phải khôi phục đủ.
    for (const table of ["auth_refresh_token", "api_key", "auth_password_reset", "app_user"]) {
      await db.pool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    }
    const mid = await db.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM app_user WHERE tenant_id = $1", [tenantId]);
    expect(Number(mid.rows[0]?.n)).toBe(0);
    await run("bash", [script, "restore", file], { env });
    const after = await db.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM app_user WHERE tenant_id = $1", [tenantId]);
    expect(Number(after.rows[0]?.n)).toBe(1);
  }, 120_000);

  it("wrapper dùng pg_dump -Fc khi có binary (fake bin ghi lại tham số)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hass-fakepg-"));
    const marker = join(dir, "args.txt");
    const fake = join(dir, "pg_dump");
    writeFileSync(fake, `#!/usr/bin/env bash\necho "$@" > ${marker}\n# ghi file đích sau -f\nwhile [ $# -gt 0 ]; do if [ "$1" = "-f" ]; then echo dump > "$2"; fi; shift; done\n`);
    chmodSync(fake, 0o755);
    const script = join(process.cwd(), "..", "..", "scripts", "backup-restore.sh");
    await run("bash", [script, "backup", join(dir, "b.dump")], {
      env: { ...process.env, DATABASE_URL: "postgres://u:p@127.0.0.1:5432/hass",
        PG_DUMP_BIN: fake },
    });
    const args = readFileSync(marker, "utf8");
    expect(args).toContain("-Fc");
    expect(args).toContain("postgres://u:p@127.0.0.1:5432/hass");
  });
});
