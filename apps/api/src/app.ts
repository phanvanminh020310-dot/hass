import type { UserPermission } from "@hass/core";
import { registerInvoiceHooks, registerJournalEntryHooks, registerPaymentHooks, registerPaymentRequestHooks, registerStockEntryHooks, registerStockReceiptDeliveryHooks, registerLandedCostHooks, registerMaterialRequestHooks, registerQualityInspectionHooks, registerStockReconciliationHooks, registerCrmHooks, registerPosHooks, registerTradingHooks, registerAssetHooks, registerAssetOpsHooks, registerAssetDisposalHooks, registerAssetHandoverHooks, withTenant } from "@hass/db";
import { accountingDoctypes, invoiceDoctypes, kernelDoctypes, paymentDoctypes, stockDoctypes, tradingDoctypes, assetDoctypes, type DocTypeDef } from "@hass/meta";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { registerDocumentRoutes } from "./documents.js";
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
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { ApiError } from "./errors.js";
import { openApiDocument } from "./openapi.js";

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: string;
  roles: string[];
  userPermissions: UserPermission[];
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
  const app = Fastify({ logger: false });
  const secret = new TextEncoder().encode(options.jwtSecret);

  app.decorateRequest("auth", null);

  // CORS cho web app (origin khác cổng); không thư viện ngoài.
  app.addHook("onRequest", async (request, reply) => {
    reply.header("access-control-allow-origin", request.headers.origin ?? "*");
    reply.header("access-control-allow-headers", "authorization, content-type, idempotency-key, if-match");
    reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
    if (request.method === "OPTIONS") return reply.status(204).send();
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      return reply.status(error.statusCode).send({
        ok: false,
        error: { code: error.code, message: error.message, fields: error.fields ?? {} },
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

  app.get("/health", async () => ({ ok: true, data: { status: "ok" }, meta: {} }));

  app.get("/me", { preHandler: requireAuth }, async (request) => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    return { ok: true, data: request.auth, meta: {} };
  });

  app.post("/auth/login", async (request) => {
    if (!options.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(request.body);
    const r = await options.pool.query<{
      id: string; tenant_id: string; email: string; display_name: string; role: string;
      password_hash: string | null;
    }>("SELECT * FROM app_user WHERE email = $1 LIMIT 1", [body.email]);
    const user = r.rows[0];
    const [salt, hash] = (user?.password_hash ?? ":").split(":");
    const ok = !!user && !!salt && !!hash &&
      timingSafeEqual(scryptSync(body.password, salt, 64), Buffer.from(hash, "hex"));
    if (!user || !ok) throw new ApiError("UNAUTHORIZED", "Email hoặc mật khẩu không đúng");
    const token = await new SignJWT({
      tenant_id: user.tenant_id, role: user.role, roles: [user.role],
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setExpirationTime("12h")
      .sign(secret);
    return {
      ok: true,
      data: { token, user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role, tenantId: user.tenant_id } },
      meta: {},
    };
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

  registerAccountingRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerTaxRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerCatalogRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerPaymentRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerBankRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerStockRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerTradingRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  registerAssetRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    requireAuth,
  });

  const allDoctypes = options.doctypes ?? [...kernelDoctypes, ...accountingDoctypes, ...invoiceDoctypes, ...paymentDoctypes, ...stockDoctypes, ...tradingDoctypes, ...assetDoctypes];
  registerReportRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    doctypes: allDoctypes,
    requireAuth,
  });
  registerDocumentRoutes(app, {
    ...(options.pool ? { pool: options.pool } : {}),
    doctypes: allDoctypes,
    requireAuth,
  });

  return app;
}
