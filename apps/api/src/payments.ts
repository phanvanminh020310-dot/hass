import { allocatePayment, KernelError } from "@hass/core";
import {
  arApAging, createPaymentFromRequest, listOutstandingInvoices,
  listUnallocatedPayments, reconcilePayment,
  resolvePaymentCompany, unreconcilePayment, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

export interface PaymentsDeps { pool?: Pool; requireAuth: (r: FastifyRequest) => Promise<void> }
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function poolOf(deps: PaymentsDeps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function guardWrite(auth: AuthContext): void {
  if (!auth.roles.some((r) => r === "System Manager" || r === "Accountant")) {
    throw new ApiError("FORBIDDEN",
      "Chỉ Kế toán hoặc Quản trị hệ thống mới đối soát thanh toán được");
  }
}
function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}
const ok = <T>(data: T) => ({ ok: true, data, meta: {} });
const partyQuery = z.object({
  companyId: z.string().min(1), partyType: z.enum(["Customer", "Supplier"]),
  party: z.string().min(1),
});
const reconcileBody = z.object({
  postingDate: z.string().min(10),
  allocations: z.array(z.object({
    referenceName: z.string().min(1), allocatedAmount: z.string().min(1),
  })).min(1),
});

/** API thanh toán M5: hóa đơn còn nợ, xem trước phân bổ (server tính), đối soát tạm ứng. */
export function registerPaymentRoutes(app: FastifyInstance, deps: PaymentsDeps): void {
  const pre = { preHandler: deps.requireAuth };

  app.get("/api/payments/outstanding", pre, async (request) => {
    const auth = authOf(request);
    const q = partyQuery.parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, async (c) => {
        const company = await resolvePaymentCompany(c, auth.tenantId, q.companyId);
        return listOutstandingInvoices(c, auth.tenantId,
          { companyId: company.id, partyType: q.partyType, partyId: q.party });
      }));
    } catch (error) { rethrowKernel(error); }
  });

  app.post("/api/payments/allocate-preview", pre, async (request) => {
    const auth = authOf(request);
    const body = partyQuery.extend({ amount: z.string().min(1) }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, async (c) => {
        const company = await resolvePaymentCompany(c, auth.tenantId, body.companyId);
        const invoices = await listOutstandingInvoices(c, auth.tenantId,
          { companyId: company.id, partyType: body.partyType, partyId: body.party });
        // Phân bổ tính ở server (P1); frontend chỉ hiển thị kết quả.
        return { invoices, ...allocatePayment(body.amount, invoices) };
      }));
    } catch (error) { rethrowKernel(error); }
  });

  app.get("/api/payments/unallocated", pre, async (request) => {
    const auth = authOf(request);
    const q = partyQuery.parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        listUnallocatedPayments(c, auth.tenantId,
          { companyId: q.companyId, partyType: q.partyType, partyId: q.party })));
    } catch (error) { rethrowKernel(error); }
  });

  app.get("/api/payments/aging", pre, async (request) => {
    const auth = authOf(request);
    const q = z.object({
      companyId: z.string().min(1), asOfDate: z.string().min(10),
      partyType: z.enum(["Customer", "Supplier"]).optional(),
    }).parse(request.query);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
        arApAging(c, auth.tenantId, {
          companyId: q.companyId, asOfDate: q.asOfDate,
          ...(q.partyType ? { partyType: q.partyType } : {}),
        })));
    } catch (error) { rethrowKernel(error); }
  });

  app.post("/api/payments/requests/:id/create-payment", pre, async (request, reply) => {
    const auth = authOf(request); guardWrite(auth);
    const { id } = request.params as { id: string };
    const body = z.object({
      accountCode: z.string().optional(), postingDate: z.string().optional(),
    }).parse(request.body ?? {});
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (c) =>
        createPaymentFromRequest(c, auth.tenantId, id, auth.userId, {
          ...(body.accountCode ? { accountCode: body.accountCode } : {}),
          ...(body.postingDate ? { postingDate: body.postingDate } : {}),
        }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });

  for (const action of ["reconcile", "unreconcile"] as const) {
    app.post(`/api/payments/:id/${action}`, pre, async (request) => {
      const auth = authOf(request); guardWrite(auth);
      const { id } = request.params as { id: string };
      const body = reconcileBody.parse(request.body);
      try {
        return ok(await withTenant(poolOf(deps), auth.tenantId, (c) =>
          (action === "reconcile" ? reconcilePayment : unreconcilePayment)(c, auth.tenantId, {
            paymentId: id, postingDate: body.postingDate, allocations: body.allocations,
          })));
      } catch (error) { rethrowKernel(error); }
    });
  }
}
