import { generateApiKey, generateToken, hashPassword, hashToken, KernelError, signWebhookWithKey, validateWebhookUrl, webhookSigningKey } from "@hass/core";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { withTenant } from "./tenant.js";
import { writeAuthAuditTx } from "./audit.js";

/** Auth đầy đủ M10-T01: refresh rotation, reset, API key, webhook, 2FA. */
export interface AuthUser {
  id: string; tenantId: string; email: string; displayName: string;
  role: string; passwordHash: string | null; totpSecret: string | null;
  totpEnabled: boolean; disabled: boolean;
}
const USER_COLS = `id, tenant_id AS "tenantId", email, display_name AS "displayName", role,
  password_hash AS "passwordHash", totp_secret AS "totpSecret", totp_enabled AS "totpEnabled", disabled`;

/** Tra cứu trước đăng nhập (chưa biết tenant) — chạy bằng pool chủ sở hữu. */
export async function findUserByEmail(pool: Pool, email: string): Promise<AuthUser | null> {
  const r = await pool.query<AuthUser>(
    `SELECT ${USER_COLS} FROM app_user WHERE lower(email) = lower($1) LIMIT 1`, [email]);
  return r.rows[0] ?? null;
}
export async function findUserById(pool: Pool, userId: string): Promise<AuthUser | null> {
  const r = await pool.query<AuthUser>(
    `SELECT ${USER_COLS} FROM app_user WHERE id = $1 LIMIT 1`, [userId]);
  return r.rows[0] ?? null;
}
// --- Refresh token: rotation + phát hiện dùng lại (thu hồi cả family) ---
const REFRESH_TTL_MS = 30 * 24 * 3600_000;

export async function createRefreshToken(
  client: PoolClient, tenantId: string, userId: string, familyId: string = randomUUID(),
): Promise<{ token: string; familyId: string }> {
  const token = generateToken();
  await client.query(
    `INSERT INTO auth_refresh_token (tenant_id, user_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [tenantId, userId, hashToken(token), familyId, new Date(Date.now() + REFRESH_TTL_MS)]);
  return { token, familyId };
}
export type RotateResult =
  | { ok: true; tenantId: string; userId: string; token: string }
  | { ok: false; reason: "invalid" | "expired" | "reuse" };


/** Xoay refresh token; trình token đã thu hồi → thu hồi cả family (dấu hiệu bị đánh cắp). */
export async function rotateRefreshToken(pool: Pool, presented: string): Promise<RotateResult> {
  const found = await pool.query<{
    tenant_id: string; user_id: string; family_id: string;
    expires_at: Date; revoked_at: Date | null;
  }>("SELECT tenant_id, user_id, family_id, expires_at, revoked_at FROM auth_refresh_token WHERE token_hash = $1",
    [hashToken(presented)]);
  const row = found.rows[0];
  if (!row) return { ok: false, reason: "invalid" };
  if (row.revoked_at) {
    await withTenant(pool, row.tenant_id, (client) => client.query(
      `UPDATE auth_refresh_token SET revoked_at = now()
       WHERE tenant_id = $1 AND family_id = $2 AND revoked_at IS NULL`,
      [row.tenant_id, row.family_id]));
    return { ok: false, reason: "reuse" };
  }
  if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false, reason: "expired" };
  const token = await withTenant(pool, row.tenant_id, async (client) => {
    const upd = await client.query(
      `UPDATE auth_refresh_token SET revoked_at = now()
       WHERE tenant_id = $1 AND token_hash = $2 AND revoked_at IS NULL`,
      [row.tenant_id, hashToken(presented)]);
    if (upd.rowCount === 0) return null; // đua: token vừa bị xoay bởi request khác
    return (await createRefreshToken(client, row.tenant_id, row.user_id, row.family_id)).token;
  });
  if (!token) return { ok: false, reason: "reuse" };
  return { ok: true, tenantId: row.tenant_id, userId: row.user_id, token };
}
export async function revokeRefreshToken(pool: Pool, presented: string): Promise<void> {
  await pool.query(
    "UPDATE auth_refresh_token SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
    [hashToken(presented)]);
}

export async function revokeAllRefreshTokens(
  client: PoolClient, tenantId: string, userId: string): Promise<void> {
  await client.query(`UPDATE auth_refresh_token SET revoked_at = now()
     WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [tenantId, userId]);
}

