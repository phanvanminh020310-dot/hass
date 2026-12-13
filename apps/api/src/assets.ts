import { KernelError } from "@hass/core";
import {
  assetRegisterSummary, getAssetRecord, listAssetEvents, listAssetRecords,
  listDepreciationSchedule, listMaintenanceDue, postDueDepreciation, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

interface Deps {
  pool?: Pool;
  requireAuth: (request: FastifyRequest) => Promise<void>;
}
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function poolOf(deps: Deps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function rethrow(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}

export function registerAssetRoutes(app: FastifyInstance, deps: Deps): void {
  app.post("/api/assets/depreciation/run", async (request) => {
    await deps.requireAuth(request);
    const auth = authOf(request);
    const body = z.object({
      upToDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      assetName: z.string().optional(),
    }).parse(request.body);
    try {
      const posted = await withTenant(poolOf(deps), auth.tenantId, (c) =>
        postDueDepreciation(c, auth.tenantId, body.upToDate, body.assetName));
      return { ok: true, data: { posted } };
    } catch (e) { return rethrow(e); }
  });

  app.get("/api/assets/register", async (request) => {
    await deps.requireAuth(request);
    const auth = authOf(request);
    const query = z.object({ status: z.string().optional() })
      .parse(request.query);
    const rows = await withTenant(poolOf(deps), auth.tenantId, (c) =>
      listAssetRecords(c, auth.tenantId,
        query.status ? { status: query.status } : {}));
    return { ok: true, data: { assets: rows } };
  });

  app.get("/api/assets/summary", async (request) => {
    await deps.requireAuth(request);
    const auth = authOf(request);
    const summary = await withTenant(poolOf(deps), auth.tenantId, (c) =>
      assetRegisterSummary(c, auth.tenantId));
    return { ok: true, data: { summary } };
  });

  app.get("/api/assets/maintenance/due", async (request) => {
    await deps.requireAuth(request);
    const auth = authOf(request);
    const query = z.object({
      upToDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).parse(request.query);
    const due = await withTenant(poolOf(deps), auth.tenantId, (c) =>
      listMaintenanceDue(c, auth.tenantId, query.upToDate));
    return { ok: true, data: { due } };
  });

  app.get("/api/assets/:name/detail", async (request) => {
    await deps.requireAuth(request);
    const auth = authOf(request);
    const { name } = z.object({ name: z.string() }).parse(request.params);
    const data = await withTenant(poolOf(deps), auth.tenantId, async (c) => ({
      asset: await getAssetRecord(c, auth.tenantId, name),
      schedule: await listDepreciationSchedule(c, auth.tenantId, name),
      events: await listAssetEvents(c, auth.tenantId, name),
    }));
    if (!data.asset) throw new ApiError("NOT_FOUND", `Tài sản không tồn tại: ${name}`);
    return { ok: true, data };
  });
}
