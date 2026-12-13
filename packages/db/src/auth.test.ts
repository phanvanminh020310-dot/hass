import { hashPassword, verifyPassword, verifyWebhook } from "@hass/core";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authenticateApiKey, consumePasswordReset, createApiKey, createPasswordReset,
  createRefreshToken, createWebhookEndpoint, deliverWebhooks, findUserByEmail,
  listApiKeys, queueWebhookDeliveries, revokeApiKey, rotateRefreshToken,
} from "./auth.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M10-T01 auth DB (Postgres thật)", () => {
  let db: TestDatabase;
  let tenantA = "";
  let tenantB = "";
  let userA = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    for (const name of ["TAUTH-A", "TAUTH-B"]) {
      const t = await db.pool.query<{ id: string }>(
        "INSERT INTO tenant (name) VALUES ($1) RETURNING id", [name]);
      if (name.endsWith("A")) tenantA = t.rows[0]?.id ?? "";
      else tenantB = t.rows[0]?.id ?? "";
    }
    userA = await withTenant(db.pool, tenantA, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id, email, display_name, role, password_hash)
         VALUES ($1, 'admin@a.local', 'Admin A', 'System Manager', $2) RETURNING id`,
        [tenantA, hashPassword("hass-dev")]);
      return r.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("refresh rotation: token cũ dùng lại → thu hồi cả family", async () => {
    const first = await withTenant(db.pool, tenantA, (c) =>
      createRefreshToken(c, tenantA, userA));
    const rotated = await rotateRefreshToken(db.pool, first.token);
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.token).not.toBe(first.token);
    // Dùng lại token cũ = reuse → family bị thu hồi, token mới cũng chết.
    expect(await rotateRefreshToken(db.pool, first.token))
      .toEqual({ ok: false, reason: "reuse" });
    expect((await rotateRefreshToken(db.pool, rotated.token)).ok).toBe(false);
    expect(await rotateRefreshToken(db.pool, "token-khong-ton-tai"))
      .toEqual({ ok: false, reason: "invalid" });
  });

  it("reset password dùng một lần, đổi mật khẩu, thu hồi refresh", async () => {
    const refresh = await withTenant(db.pool, tenantA, (c) =>
      createRefreshToken(c, tenantA, userA));
    const reset = await withTenant(db.pool, tenantA, (c) =>
      createPasswordReset(c, tenantA, userA));
    expect(await consumePasswordReset(db.pool, reset, "mat-khau-moi")).toBe(true);
    expect(await consumePasswordReset(db.pool, reset, "lan-hai")).toBe(false);
    const user = await findUserByEmail(db.pool, "admin@a.local");
    expect(verifyPassword("mat-khau-moi", user?.passwordHash ?? null)).toBe(true);
    expect((await rotateRefreshToken(db.pool, refresh.token)).ok).toBe(false);
  });

  it("API key: xác thực theo scope, thu hồi thì chặn, RLS chéo tenant", async () => {
    const created = await withTenant(db.pool, tenantA, (c) =>
      createApiKey(c, tenantA, userA, { name: "Tích hợp", scopes: ["read"] }));
    const auth = await authenticateApiKey(db.pool, created.plaintext);
    expect(auth).toMatchObject({ tenantId: tenantA, userId: userA, scopes: ["read"] });
    // Tenant B không thấy API key của A (RLS).
    const seenByB = await withTenant(db.pool, tenantB, async (c) => {
      const r = await c.query("SELECT id FROM api_key WHERE tenant_id = $1", [tenantA]);
      return r.rows.length;
    });
    expect(seenByB).toBe(0);
    const list = await withTenant(db.pool, tenantA, (c) => listApiKeys(c, tenantA, userA));
    expect(list[0]?.prefix).toBe(created.prefix);
    expect(JSON.stringify(list)).not.toContain(created.plaintext);
    await withTenant(db.pool, tenantA, (c) => revokeApiKey(c, tenantA, userA, created.id));
    expect(await authenticateApiKey(db.pool, created.plaintext)).toBeNull();
  });

  it("webhook: queue ký HMAC, gửi kèm chữ ký verify được, lỗi ghi failed", async () => {
    const endpoint = await withTenant(db.pool, tenantA, (c) =>
      createWebhookEndpoint(c, tenantA, { url: "https://example.test/hook" }));
    const queued = await withTenant(db.pool, tenantA, (c) =>
      queueWebhookDeliveries(c, tenantA, "invoice.submitted", { name: "SINV-1" }));
    expect(queued).toBe(1);
    let seenBody = "";
    let seenSignature = "";
    const okFetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      seenBody = init.body;
      seenSignature = init.headers["x-hass-signature"] ?? "";
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;
    expect(await deliverWebhooks(db.pool, tenantA, okFetch)).toEqual({ sent: 1, failed: 0 });
    expect(verifyWebhook(endpoint.secret, seenBody, seenSignature)).toBe(true);
    expect(JSON.parse(seenBody)).toEqual({ event: "invoice.submitted", data: { name: "SINV-1" } });

    await withTenant(db.pool, tenantA, (c) =>
      queueWebhookDeliveries(c, tenantA, "invoice.cancelled", { name: "SINV-1" }));
    const failFetch = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    expect(await deliverWebhooks(db.pool, tenantA, failFetch)).toEqual({ sent: 0, failed: 1 });
  });
});
