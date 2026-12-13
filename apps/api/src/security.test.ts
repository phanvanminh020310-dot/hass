import { hashPassword } from "@hass/core";
import { migrate, withTenant } from "@hass/db";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

interface Envelope<T> { ok: boolean; data: T; error?: { code: string; message: string } }

/** M10-T08 fuzz API: payload dị dạng/SQLi/XSS/oversize → envelope đúng mã, không 500 lộ stack. */
describe("M10-T08 bảo mật API", () => {
  let db: TestDatabase;
  let tenantId = "";
  let token = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TSEC') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, (c) => c.query(
      `INSERT INTO app_user (tenant_id, email, display_name, role, password_hash)
       VALUES ($1, 'sec@mau.local', 'Sec', 'System Manager', $2)`,
      [tenantId, hashPassword("hass-dev")]));
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const login = await app.inject({ method: "POST", url: "/auth/login",
      payload: { email: "sec@mau.local", password: "hass-dev" } });
    token = (login.json() as Envelope<{ token: string }>).data.token;
    await app.close();
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("headers bảo mật trên mọi response", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    await app.close();
  });

  it("fuzz: JSON hỏng, sai kiểu, SQLi, XSS, oversize → envelope, không 500/stack", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const headers = { authorization: `Bearer ${token}` };

    const badJson = await app.inject({ method: "POST", url: "/auth/login",
      headers: { "content-type": "application/json" }, payload: "{không phải json" });
    expect(badJson.statusCode).toBe(400);
    expect((badJson.json() as Envelope<unknown>).error?.code).toBe("VALIDATION");

    const wrongType = await app.inject({ method: "POST", url: "/auth/login",
      payload: { email: 123, password: ["x"] } });
    expect(wrongType.statusCode).toBe(422);

    const sqliLogin = await app.inject({ method: "POST", url: "/auth/login",
      payload: { email: "sec@mau.local' OR '1'='1", password: "x" } });
    expect([401, 422]).toContain(sqliLogin.statusCode);

    const sqliSearch = await app.inject({ method: "GET", headers,
      url: "/api/search?q=" + encodeURIComponent("'; DROP TABLE document; --") });
    expect(sqliSearch.statusCode).toBe(200);
    const stillThere = await db.pool.query("SELECT count(*) AS n FROM document");
    expect(stillThere.rows[0]).toBeTruthy();

    const xss = await app.inject({ method: "POST", headers, url: "/api/Task",
      payload: { data: { title: "<script>alert(1)</script>", status: "Mở" } } });
    expect(xss.statusCode).toBe(201);
    expect(xss.headers["content-type"]).toContain("application/json");
    expect(xss.headers["x-content-type-options"]).toBe("nosniff");

    const oversize = await app.inject({ method: "POST", headers, url: "/api/Task",
      payload: { data: { title: "x".repeat(17 * 1024 * 1024) } } });
    expect(oversize.statusCode).toBe(413);
    expect((oversize.json() as Envelope<unknown>).error?.code).toBe("VALIDATION");

    const notFound = await app.inject({ method: "GET", headers, url: "/api/khong-co" });
    expect([404, 422]).toContain(notFound.statusCode);
    expect(notFound.body).not.toContain("at Object.");
    expect(notFound.body).not.toContain("node_modules");
    await app.close();
  });

  it("webhook SSRF: URL nội bộ/metadata bị chặn, URL công khai được", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const headers = { authorization: `Bearer ${token}` };
    for (const url of [
      "http://127.0.0.1:4000/hook", "http://localhost/hook",
      "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/hook",
      "http://192.168.1.1/hook", "http://[::1]/hook", "file:///etc/passwd",
      "https://user:pass@example.com/hook",
    ]) {
      const res = await app.inject({ method: "POST", headers,
        url: "/auth/webhooks", payload: { url } });
      expect(res.statusCode, url).toBe(422);
    }
    const ok = await app.inject({ method: "POST", headers,
      url: "/auth/webhooks", payload: { url: "https://example.com/hook" } });
    expect(ok.statusCode).toBe(201);
    await app.close();
  });

  it("API key scope read không ghi được", async () => {
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool });
    const headers = { authorization: `Bearer ${token}` };
    const created = await app.inject({ method: "POST", headers,
      url: "/auth/api-keys", payload: { name: "ro", scopes: ["read"] } });
    expect(created.statusCode).toBe(201);
    const key = (created.json() as Envelope<{ plaintext: string }>).data.plaintext;
    const read = await app.inject({ method: "GET", url: "/api/Task",
      headers: { "x-api-key": key } });
    expect(read.statusCode).toBe(200);
    const write = await app.inject({ method: "POST", url: "/api/Task",
      headers: { "x-api-key": key },
      payload: { data: { title: "Không được tạo", status: "Mở" } } });
    expect(write.statusCode).toBe(403);
    await app.close();
  });
});
