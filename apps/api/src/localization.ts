import { KernelError } from "@hass/core";
import {
  applyCoaTemplate, COA_TEMPLATES, getLocalizationSetting, listEInvoiceIssues,
  queueEInvoice, updateLocalizationSetting, withTenant,
} from "@hass/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";

/**
 * API localization VN M10-T06 [CẦN KẾ TOÁN XÁC NHẬN]: mẫu COA là khung cấu
 * hình chờ kế toán xác nhận; hóa đơn điện tử là hook queue qua outbox,
 * không gọi nhà cung cấp thật.
 */
interface Deps {
  pool?: Pool;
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
function requireRole(auth: AuthContext, roles: string[]): void {
  if (!roles.some((r) => auth.roles.includes(r))) {
    throw new ApiError("FORBIDDEN", `Cần vai trò: ${roles.join(" hoặc ")}`);
  }
}
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (err) {
    if (err instanceof KernelError) {
      throw new ApiError(err.code as ApiError["code"], err.message, err.fields);
    }
    throw err;
  }
}

export function registerLocalizationRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.get("/api/localization/coa-templates", pre, async (request) => {
    requireRole(authOf(request), ["System Manager", "Accountant"]);
    return { ok: true, meta: {}, data: COA_TEMPLATES.map((t) => ({
      code: t.code, label: t.label, status: t.status, note: t.note,
      accountCount: JSON.stringify(t.accounts).split('"number"').length - 1,
    })) };
  });

  app.get("/api/localization/setting", pre, async (request) => {
    const auth = authOf(request);
    requireRole(auth, ["System Manager", "Accountant"]);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (client) => getLocalizationSetting(client, auth.tenantId));
    return { ok: true, data, meta: {} };
  });

  app.put("/api/localization/setting", pre, async (request) => {
    const auth = authOf(request);
    requireRole(auth, ["System Manager"]);
    const body = z.object({
      locale: z.string().optional(), currency: z.string().length(3).optional(),
      dateFormat: z.string().optional(),
      einvoiceProvider: z.string().nullable().optional(),
      einvoiceConfig: z.record(z.string(), z.unknown()).optional(),
    }).parse(request.body);
    const patch = Object.fromEntries(
      Object.entries(body).filter(([, v]) => v !== undefined));
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (client) => updateLocalizationSetting(client, auth.tenantId, patch));
    return { ok: true, data, meta: {} };
  });

  app.post("/api/localization/apply-coa", pre, async (request) => {
    const auth = authOf(request);
    requireRole(auth, ["System Manager"]);
    const body = z.object({ companyId: z.string().uuid(), code: z.string() })
      .parse(request.body);
    const data = await run(() => withTenant(poolOf(deps), auth.tenantId,
      (client) => applyCoaTemplate(client, auth.tenantId, body.companyId, body.code)));
    return { ok: true, meta: {}, data: {
      created: data.created, code: data.template.code,
      status: data.template.status, note: data.template.note } };
  });

  app.post("/api/localization/einvoice/:invoiceId/queue", pre, async (request, reply) => {
    const auth = authOf(request);
    requireRole(auth, ["System Manager", "Accountant", "Sales User"]);
    const { invoiceId } = request.params as { invoiceId: string };
    const data = await run(() => withTenant(poolOf(deps), auth.tenantId,
      (client) => queueEInvoice(client, auth.tenantId, invoiceId)));
    return reply.status(201).send({ ok: true, data, meta: {} });
  });

  app.get("/api/localization/einvoice", pre, async (request) => {
    const auth = authOf(request);
    requireRole(auth, ["System Manager", "Accountant", "Sales User"]);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (client) => listEInvoiceIssues(client, auth.tenantId));
    return { ok: true, data, meta: {} };
  });
}
