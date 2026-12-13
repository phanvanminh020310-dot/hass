import { KernelError } from "@hass/core";
import {
  checkReorderLevels, getProjectedQty, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

export interface StockDeps {
  pool?: Pool; requireAuth: (r: FastifyRequest) => Promise<void>;
}
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function poolOf(deps: StockDeps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}
const ok = <T>(data: T) => ({ ok: true, data, meta: {} });

/** API kho: reorder/MR tự động (M6-T09), báo cáo/bin (M6-T10/T11). */
export function registerStockRoutes(app: FastifyInstance, deps: StockDeps): void {
  const pre = { preHandler: deps.requireAuth };

  app.post("/api/stock/reorder-check", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.some((r) =>
      ["System Manager", "Stock User", "Accountant"].includes(r))) {
      throw new ApiError("FORBIDDEN",
        "Chỉ Thủ kho/Kế toán/Quản trị mới chạy kiểm tra đặt hàng");
    }
    const body = z.object({ companyId: z.string().min(1) }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        checkReorderLevels(c, auth.tenantId,
          { companyId: body.companyId, userId: auth.userId })));
    } catch (error) { rethrowKernel(error); }
  });

  app.get("/api/stock/projected", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ itemId: z.string().min(1),
      warehouseId: z.string().min(1) }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        getProjectedQty(c, auth.tenantId, q.itemId, q.warehouseId)));
    } catch (error) { rethrowKernel(error); }
  });
}
