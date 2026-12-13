import { KernelError } from "@hass/core";
import {
  createCurrency, createExchangeRate, createFiscalYear, deleteCurrency,
  listCurrencies, listFiscalYears, updateCompanyDefaults, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

export interface AccountingDeps { pool?: Pool; requireAuth: (r: FastifyRequest) => Promise<void> }
export function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
export function poolOf(deps: AccountingDeps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
export function guardAccountingWrite(auth: AuthContext): void {
  if (!auth.roles.some((r) => r === "System Manager" || r === "Accountant")) {
    throw new ApiError("FORBIDDEN", "Chỉ Kế toán hoặc Quản trị hệ thống mới sửa được dữ liệu kế toán");
  }
}
export function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  throw error;
}
const ok = <T>(data: T) => ({ ok: true, data, meta: {} });

/** API danh mục kế toán M3-T01: tiền tệ, năm tài chính, tỷ giá, mặc định công ty. */
export function registerAccountingRoutes(app: FastifyInstance, deps: AccountingDeps): void {
  const pre = { preHandler: deps.requireAuth };
  app.get("/api/accounting/currencies", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listCurrencies(c, auth.tenantId)));
  });
  app.post("/api/accounting/currencies", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ code: z.string().min(3).max(3), name: z.string().min(1),
      symbol: z.string().optional(), precision: z.number().int().min(0).max(6).optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId, (c) => createCurrency(c, auth.tenantId, { code: body.code, name: body.name, ...(body.symbol!==undefined?{symbol:body.symbol}:{}), ...(body.precision!==undefined?{precision:body.precision}:{}) }));
    return reply.status(201).send(ok(data));
  });
  app.delete("/api/accounting/currencies/:code", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const { code } = request.params as { code: string };
    await withTenant(poolOf(deps), auth.tenantId, (c) => deleteCurrency(c, auth.tenantId, code));
    return ok({ deleted: code });
  });
  app.get("/api/accounting/fiscal-years", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listFiscalYears(c, auth.tenantId, q["companyId"])));
  });
  app.post("/api/accounting/fiscal-years", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ companyId: z.string().uuid(), name: z.string().min(1),
      startDate: z.string(), endDate: z.string() }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (c) => createFiscalYear(c, auth.tenantId, body));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/accounting/exchange-rates", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ fromCurrency: z.string().min(3), toCurrency: z.string().min(3),
      date: z.string(), rate: z.string() }).parse(request.body);
    try {
      await withTenant(poolOf(deps), auth.tenantId, (c) => createExchangeRate(c, auth.tenantId, body));
      return reply.status(201).send(ok(body));
    } catch (error) { rethrowKernel(error); }
  });
  app.patch("/api/accounting/companies/:id", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const { id } = request.params as { id: string };
    const body = z.object({ defaultCurrency: z.string().min(3).optional() }).parse(request.body);
    try {
      await withTenant(poolOf(deps), auth.tenantId, (c) => updateCompanyDefaults(c, auth.tenantId, id, { ...(body.defaultCurrency!==undefined?{defaultCurrency:body.defaultCurrency}:{}) }));
      return ok({ id, ...body });
    } catch (error) { rethrowKernel(error); }
  });
}
