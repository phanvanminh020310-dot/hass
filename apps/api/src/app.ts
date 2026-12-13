import { KernelError, RateLimiter, type UserPermission } from "@hass/core";
import { registerInvoiceHooks, registerJournalEntryHooks, registerPaymentHooks, registerPaymentRequestHooks, registerStockEntryHooks, registerStockReceiptDeliveryHooks, registerLandedCostHooks, registerMaterialRequestHooks, registerQualityInspectionHooks, registerStockReconciliationHooks, registerCrmHooks, registerPosHooks, registerTradingHooks, registerAssetHooks, registerAssetOpsHooks, registerAssetDisposalHooks, registerAssetHandoverHooks, authenticateApiKey, withTenant } from "@hass/db";
import { accountingDoctypes, invoiceDoctypes, kernelDoctypes, paymentDoctypes, stockDoctypes, tradingDoctypes, assetDoctypes, type DocTypeDef } from "@hass/meta";
import { registerDocumentRoutes } from "./documents.js";
import { registerAttachmentRoutes } from "./attachments.js";
import { storageFromEnv, type ObjectStorage } from "./storage.js";
import { registerAuthRoutes } from "./auth.js";
import { registerNotificationRoutes } from "./notifications.js";
import { registerSearchRoutes } from "./search.js";
import { registerAiRoutes } from "./ai.js";
import { registerLocalizationRoutes } from "./localization.js";
import { registerAccountingRoutes } from "./accounting.js";
import { registerTaxRoutes } from "./tax.js";
import { registerCatalogRoutes } from "./catalog.js";
import { registerPaymentRoutes } from "./payments.js";
import { registerBankRoutes } from "./bank.js";
import { registerStockRoutes } from "./stock.js";
import { registerTradingRoutes } from "./trading.js";
import { registerAssetRoutes } from "./assets.js";
import { registerReportRoutes } from "./reports.js";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { jwtVerify } from "jose";
import { z } from "zod";
import { ApiError } from "./errors.js";
import { openApiDocument } from "./openapi.js";
import { observabilityFromEnv, registerObservability, type ObservabilityOptions } from "./observability.js";

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: string;
  roles: string[];
  userPermissions: UserPermission[];
  authType?: "jwt" | "api-key";
  scopes?: string[];
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const claimsSchema = z.object({
  sub: z.string().min(1),
  tenant_id: z.string().min(1),
  role: z.string().min(1),
  roles: z.array(z.string()).optional(),
  user_permissions: z
    .array(
      z.object({
        fieldname: z.string(),
        allowedValues: z.array(z.string()),
        applyToEmpty: z.boolean().optional(),
      }),
    )
    .optional(),
});

export interface AppOptions {
  jwtSecret: string;
  pool?: Pool;
  doctypes?: DocTypeDef[];
  /** Giới hạn tần suất (M10-T01); mặc định đăng nhập 30/15ph, API 1200/ph theo IP. */
  rateLimit?: { loginLimit?: number; apiLimit?: number; windowMs?: number };
  observability?: ObservabilityOptions;
  storage?: ObjectStorage;
  attachmentMaxBytes?: number;
}

