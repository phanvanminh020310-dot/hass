import {
  evaluate, explainApiError, KernelError, parseNaturalFilter,
} from "@hass/core";
import { queryDocuments, summarizeDocument, withTenant } from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
  requireAuth: (request: FastifyRequest) => Promise<void>;
}

function poolOf(deps: Deps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}

/**
 * AI Copilot (M10-T04): chỉ đọc/soạn — NL→filter deterministic, giải thích
 * lỗi, tóm tắt chứng từ có quyền. Không endpoint nào gọi mutation.
 */
export function registerAiRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.post("/api/ai/filter", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ text: z.string().min(1).max(500) }).parse(request.body);
    const today = new Date().toISOString().slice(0, 10);
    const parsed = parseNaturalFilter(body.text, today);
    if (!parsed.doctype) {
      return { ok: true, data: { parsed, results: [] }, meta: {} };
    }
    const def = deps.doctypes.find((d) => d.name === parsed.doctype);
    if (!def) return { ok: true, data: { parsed, results: [] }, meta: {} };
    const user = { id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions };
    try {
      const results = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const page = await queryDocuments(client, auth.tenantId, def.name, {
          filters: parsed.filters, limit: 20,
          userPermissions: auth.userPermissions,
        });
        // Lọc quyền đọc từng bản ghi (ifOwner/User Permission) trước khi trả.
        return page.rows
          .filter((doc) => evaluate(user, def,
            { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data },
            "read").allowed)
          .map((doc) => ({
            id: doc.id, name: doc.name, docstatus: doc.docstatus,
            title: String(doc.data[def.titleField] ?? doc.name),
          }));
      });
      return { ok: true, data: { parsed, results }, meta: {} };
    } catch (error) {
      rethrowKernel(error);
    }
  });

  app.post("/api/ai/explain-error", pre, async (request) => {
    authOf(request);
    const body = z.object({
      code: z.string().min(1), message: z.string().min(1),
    }).parse(request.body);
    return { ok: true, data: explainApiError(body.code, body.message), meta: {} };
  });

  app.get("/api/ai/summarize/:doctype/:id", pre, async (request) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = deps.doctypes.find((d) => d.name === doctype);
    if (!def) throw new ApiError("NOT_FOUND", `DocType không tồn tại: ${doctype}`);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        summarizeDocument(client, auth.tenantId,
          { id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions },
          def, id));
      return { ok: true, data, meta: {} };
    } catch (error) {
      rethrowKernel(error);
    }
  });
}