// --- Reset mật khẩu: token 1 giờ, dùng một lần, thu hồi mọi refresh ---
export async function createPasswordReset(
  client: PoolClient, tenantId: string, userId: string): Promise<string> {
  const token = generateToken();
  await client.query(
    `INSERT INTO auth_password_reset (tenant_id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [tenantId, userId, hashToken(token), new Date(Date.now() + 3600_000)]);
  return token;
}

export async function consumePasswordReset(
  pool: Pool, presented: string, newPassword: string): Promise<boolean> {
  const found = await pool.query<{ tenant_id: string; user_id: string; expires_at: Date; used_at: Date | null }>(
    "SELECT tenant_id, user_id, expires_at, used_at FROM auth_password_reset WHERE token_hash = $1",
    [hashToken(presented)]);
  const row = found.rows[0];
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) return false;
  return withTenant(pool, row.tenant_id, async (client) => {
    const upd = await client.query(
      `UPDATE auth_password_reset SET used_at = now()
       WHERE tenant_id = $1 AND token_hash = $2 AND used_at IS NULL`,
      [row.tenant_id, hashToken(presented)]);
    if (upd.rowCount === 0) return false;
    await client.query(
      "UPDATE app_user SET password_hash = $1 WHERE tenant_id = $2 AND id = $3",
      [hashPassword(newPassword), row.tenant_id, row.user_id]);
    await revokeAllRefreshTokens(client, row.tenant_id, row.user_id);
    await writeAuthAuditTx(client, { tenantId: row.tenant_id, userId: row.user_id,
      action: "password_reset_completed" });
    return true;
  });
}

// --- 2FA TOTP ---
export async function setTotpSecret(
  client: PoolClient, tenantId: string, userId: string,
  secret: string | null, enabled: boolean): Promise<void> {
  await client.query(
    "UPDATE app_user SET totp_secret = $1, totp_enabled = $2 WHERE tenant_id = $3 AND id = $4",
    [secret, enabled, tenantId, userId]);
}

// --- API key: hash lưu DB, scope, thu hồi, hết hạn ---
export interface ApiKeyRecord {
  id: string; name: string; prefix: string; scopes: string[];
  expiresAt: string | null; revokedAt: string | null;
  lastUsedAt: string | null; createdAt: string;
}

export async function createApiKey(
  client: PoolClient, tenantId: string, userId: string,
  input: { name: string; scopes: string[]; expiresAt?: string | null },
): Promise<{ id: string; plaintext: string; prefix: string }> {
  const key = generateApiKey();
  const r = await client.query<{ id: string }>(
    `INSERT INTO api_key (tenant_id, user_id, name, key_prefix, key_hash, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [tenantId, userId, input.name, key.prefix, hashToken(key.plaintext),
     input.scopes, input.expiresAt ?? null]);
  const id = r.rows[0]?.id ?? "";
  await writeAuthAuditTx(client, { tenantId, userId, action: "api_key_created",
    detail: `${input.name} scopes=${input.scopes.join(",")}` });
  return { id, plaintext: key.plaintext, prefix: key.prefix };
}

export async function listApiKeys(
  client: PoolClient, tenantId: string, userId: string): Promise<ApiKeyRecord[]> {
  const r = await client.query<{
    id: string; name: string; key_prefix: string; scopes: string[];
    expires_at: Date | null; revoked_at: Date | null; last_used_at: Date | null; created_at: Date;
  }>(`SELECT id, name, key_prefix, scopes, expires_at, revoked_at, last_used_at, created_at
      FROM api_key WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC`,
    [tenantId, userId]);
  return r.rows.map((row) => ({ id: row.id, name: row.name, prefix: row.key_prefix,
    scopes: row.scopes, expiresAt: row.expires_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString() }));
}

export async function revokeApiKey(
  client: PoolClient, tenantId: string, userId: string, keyId: string): Promise<boolean> {
  const r = await client.query(
    `UPDATE api_key SET revoked_at = now()
     WHERE tenant_id = $1 AND user_id = $2 AND id = $3 AND revoked_at IS NULL`,
    [tenantId, userId, keyId]);
  if ((r.rowCount ?? 0) > 0) {
    await writeAuthAuditTx(client, { tenantId, userId, action: "api_key_revoked", detail: keyId });
  }
  return (r.rowCount ?? 0) > 0;
}

export interface ApiKeyAuth { tenantId: string; userId: string; role: string; scopes: string[] }

/** Xác thực API key bằng pool (chưa biết tenant); chặn key thu hồi/hết hạn/user disabled. */
export async function authenticateApiKey(pool: Pool, plaintext: string): Promise<ApiKeyAuth | null> {
  const r = await pool.query<{
    id: string; tenant_id: string; user_id: string; scopes: string[]; role: string;
  }>(`SELECT k.id, k.tenant_id, k.user_id, k.scopes, u.role
      FROM api_key k JOIN app_user u ON u.id = k.user_id
      WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND NOT u.disabled
        AND (k.expires_at IS NULL OR k.expires_at > now())`,
    [hashToken(plaintext)]);
  const row = r.rows[0];
  if (!row) return null;
  await pool.query("UPDATE api_key SET last_used_at = now() WHERE id = $1", [row.id]);
  return { tenantId: row.tenant_id, userId: row.user_id, role: row.role, scopes: row.scopes };
}

// --- Webhook: endpoint + delivery ký HMAC, hàng đợi gửi ---
export async function createWebhookEndpoint(
  client: PoolClient, tenantId: string,
  input: { url: string; description?: string }): Promise<{ id: string; secret: string }> {
  let url: string;
  try {
    url = validateWebhookUrl(input.url, process.env["WEBHOOK_ALLOW_PRIVATE"] === "1");
  } catch (err) {
    throw new KernelError("VALIDATION", err instanceof Error ? err.message : "URL webhook không hợp lệ",
      { url: "URL bị chặn bởi chính sách SSRF" });
  }
  const secret = `whsec_${generateToken(24)}`;
  const r = await client.query<{ id: string }>(
    `INSERT INTO webhook_endpoint (tenant_id, url, description, signing_key_hash)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [tenantId, url, input.description ?? "", webhookSigningKey(secret)]);
  return { id: r.rows[0]?.id ?? "", secret };
}

export async function listWebhookEndpoints(client: PoolClient, tenantId: string) {
  const r = await client.query(
    `SELECT id, url, description, enabled, created_at AS "createdAt"
     FROM webhook_endpoint WHERE tenant_id = $1 ORDER BY created_at DESC`, [tenantId]);
  return r.rows;
}

export async function deleteWebhookEndpoint(
  client: PoolClient, tenantId: string, endpointId: string,
): Promise<boolean> {
  const r = await client.query(
    "DELETE FROM webhook_endpoint WHERE tenant_id = $1 AND id = $2", [tenantId, endpointId]);
  return (r.rowCount ?? 0) > 0;
}

/** Xếp hàng delivery đã ký cho mọi endpoint bật, trong transaction của caller. */
export async function queueWebhookDeliveries(
  client: PoolClient, tenantId: string, eventType: string, payload: Record<string, unknown>,
): Promise<number> {
  const endpoints = await client.query<{ id: string; signing_key_hash: string }>(
    "SELECT id, signing_key_hash FROM webhook_endpoint WHERE tenant_id = $1 AND enabled",
    [tenantId]);
  const body = JSON.stringify({ event: eventType, data: payload });
  for (const endpoint of endpoints.rows) {
    await client.query(
      `INSERT INTO webhook_delivery (tenant_id, endpoint_id, event_type, payload, signature)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, endpoint.id, eventType, body,
       signWebhookWithKey(endpoint.signing_key_hash, body)]);
  }
  return endpoints.rows.length;
}

