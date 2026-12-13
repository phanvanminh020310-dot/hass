import { KernelError } from "@hass/core";
import {
  checkReorderLevels, generatePickList, getProjectedQty, listBinView,
  listReservations, listStockRepostJobs, releaseReservation, reserveStock,
  setPutawayRule, stockAgeingReport,
  stockBalanceReport, stockLedgerReport, suggestPutawayWarehouse, withTenant,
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

  const reportQuery = z.object({
    companyId: z.string().min(1), asOfDate: z.string().min(10).optional(),
    itemId: z.string().optional(), warehouseId: z.string().optional(),
    fromDate: z.string().optional(), toDate: z.string().optional(),
  });
  app.get("/api/stock/reports/balance", pre, async (request) => {
    const auth = authOf(request);
    const q = reportQuery.parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        stockBalanceReport(c, auth.tenantId, {
          companyId: q.companyId,
          ...(q.asOfDate ? { asOfDate: q.asOfDate } : {}),
          ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        })));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/reports/ledger", pre, async (request) => {
    const auth = authOf(request);
    const q = reportQuery.parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        stockLedgerReport(c, auth.tenantId, {
          companyId: q.companyId,
          ...(q.itemId ? { itemId: q.itemId } : {}),
          ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
          ...(q.fromDate ? { fromDate: q.fromDate } : {}),
          ...(q.toDate ? { toDate: q.toDate } : {}),
        })));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/reports/ageing", pre, async (request) => {
    const auth = authOf(request);
    const q = reportQuery.extend({ asOfDate: z.string().min(10) })
      .parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        stockAgeingReport(c, auth.tenantId,
          { companyId: q.companyId, asOfDate: q.asOfDate })));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/bins", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ companyId: z.string().min(1) }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        listBinView(c, auth.tenantId, q.companyId)));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/pick-list", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ itemId: z.string().min(1),
      warehouseId: z.string().min(1), qty: z.string().min(1) })
      .parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        generatePickList(c, auth.tenantId, q)));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/putaway-suggestion", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ itemId: z.string().min(1) }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        suggestPutawayWarehouse(c, auth.tenantId, q.itemId)));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/stock/putaway-rules", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.some((r) =>
      ["System Manager", "Stock User"].includes(r))) {
      throw new ApiError("FORBIDDEN",
        "Chỉ Thủ kho/Quản trị mới đặt putaway rule");
    }
    const body = z.object({ itemId: z.string().optional(),
      itemGroup: z.string().optional(), warehouseId: z.string().min(1),
      priority: z.number().int().positive().optional() }).parse(request.body);
    try {
      await withTenant(poolOf(deps), auth.tenantId, (c) =>
        setPutawayRule(c, auth.tenantId, {
          warehouseId: body.warehouseId,
          ...(body.itemId ? { itemId: body.itemId } : {}),
          ...(body.itemGroup ? { itemGroup: body.itemGroup } : {}),
          ...(body.priority ? { priority: body.priority } : {}),
        }));
      return ok({ saved: true });
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/stock/reservations", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.some((r) =>
      ["System Manager", "Stock User", "Sales User"].includes(r))) {
      throw new ApiError("FORBIDDEN", "Chỉ Thủ kho/Bán hàng/Quản trị mới giữ chỗ tồn");
    }
    const body = z.object({ companyId: z.string().min(1),
      itemId: z.string().min(1), warehouseId: z.string().min(1),
      qty: z.string().min(1), reservedAgainstType: z.string().optional(),
      reservedAgainstName: z.string().optional() }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        reserveStock(c, auth.tenantId, {
          companyId: body.companyId, itemId: body.itemId,
          warehouseId: body.warehouseId, qty: body.qty,
          ...(body.reservedAgainstType
            ? { reservedAgainstType: body.reservedAgainstType } : {}),
          ...(body.reservedAgainstName
            ? { reservedAgainstName: body.reservedAgainstName } : {}),
        })));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/reservations", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ itemId: z.string().optional(),
      warehouseId: z.string().optional(), status: z.string().optional() })
      .parse(request.query);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      listReservations(c, auth.tenantId, {
        ...(q.itemId ? { itemId: q.itemId } : {}),
        ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        ...(q.status ? { status: q.status } : {}),
      })));
  });
  app.post("/api/stock/reservations/:id/release", pre, async (request) => {
    const auth = authOf(request);
    const { id } = z.object({ id: z.string().min(1) })
      .parse(request.params);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        releaseReservation(c, auth.tenantId, id)));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/stock/repost-jobs", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ status: z.string().optional() }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        listStockRepostJobs(c, auth.tenantId,
          q.status ? { status: q.status } : {})));
    } catch (error) { rethrowKernel(error); }
  });
}
