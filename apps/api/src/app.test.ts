import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

const secret = new TextEncoder().encode("test-secret");

async function token(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("user-1")
    .setExpirationTime("1h")
    .sign(secret);
}

describe("API khung", () => {
  it("GET /health trả envelope ok", async () => {
    const app = buildApp({ jwtSecret: "test-secret" });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    // M10-T05 health sâu: không pool → degraded + db not_configured.
    expect(res.json()).toEqual({ ok: true, meta: {}, data: {
      status: "degraded", db: "not_configured", migrationVersion: null, migrationsApplied: 0 } });
    await app.close();
  });

  it("thiếu token → 401 UNAUTHORIZED đúng envelope", async () => {
    const app = buildApp({ jwtSecret: "test-secret" });
    const res = await app.inject({ method: "GET", url: "/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().ok).toBe(false);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("token hợp lệ → context chứa tenant_id và role", async () => {
    const app = buildApp({ jwtSecret: "test-secret" });
    const jwt = await token({ tenant_id: "tenant-abc", role: "Accountant" });
    const res = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      userId: "user-1", tenantId: "tenant-abc", role: "Accountant",
      roles: ["Accountant"], userPermissions: [],
    });
    await app.close();
  });

  it("token sai chữ ký → 401", async () => {
    const app = buildApp({ jwtSecret: "test-secret" });
    const res = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: "Bearer khong-phai-jwt" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});

describe("OpenAPI", () => {
  it("GET /openapi.json chứa /health và /me", async () => {
    const app = buildApp({ jwtSecret: "test-secret" });
    const res = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/health", "/me"]));
    await app.close();
  });
});
