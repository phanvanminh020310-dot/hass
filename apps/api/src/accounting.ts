import { KernelError } from "@hass/core";
import {
  applyChartTemplate, createAccount, createAccountingDimension, createCostCenter,
  createCurrency, createExchangeRate, createFiscalYear,
  deleteAccount, deleteCurrency, listAccountingDimensions, listAccounts, listCostCenters,
  balanceSheet, balanceSheetComparative, budgetVariance, cashFlow, profitLossComparative, closePeriod, createBudget, generalLedger, profitLoss, listCurrencies, listFiscalYears, moveAccount, trialBalance,
  updateCompanyDefaults, withTenant,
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

  // M3-T02: Chart of Accounts
  app.get("/api/accounting/accounts", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listAccounts(c, auth.tenantId, q["companyId"] as string)));
  });
  app.post("/api/accounting/accounts", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ companyId: z.string().uuid(), accountNumber: z.string().min(1),
      name: z.string().min(1), rootType: z.enum(["Asset","Liability","Equity","Income","Expense"]),
      accountType: z.string().optional(), isGroup: z.boolean().optional(),
      parentId: z.string().uuid().optional(), currency: z.string().optional() }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (c) => createAccount(c, auth.tenantId, {
        companyId: body.companyId, accountNumber: body.accountNumber, name: body.name, rootType: body.rootType,
        ...(body.accountType !== undefined ? { accountType: body.accountType } : {}),
        ...(body.isGroup !== undefined ? { isGroup: body.isGroup } : {}),
        ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
      }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/accounting/accounts/template", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ companyId: z.string().uuid() }).parse(request.body);
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => applyChartTemplate(c, auth.tenantId, body.companyId)));
  });
  app.post("/api/accounting/accounts/:id/move", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const { id } = request.params as { id: string };
    const body = z.object({ newParentId: z.string().uuid().nullable() }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => moveAccount(c, auth.tenantId, id, body.newParentId)));
    } catch (error) { rethrowKernel(error); }
  });
  app.delete("/api/accounting/accounts/:id", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const { id } = request.params as { id: string };
    try {
      await withTenant(poolOf(deps), auth.tenantId, (c) => deleteAccount(c, auth.tenantId, id));
      return ok({ deleted: id });
    } catch (error) { rethrowKernel(error); }
  });

  // M3-T07: Cost Center + Accounting Dimension
  app.get("/api/accounting/cost-centers", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listCostCenters(c, auth.tenantId, q["companyId"] as string)));
  });
  app.post("/api/accounting/cost-centers", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ companyId: z.string().uuid(), code: z.string().min(1),
      name: z.string().min(1), parentId: z.string().uuid().optional(),
      isGroup: z.boolean().optional() }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (c) => createCostCenter(c, auth.tenantId, {
        companyId: body.companyId, code: body.code, name: body.name,
        ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
        ...(body.isGroup !== undefined ? { isGroup: body.isGroup } : {}),
      }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/accounting/dimensions", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listAccountingDimensions(c, auth.tenantId)));
  });
  app.post("/api/accounting/dimensions", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ name: z.string().min(1), label: z.string().min(1) }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createAccountingDimension(c, auth.tenantId, body));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });

  // M3-T08: báo cáo sổ cái + cân đối phát sinh
  app.get("/api/accounting/reports/general-ledger", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => generalLedger(c, auth.tenantId, {
      companyId: q["companyId"] as string,
      ...(q["fromDate"] ? { fromDate: q["fromDate"] } : {}),
      ...(q["toDate"] ? { toDate: q["toDate"] } : {}),
      ...(q["accountId"] ? { accountId: q["accountId"] } : {}),
      ...(q["costCenterId"] ? { costCenterId: q["costCenterId"] } : {}),
      ...(q["partyId"] ? { partyId: q["partyId"] } : {}),
      ...(q["financeBook"] ? { financeBook: q["financeBook"] } : {}),
      ...(q["dimensionName"] && q["dimensionValue"]
        ? { dimension: { name: q["dimensionName"], value: q["dimensionValue"] } } : {}),
    })));
  });
  app.get("/api/accounting/reports/trial-balance", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"] || !q["fromDate"] || !q["toDate"]) {
      throw new ApiError("VALIDATION", "Thiếu companyId/fromDate/toDate", { companyId: "Bắt buộc" });
    }
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => trialBalance(c, auth.tenantId, {
      companyId: q["companyId"] as string, fromDate: q["fromDate"] as string, toDate: q["toDate"] as string,
    })));
  });

  // M9-T01: báo cáo tài chính P&L / BS / Cash Flow (server tính, P1)
  const finParams = (q: Record<string, string | undefined>, needFrom: boolean) => {
    if (!q["companyId"] || !q["toDate"] || (needFrom && !q["fromDate"])) {
      throw new ApiError("VALIDATION", "Thiếu companyId/fromDate/toDate", { companyId: "Bắt buộc" });
    }
    return { companyId: q["companyId"] as string, fromDate: q["fromDate"] as string, toDate: q["toDate"] as string };
  };
  app.get("/api/accounting/reports/profit-loss", pre, async (request) => {
    const auth = authOf(request);
    const f = finParams(request.query as Record<string, string | undefined>, true);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => profitLoss(c, auth.tenantId, f)));
  });
  app.get("/api/accounting/reports/balance-sheet", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"] || !q["asOfDate"]) {
      throw new ApiError("VALIDATION", "Thiếu companyId/asOfDate", { companyId: "Bắt buộc" });
    }
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      balanceSheet(c, auth.tenantId, { companyId: q["companyId"] as string, asOfDate: q["asOfDate"] as string })));
  });
  app.get("/api/accounting/reports/cash-flow", pre, async (request) => {
    const auth = authOf(request);
    const f = finParams(request.query as Record<string, string | undefined>, true);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => cashFlow(c, auth.tenantId, f)));
  });


  app.get("/api/accounting/reports/profit-loss/comparative", pre, async (request) => {
    const auth = authOf(request);
    const f = finParams(request.query as Record<string, string | undefined>, true);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => profitLossComparative(c, auth.tenantId, f)));
  });
  app.get("/api/accounting/reports/balance-sheet/comparative", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"] || !q["asOfDate"]) {
      throw new ApiError("VALIDATION", "Thiếu companyId/asOfDate", { companyId: "Bắt buộc" });
    }
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      balanceSheetComparative(c, auth.tenantId, { companyId: q["companyId"] as string, asOfDate: q["asOfDate"] as string })));
  });

  // M3-X3/X4: ngân sách + kết chuyển kỳ
  app.post("/api/accounting/budgets", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({
      companyId: z.string().uuid(), accountId: z.string().uuid(),
      costCenterId: z.string().uuid().optional(), fiscalYear: z.number().int(),
      amount: z.string(),
    }).parse(request.body);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      createBudget(c, auth.tenantId, {
        companyId: body.companyId, accountId: body.accountId, fiscalYear: body.fiscalYear,
        amount: body.amount,
        ...(body.costCenterId ? { costCenterId: body.costCenterId } : {}),
      })));
  });
  app.get("/api/accounting/reports/budget-variance", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"] || !q["fiscalYear"]) {
      throw new ApiError("VALIDATION", "Thiếu companyId/fiscalYear", { companyId: "Bắt buộc" });
    }
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      budgetVariance(c, auth.tenantId, { companyId: q["companyId"] as string, fiscalYear: Number(q["fiscalYear"]) })));
  });
  app.post("/api/accounting/close-period", pre, async (request) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ companyId: z.string().uuid(), periodEndDate: z.string() }).parse(request.body);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      closePeriod(c, auth.tenantId, body)));
  });
}
