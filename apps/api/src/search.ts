import { globalSearch, withTenant } from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
  requireAuth: (request: FastifyRequest) => Promise<void>;
}

/** Global search theo tenant + quyền (M10-T03), dùng cho ⌘K. */
export function registerSearchRoutes(app: FastifyInstance, deps: Deps): void {
  app.get("/api/search", { preHandler: deps.requireAuth }, async (request) => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
    const auth: AuthContext = request.auth;
    const q = request.query as Record<string, string | undefined>;
    const query = (q["q"] ?? "").trim();
    if (query.length < 2) return { ok: true, data: [], meta: { query } };
    const data = await withTenant(deps.pool, auth.tenantId, (client) =>
      globalSearch(client, auth.tenantId, {
        id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions,
      }, deps.doctypes, query, Math.min(Number(q["limit"] ?? 20) || 20, 100)));
    return { ok: true, data, meta: { query } };
  });
}