export async function listWebhookDeliveries(client: PoolClient, tenantId: string, limit = 50) {
  const r = await client.query(
    `SELECT d.id, d.endpoint_id AS "endpointId", e.url, d.event_type AS "eventType",
            d.status, d.attempts, d.signature, d.last_error AS "lastError",
            d.created_at AS "createdAt", d.sent_at AS "sentAt"
     FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id
     WHERE d.tenant_id = $1 ORDER BY d.created_at DESC LIMIT $2`,
    [tenantId, Math.min(limit, 200)]);
  return r.rows;
}

/** Gửi các delivery đang queued (fetch tiêm được cho test); lỗi ghi trạng thái. */
export async function deliverWebhooks(
  pool: Pool, tenantId: string,
  fetchFn: typeof fetch = fetch, batchSize = 20,
): Promise<{ sent: number; failed: number }> {
  const queued = await withTenant(pool, tenantId, async (client) => {
    const r = await client.query<{ id: string; url: string; payload: string; signature: string; event_type: string }>(
      `SELECT d.id, e.url, d.payload, d.signature, d.event_type
       FROM webhook_delivery d JOIN webhook_endpoint e ON e.id = d.endpoint_id
       WHERE d.tenant_id = $1 AND d.status = 'queued' ORDER BY d.created_at LIMIT $2`,
      [tenantId, batchSize]);
    return r.rows;
  });
  let sent = 0;
  let failed = 0;
  for (const delivery of queued) {
    let error: string | null = null;
    try {
      validateWebhookUrl(delivery.url, process.env["WEBHOOK_ALLOW_PRIVATE"] === "1");
      const res = await fetchFn(delivery.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hass-event": delivery.event_type,
          "x-hass-signature": delivery.signature,
        },
        body: delivery.payload,
      });
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error ? err.message : "Lỗi gửi webhook";
    }
    await withTenant(pool, tenantId, (client) => client.query(
      `UPDATE webhook_delivery
       SET status = $1, attempts = attempts + 1, last_error = $2,
           sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE sent_at END
       WHERE tenant_id = $3 AND id = $4`,
      [error ? "failed" : "sent", error, tenantId, delivery.id]));
    if (error) failed += 1; else sent += 1;
  }
  return { sent, failed };
}