export function buildApp(options: AppOptions): FastifyInstance {
  registerJournalEntryHooks();
  registerInvoiceHooks();
  registerPaymentHooks();
  registerPaymentRequestHooks();
  registerStockEntryHooks();
  registerStockReceiptDeliveryHooks();
  registerStockReconciliationHooks();
  registerMaterialRequestHooks();
  registerLandedCostHooks();
  registerQualityInspectionHooks();
  registerTradingHooks();
  registerPosHooks();
  registerCrmHooks();
  registerAssetHooks();
  registerAssetOpsHooks();
  registerAssetDisposalHooks();
  registerAssetHandoverHooks();
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 * 1024 });
  registerObservability(app, options.observability ?? observabilityFromEnv(), options.pool);
  const secret = new TextEncoder().encode(options.jwtSecret);

  app.decorateRequest("auth", null);

  // Headers bảo mật + CORS allowlist (M10-T08). Mặc định chỉ localhost;
  // vận hành đặt CORS_ORIGINS=https://app.example.com,...
  const corsOrigins = (process.env["CORS_ORIGINS"] ?? "")
    .split(",").map((o) => o.trim()).filter(Boolean);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    reply.header("cross-origin-resource-policy", "same-site");
    const origin = request.headers.origin;
    const allowed = origin && (corsOrigins.includes(origin)
      || (corsOrigins.length === 0
        && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)));
    if (allowed) reply.header("access-control-allow-origin", origin);
    reply.header("vary", "Origin");
    reply.header("access-control-allow-headers", "authorization, content-type, idempotency-key, if-match, x-api-key");
    reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
    if (request.method === "OPTIONS") return reply.status(204).send();
  });

  const windowMs = options.rateLimit?.windowMs ?? 60_000;
  const loginLimiter = new RateLimiter(options.rateLimit?.loginLimit ?? 30, 15 * 60_000);
  const apiLimiter = new RateLimiter(options.rateLimit?.apiLimit ?? 1200, windowMs);
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/health") || request.url.startsWith("/openapi.json") || request.url.startsWith("/metrics")) return;
    const limit = apiLimiter.check(`ip:${request.ip}`);
    if (!limit.allowed) {
      return reply.status(429).header("retry-after", String(Math.ceil(limit.retryAfterMs / 1000)))
        .send({ ok: false, error: { code: "RATE_LIMITED", message: "Quá nhiều yêu cầu, vui lòng thử lại sau", fields: {} } });
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      return reply.status(error.statusCode).send({
        ok: false,
        error: { code: error.code, message: error.message, fields: error.fields ?? {} },
      });
    }
    if (error instanceof KernelError) {
      const status = error.code === "NOT_FOUND" ? 404
        : error.code === "FORBIDDEN" ? 403
        : error.code === "UNAUTHORIZED" ? 401
        : error.code === "CONFLICT" || error.code === "LINKED_DOCUMENTS" ? 409
        : 422;
      return reply.status(status).send({
        ok: false,
        error: { code: error.code, message: error.message, fields: error.fields ?? {} },
      });
    }
    // Lỗi parse JSON/body quá lớn của Fastify → envelope VALIDATION, không lộ stack.
    const fastifyCode = (error as { code?: string }).code ?? "";
    const fastifyStatus = (error as { statusCode?: number }).statusCode ?? 0;
    if (fastifyStatus === 400 || fastifyStatus === 413
      || fastifyCode.startsWith("FST_ERR_CTP")) {
      return reply.status(fastifyStatus === 413 ? 413 : 400).send({
        ok: false,
        error: { code: "VALIDATION",
          message: fastifyStatus === 413
            ? "Nội dung gửi lên vượt giới hạn kích thước"
            : "Nội dung gửi lên không đúng định dạng JSON",
          fields: {} },
      });
    }
    if (error instanceof z.ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of error.issues) {
        fields[issue.path.join(".")] = issue.message;
      }
      return reply.status(422).send({
        ok: false,
        error: { code: "VALIDATION", message: "Dữ liệu không hợp lệ", fields },
      });
    }
    app.log.error(error);
    return reply.status(500).send({
      ok: false,
      error: { code: "INTERNAL", message: "Lỗi hệ thống", fields: {} },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      ok: false,
      error: { code: "NOT_FOUND", message: "Không tìm thấy tài nguyên", fields: {} },
    });
  });

  async function requireAuth(request: FastifyRequest): Promise<void> {
    const header = request.headers.authorization;
    const apiKeyHeader = request.headers["x-api-key"];
    const apiKey = typeof apiKeyHeader === "string" ? apiKeyHeader
      : header?.startsWith("Bearer hass_") ? header.slice("Bearer ".length) : null;
    if (apiKey) {
      if (!options.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
      const keyAuth = await authenticateApiKey(options.pool, apiKey);
      if (!keyAuth) throw new ApiError("UNAUTHORIZED", "API key không hợp lệ, đã thu hồi hoặc hết hạn");
      const readOnly = request.method === "GET" || request.method === "HEAD";
      const allowed = keyAuth.scopes.includes("admin")
        || (readOnly ? keyAuth.scopes.some((s) => s === "read" || s === "write")
                     : keyAuth.scopes.includes("write"));
      if (!allowed) throw new ApiError("FORBIDDEN", "API key không có scope cho thao tác này");
      request.auth = {
        userId: keyAuth.userId, tenantId: keyAuth.tenantId, role: keyAuth.role,
        roles: [keyAuth.role], userPermissions: [], authType: "api-key", scopes: keyAuth.scopes,
      };
      return;
    }
    if (!header?.startsWith("Bearer ")) {
      throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    }
    try {
      const { payload } = await jwtVerify(header.slice("Bearer ".length), secret);
      const claims = claimsSchema.parse(payload);
      request.auth = {
        userId: claims.sub,
        tenantId: claims.tenant_id,
        role: claims.role,
        roles: claims.roles ?? [claims.role],
        authType: "jwt",
        userPermissions: (claims.user_permissions ?? []).map((up) => ({
          fieldname: up.fieldname,
          allowedValues: up.allowedValues,
          ...(up.applyToEmpty !== undefined ? { applyToEmpty: up.applyToEmpty } : {}),
        })),
      };
    } catch {
      throw new ApiError("UNAUTHORIZED", "Token không hợp lệ hoặc đã hết hạn");
    }
  }

  app.get("/openapi.json", async () => openApiDocument());

  app.get("/me", { preHandler: requireAuth }, async (request) => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    const { userId, tenantId, role, roles, userPermissions } = request.auth;
    return { ok: true, data: { userId, tenantId, role, roles, userPermissions }, meta: {} };
  });

  registerAuthRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    secret, requireAuth, loginLimiter,
  });

  app.get("/me/workspace", { preHandler: requireAuth }, async (request) => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    if (!options.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
    const auth = request.auth;
    const data = await withTenant(options.pool, auth.tenantId, async (client) => {
      const tenant = await client.query<{ name: string }>("SELECT name FROM tenant WHERE id = $1", [auth.tenantId]);
      const companies = await client.query("SELECT id, name, abbr FROM company WHERE tenant_id = $1 ORDER BY name", [auth.tenantId]);
      const sites = await client.query(
        "SELECT id, company_id AS \"companyId\", name FROM site WHERE tenant_id = $1 ORDER BY name",
        [auth.tenantId],
      );
      return { tenantName: tenant.rows[0]?.name ?? "", companies: companies.rows, sites: sites.rows };
    });
    return { ok: true, data, meta: {} };
  });

  const poolDeps = { ...(options.pool ? { pool: options.pool } : {}), requireAuth };
  registerAccountingRoutes(app, poolDeps);
  registerTaxRoutes(app, poolDeps);
  registerCatalogRoutes(app, poolDeps);
  registerPaymentRoutes(app, poolDeps);
  registerBankRoutes(app, poolDeps);
  registerStockRoutes(app, poolDeps);
  registerTradingRoutes(app, poolDeps);
  registerAssetRoutes(app, poolDeps);
  const allDoctypes = options.doctypes ?? [...kernelDoctypes, ...accountingDoctypes, ...invoiceDoctypes, ...paymentDoctypes, ...stockDoctypes, ...tradingDoctypes, ...assetDoctypes];
  const docDeps = { ...poolDeps, doctypes: allDoctypes };
  registerReportRoutes(app, docDeps);
  registerAiRoutes(app, docDeps);
  registerSearchRoutes(app, docDeps);
  registerNotificationRoutes(app, docDeps);
  registerDocumentRoutes(app, docDeps);
  registerAttachmentRoutes(app, { ...docDeps,
    storage: options.storage ?? storageFromEnv(),
    maxBytes: options.attachmentMaxBytes
      ?? Number(process.env["ATTACHMENT_MAX_BYTES"] ?? 10 * 1024 * 1024) });
  registerLocalizationRoutes(app, poolDeps);

  return app;
}
