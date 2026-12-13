import { KernelError } from "@hass/core";
import {
  createBankAccount, importBankStatement, listBankAccounts, listBankTransactions,
  reconcileBankTransaction, suggestBankMatches, unreconcileBankTransaction, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

export interface BankDeps { pool?: Pool; requireAuth: (r: FastifyRequest) => Promise<void> }
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function poolOf(deps: BankDeps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function guardWrite(auth: AuthContext): void {
  if (!auth.roles.some((r) => r === "System Manager" || r === "Accountant")) {
    throw new ApiError("FORBIDDEN",
      "Chỉ Kế toán hoặc Quản trị hệ thống mới sửa dữ liệu ngân hàng");
  }
}
function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}
const ok = <T>(data: T) => ({ ok: true, data, meta: {} });

/** API ngân hàng M5-T07: tài khoản, import sao kê dry-run, gợi ý khớp, đối soát. */
export function registerBankRoutes(app: FastifyInstance, deps: BankDeps): void {
  const pre = { preHandler: deps.requireAuth };

  app.get("/api/bank/accounts", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({ companyId: z.string().min(1) }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => listBankAccounts(c, auth.tenantId, q.companyId)));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/bank/accounts", pre, async (request, reply) => {
    const auth = authOf(request); guardWrite(auth);
    const body = z.object({
      companyId: z.string().min(1), bankName: z.string().min(1),
      accountName: z.string().min(1), accountNumber: z.string().min(1),
      iban: z.string().optional(), currency: z.string().optional(),
      glAccountId: z.string().uuid().optional(),
    }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createBankAccount(c, auth.tenantId, {
          companyId: body.companyId, bankName: body.bankName,
          accountName: body.accountName, accountNumber: body.accountNumber,
          ...(body.iban ? { iban: body.iban } : {}),
          ...(body.currency ? { currency: body.currency } : {}),
          ...(body.glAccountId ? { glAccountId: body.glAccountId } : {}),
        }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/bank/transactions", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({
      bankAccountId: z.string().uuid(), status: z.string().optional(),
    }).parse(request.query);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
      listBankTransactions(c, auth.tenantId, {
        bankAccountId: q.bankAccountId,
        ...(q.status ? { status: q.status } : {}),
      })));
  });
  app.post("/api/bank/import", pre, async (request) => {
    const auth = authOf(request); guardWrite(auth);
    const body = z.object({
      bankAccountId: z.string().uuid(), csv: z.string().min(1),
      dryRun: z.boolean().default(true),
    }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => importBankStatement(c, auth.tenantId, body)));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/bank/transactions/:id/suggestions", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => suggestBankMatches(c, auth.tenantId, id)));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/bank/transactions/:id/reconcile", pre, async (request) => {
    const auth = authOf(request); guardWrite(auth);
    const { id } = request.params as { id: string };
    const body = z.object({ paymentEntryName: z.string().min(1) }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        reconcileBankTransaction(c, auth.tenantId,
          { bankTransactionId: id, paymentEntryName: body.paymentEntryName })));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/bank/transactions/:id/unreconcile", pre, async (request) => {
    const auth = authOf(request); guardWrite(auth);
    const { id } = request.params as { id: string };
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => unreconcileBankTransaction(c, auth.tenantId, id)));
    } catch (error) { rethrowKernel(error); }
  });
}
