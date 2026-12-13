import { hashPassword, totpCode } from "@hass/core";
import { migrate, withTenant } from "@hass/db";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

interface Envelope<T> { ok: boolean; data: T; error?: { code: string; message: string } }

describe("M10-T01 API auth", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TAUTH-API') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, (c) => c.query(
      `INSERT INTO app_user (tenant_id, email, display_name, role, password_hash)
       VALUES ($1, 'admin@api.local', 'Admin', 'System Manager', $2)`,
      [tenantId, hashPassword("hass-dev")]));
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("login → refresh rotation → token cũ bị thu hồi; sai mật khẩu 401", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const bad = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "sai" },
    });
    expect(bad.statusCode).toBe(401);

    const login = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "hass-dev" },
    });
    expect(login.statusCode).toBe(200);
    const data = (login.json() as Envelope<{ token: string; refreshToken: string }>).data;
    expect(data.token).toBeTruthy();
    expect(data.refreshToken).toBeTruthy();

    const me = await app.inject({
      method: "GET", url: "/me", headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.statusCode).toBe(200);

    const refreshed = await app.inject({
      method: "POST", url: "/auth/refresh", payload: { refreshToken: data.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const next = (refreshed.json() as Envelope<{ refreshToken: string }>).data;
    expect(next.refreshToken).not.toBe(data.refreshToken);
    // Dùng lại refresh cũ → 401 và family bị thu hồi.
    const reuse = await app.inject({
      method: "POST", url: "/auth/refresh", payload: { refreshToken: data.refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
    const familyDead = await app.inject({
      method: "POST", url: "/auth/refresh", payload: { refreshToken: next.refreshToken },
    });
    expect(familyDead.statusCode).toBe(401);
    await app.close();
  });

  it("2FA: setup → enable bằng mã TOTP → login thiếu mã bị chặn, đúng mã qua", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const login = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "hass-dev" },
    });
    const { token } = (login.json() as Envelope<{ token: string }>).data;
    const headers = { authorization: `Bearer ${token}` };
    const setup = await app.inject({ method: "POST", url: "/auth/2fa/setup", headers });
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUrl } = (setup.json() as Envelope<{
      secret: string; otpauthUrl: string;
    }>).data;
    expect(otpauthUrl).toContain("otpauth://totp/");
    const enable = await app.inject({
      method: "POST", url: "/auth/2fa/enable", headers,
      payload: { code: totpCode(secret, Date.now()) },
    });
    expect(enable.statusCode).toBe(200);

    const noCode = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "hass-dev" },
    });
    expect(noCode.statusCode).toBe(401);
    expect((noCode.json() as Envelope<unknown>).error?.message).toContain("hai lớp");
    const withCode = await app.inject({
      method: "POST", url: "/auth/login",
      payload: {
        email: "admin@api.local", password: "hass-dev",
        totpCode: totpCode(secret, Date.now()),
      },
    });
    expect(withCode.statusCode).toBe(200);
    // Tắt 2FA để test sau đăng nhập thường.
    const { token: token2 } = (withCode.json() as Envelope<{ token: string }>).data;
    const disable = await app.inject({
      method: "POST", url: "/auth/2fa/disable",
      headers: { authorization: `Bearer ${token2}` },
      payload: { password: "hass-dev" },
    });
    expect(disable.statusCode).toBe(200);
    await app.close();
  });

  it("API key scope read: GET được, POST bị 403; thu hồi thì 401", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const login = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "hass-dev" },
    });
    const { token } = (login.json() as Envelope<{ token: string }>).data;
    const created = await app.inject({
      method: "POST", url: "/auth/api-keys",
      headers: { authorization: `Bearer ${token}` },
      payload: { name: "Đọc báo cáo", scopes: ["read"] },
    });
    expect(created.statusCode).toBe(201);
    const key = (created.json() as Envelope<{ id: string; plaintext: string }>).data;

    const me = await app.inject({
      method: "GET", url: "/me", headers: { "x-api-key": key.plaintext },
    });
    expect(me.statusCode).toBe(200);
    const write = await app.inject({
      method: "POST", url: "/auth/api-keys", headers: { "x-api-key": key.plaintext },
      payload: { name: "x", scopes: ["read"] },
    });
    expect(write.statusCode).toBe(403);
    expect((write.json() as Envelope<unknown>).error?.code).toBe("FORBIDDEN");

    const revoke = await app.inject({
      method: "DELETE", url: `/auth/api-keys/${key.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(revoke.statusCode).toBe(200);
    const after = await app.inject({
      method: "GET", url: "/me", headers: { "x-api-key": key.plaintext },
    });
    expect(after.statusCode).toBe(401);
    await app.close();
  });

  it("rate limit đăng nhập và API trả 429 RATE_LIMITED", async () => {
    const app = buildApp({
      jwtSecret: "test-secret", pool: db.pool,
      rateLimit: { loginLimit: 3, apiLimit: 100 },
    });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({
        method: "POST", url: "/auth/login",
        payload: { email: "admin@api.local", password: "sai" },
      });
      expect(res.statusCode).toBe(401);
    }
    const blocked = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { email: "admin@api.local", password: "hass-dev" },
    });
    expect(blocked.statusCode).toBe(429);
    expect((blocked.json() as Envelope<unknown>).error?.code).toBe("RATE_LIMITED");
    expect(blocked.headers["retry-after"]).toBeTruthy();
    await app.close();

    const app2 = buildApp({
      jwtSecret: "test-secret", pool: db.pool, rateLimit: { apiLimit: 2 },
    });
    expect((await app2.inject({ method: "GET", url: "/me" })).statusCode).toBe(401);
    expect((await app2.inject({ method: "GET", url: "/me" })).statusCode).toBe(401);
    const limited = await app2.inject({ method: "GET", url: "/me" });
    expect(limited.statusCode).toBe(429);
    expect((limited.json() as Envelope<unknown>).error?.code).toBe("RATE_LIMITED");
    // /health không bị giới hạn.
    expect((await app2.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    await app2.close();
  });
});
