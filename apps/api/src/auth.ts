import {
  RateLimiter, generateTotpSecret, totpOtpauthUrl, verifyPassword, verifyTotp,
} from "@hass/core";
import {
  consumePasswordReset, createApiKey, createPasswordReset, createRefreshToken,
  createWebhookEndpoint, deleteWebhookEndpoint, deliverWebhooks, emitOutbox,
  findUserByEmail, findUserById, listApiKeys, listWebhookDeliveries,
  listWebhookEndpoints, revokeApiKey, revokeRefreshToken, rotateRefreshToken,
  setTotpSecret, withTenant, writeAuthAudit, writeAuthAuditTx, type AuthUser,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { SignJWT } from "jose";
import type { Pool } from "pg";
import { z } from "zod";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";

interface Deps {
  pool?: Pool;
  secret: Uint8Array;
  requireAuth: (request: FastifyRequest) => Promise<void>;
  loginLimiter: RateLimiter;
}

function poolOf(deps: Deps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}

async function issueTokens(deps: Deps, user: AuthUser) {
  const token = await new SignJWT({
    tenant_id: user.tenantId, role: user.role, roles: [user.role],
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setExpirationTime("1h")
    .sign(deps.secret);
  const refresh = await withTenant(poolOf(deps), user.tenantId, (client) =>
    createRefreshToken(client, user.tenantId, user.id));
  return {
    token, refreshToken: refresh.token,
    user: {
      id: user.id, email: user.email, displayName: user.displayName,
      role: user.role, tenantId: user.tenantId,
    },
  };
}

/** Auth đầy đủ M10-T01: login/refresh/reset/2FA/API key/webhook + rate limit. */
export function registerAuthRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.post("/auth/login", async (request, reply) => {
    const body = z.object({
      email: z.string().email(), password: z.string().min(1),
      totpCode: z.string().optional(),
    }).parse(request.body);
    const limit = deps.loginLimiter.check(`${request.ip}:${body.email.toLowerCase()}`);
    if (!limit.allowed) {
      reply.header("retry-after", String(Math.ceil(limit.retryAfterMs / 1000)));
      throw new ApiError("RATE_LIMITED", "Đăng nhập quá nhiều lần, vui lòng thử lại sau");
    }
    const user = await findUserByEmail(poolOf(deps), body.email);
    if (!user || user.disabled || !verifyPassword(body.password, user.passwordHash)) {
      if (user) await writeAuthAudit(poolOf(deps), { tenantId: user.tenantId,
        userId: user.id, email: user.email, action: "login_failed", ip: request.ip });
      throw new ApiError("UNAUTHORIZED", "Email hoặc mật khẩu không đúng");
    }
    if (user.totpEnabled) {
      if (!body.totpCode) {
        throw new ApiError("UNAUTHORIZED", "Cần mã xác thực hai lớp (2FA)",
          { totpCode: "Nhập mã 6 số từ ứng dụng xác thực" });
      }
      if (!user.totpSecret || !verifyTotp(user.totpSecret, body.totpCode, Date.now())) {
        await writeAuthAudit(poolOf(deps), { tenantId: user.tenantId, userId: user.id,
          email: user.email, action: "login_2fa_failed", ip: request.ip });
        throw new ApiError("UNAUTHORIZED", "Mã xác thực hai lớp không đúng",
          { totpCode: "Mã 2FA không đúng hoặc đã hết hạn" });
      }
    }
    const data = await issueTokens(deps, user);
    await writeAuthAudit(poolOf(deps), { tenantId: user.tenantId, userId: user.id,
      email: user.email, action: "login_success", ip: request.ip,
      ...(user.totpEnabled ? { detail: "2fa" } : {}) });
    return { ok: true, data, meta: {} };
  });

  app.post("/auth/refresh", async (request) => {
    const body = z.object({ refreshToken: z.string().min(1) }).parse(request.body);
    const rotated = await rotateRefreshToken(poolOf(deps), body.refreshToken);
    if (!rotated.ok) {
      throw new ApiError("UNAUTHORIZED", rotated.reason === "reuse"
        ? "Phiên đăng nhập đã bị thu hồi vì refresh token bị dùng lại"
        : "Refresh token không hợp lệ hoặc đã hết hạn");
    }
    const user = await findUserById(poolOf(deps), rotated.userId);
    if (!user || user.disabled) throw new ApiError("UNAUTHORIZED", "Tài khoản không còn hiệu lực");
    const token = await new SignJWT({
      tenant_id: user.tenantId, role: user.role, roles: [user.role],
    }).setProtectedHeader({ alg: "HS256" }).setSubject(user.id)
      .setExpirationTime("1h").sign(deps.secret);
    return { ok: true, data: { token, refreshToken: rotated.token }, meta: {} };
  });

  app.post("/auth/logout", async (request) => {
    const body = z.object({ refreshToken: z.string().min(1) }).parse(request.body);
    await revokeRefreshToken(poolOf(deps), body.refreshToken);
    return { ok: true, data: { loggedOut: true }, meta: {} };
  });

  app.post("/auth/password-reset/request", async (request) => {
    const body = z.object({ email: z.string().email() }).parse(request.body);
    const user = await findUserByEmail(poolOf(deps), body.email);
    // Không lộ email có tồn tại hay không; token gửi qua hàng đợi email (M10-T02).
    if (user && !user.disabled) {
      await withTenant(poolOf(deps), user.tenantId, async (client) => {
        const resetToken = await createPasswordReset(client, user.tenantId, user.id);
        await emitOutbox(client, user.tenantId, "auth.password_reset", {
          userId: user.id, email: user.email, resetToken,
        });
        await writeAuthAuditTx(client, { tenantId: user.tenantId, userId: user.id,
          action: "password_reset_requested" });
      });
    }
    return { ok: true, data: { queued: true }, meta: {} };
  });

  app.post("/auth/password-reset/confirm", async (request) => {
    const body = z.object({
      token: z.string().min(1), newPassword: z.string().min(8),
    }).parse(request.body);
    const done = await consumePasswordReset(poolOf(deps), body.token, body.newPassword);
    if (!done) throw new ApiError("UNAUTHORIZED", "Token đặt lại mật khẩu không hợp lệ hoặc đã hết hạn");
    return { ok: true, data: { reset: true }, meta: {} };
  });

  app.post("/auth/2fa/setup", pre, async (request) => {
    const auth = authOf(request);
    const user = await findUserById(poolOf(deps), auth.userId);
    if (!user) throw new ApiError("UNAUTHORIZED", "Tài khoản không tồn tại");
    const secret = generateTotpSecret();
    await withTenant(poolOf(deps), auth.tenantId, (client) =>
      setTotpSecret(client, auth.tenantId, auth.userId, secret, false));
    return {
      ok: true,
      data: { secret, otpauthUrl: totpOtpauthUrl(secret, user.email) },
      meta: {},
    };
  });

  app.post("/auth/2fa/enable", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ code: z.string().min(6) }).parse(request.body);
    const user = await findUserById(poolOf(deps), auth.userId);
    if (!user?.totpSecret || !verifyTotp(user.totpSecret, body.code, Date.now())) {
      throw new ApiError("VALIDATION", "Mã 2FA không đúng, chưa bật xác thực hai lớp",
        { code: "Mã 6 số không khớp secret vừa tạo" });
    }
    await withTenant(poolOf(deps), auth.tenantId, (client) =>
      setTotpSecret(client, auth.tenantId, auth.userId, user.totpSecret, true));
    return { ok: true, data: { totpEnabled: true }, meta: {} };
  });

  app.post("/auth/2fa/disable", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ password: z.string().min(1) }).parse(request.body);
    const user = await findUserById(poolOf(deps), auth.userId);
    if (!user || !verifyPassword(body.password, user.passwordHash)) {
      throw new ApiError("UNAUTHORIZED", "Mật khẩu không đúng");
    }
    await withTenant(poolOf(deps), auth.tenantId, (client) =>
      setTotpSecret(client, auth.tenantId, auth.userId, null, false));
    return { ok: true, data: { totpEnabled: false }, meta: {} };
  });

  app.post("/auth/api-keys", pre, async (request, reply) => {
    const auth = authOf(request);
    const body = z.object({
      name: z.string().min(1),
      scopes: z.array(z.enum(["read", "write", "admin"])).min(1),
      expiresAt: z.string().datetime().optional(),
    }).parse(request.body);
    const created = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      createApiKey(client, auth.tenantId, auth.userId, {
        name: body.name, scopes: body.scopes,
        ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
      }));
    return reply.status(201).send({
      ok: true,
      data: { ...created, note: "API key chỉ hiển thị một lần, hãy lưu nơi an toàn" },
      meta: {},
    });
  });

  app.get("/auth/api-keys", pre, async (request) => {
    const auth = authOf(request);
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      listApiKeys(client, auth.tenantId, auth.userId));
    return { ok: true, data, meta: {} };
  });

  app.delete("/auth/api-keys/:id", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    const revoked = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      revokeApiKey(client, auth.tenantId, auth.userId, id));
    if (!revoked) throw new ApiError("NOT_FOUND", "API key không tồn tại hoặc đã thu hồi");
    return { ok: true, data: { revoked: true }, meta: {} };
  });

  const requireSystemManager = (request: FastifyRequest): AuthContext => {
    const auth = authOf(request);
    if (!auth.roles.includes("System Manager")) {
      throw new ApiError("FORBIDDEN", "Chỉ System Manager mới quản lý webhook");
    }
    return auth;
  };

  app.post("/auth/webhooks", pre, async (request, reply) => {
    const auth = requireSystemManager(request);
    const body = z.object({
      url: z.string().url(), description: z.string().optional(),
    }).parse(request.body);
    const created = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      createWebhookEndpoint(client, auth.tenantId, {
        url: body.url,
        ...(body.description ? { description: body.description } : {}),
      }));
    return reply.status(201).send({
      ok: true,
      data: { ...created, note: "Secret chỉ hiển thị một lần; chữ ký HMAC ở header X-Hass-Signature" },
      meta: {},
    });
  });

  app.get("/auth/webhooks", pre, async (request) => {
    const auth = requireSystemManager(request);
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      listWebhookEndpoints(client, auth.tenantId));
    return { ok: true, data, meta: {} };
  });

  app.delete("/auth/webhooks/:id", pre, async (request) => {
    const auth = requireSystemManager(request);
    const { id } = request.params as { id: string };
    const deleted = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      deleteWebhookEndpoint(client, auth.tenantId, id));
    if (!deleted) throw new ApiError("NOT_FOUND", "Webhook không tồn tại");
    return { ok: true, data: { deleted: true }, meta: {} };
  });

  app.get("/auth/webhooks/deliveries", pre, async (request) => {
    const auth = requireSystemManager(request);
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      listWebhookDeliveries(client, auth.tenantId));
    return { ok: true, data, meta: {} };
  });

  app.post("/auth/webhooks/deliver", pre, async (request) => {
    const auth = requireSystemManager(request);
    const data = await deliverWebhooks(poolOf(deps), auth.tenantId);
    return { ok: true, data, meta: {} };
  });
}
