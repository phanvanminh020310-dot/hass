import { documentPermissions, evaluate, type UserPermission } from "@hass/core";
import { listDocuments, withTenant } from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { jwtVerify } from "jose";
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
  const app = Fastify({ logger: false });
  const secret = new TextEncoder().encode(options.jwtSecret);

  app.decorateRequest("auth", null);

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

  // List chứng từ theo DocType: quyền role + User Permission ở SQL + RLS (§4.4).
  app.get("/api/:doctype", { preHandler: requireAuth }, async (request) => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    if (!options.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
    const { doctype } = request.params as { doctype: string };
    const def = (options.doctypes ?? []).find((d) => d.name === doctype);
    if (!def) throw new ApiError("NOT_FOUND", `DocType không tồn tại: ${doctype}`);
    const user = {
      id: request.auth.userId,
      roles: request.auth.roles,
      userPermissions: request.auth.userPermissions,
    };
    const canCreate = evaluate(user, def, null, "create").allowed;
    const docs = await withTenant(options.pool, request.auth.tenantId, (client) =>
      listDocuments(client, request.auth?.tenantId ?? "", def.name, user.userPermissions),
    );
    const visible = docs.filter(
      (doc) =>
        evaluate(user, def, { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data }, "read")
          .allowed,
    );
    return {
      ok: true,
      data: visible.map((doc) => ({
        ...doc,
        permissions: documentPermissions(user, def, {
          docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data,
        }),
      })),
      meta: { permissions: { can_create: canCreate } },
    };
  });

  return app;
}
