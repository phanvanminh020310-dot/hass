import { KernelError } from "@hass/core";
import {
  approvePo, convertLeadToOpportunity, getDocument, getTradingSetting, mapDocument, mapTargetsFor,
  rejectPo, requestPoApproval, setTradingSetting, stockAvailability,
  withTenant,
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

const mapBody = z.object({
  sourceId: z.string().uuid(),
  targetDoctype: z.string().min(1),
  extraData: z.record(z.string(), z.unknown()).optional(),
  qtyByLine: z.record(z.string(), z.string()).optional(),
});
const settingBody = z.object({
  overDeliveryAllowancePercent: z.string().optional(),
  overBillingAllowancePercent: z.string().optional(),
  overReceiptAllowancePercent: z.string().optional(),
  creditLimitAction: z.enum(["Block", "Warn", "Ignore"]).optional(),
  poApprovalThreshold: z.string().optional(),
});

/** API mua/bán M7: tạo chứng từ từ nguồn (§4.10), cấu hình, sơ đồ liên kết. */
export function registerTradingRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.post("/api/map", pre, async (request, reply) => {
    const auth = authOf(request);
    const body = mapBody.parse(request.body);
    try {
      const doc = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        mapDocument(client, auth.tenantId, {
          sourceId: body.sourceId, targetDoctype: body.targetDoctype,
          ownerId: auth.userId,
          ...(body.extraData ? { extraData: body.extraData } : {}),
          ...(body.qtyByLine ? { qtyByLine: body.qtyByLine } : {}),
        }));
      return reply.status(201).send({ ok: true, data: doc, meta: {} });
    } catch (error) {
      rethrow(error);
    }
  });

  app.get("/api/map/targets/:doctype", pre, async (request) => {
    authOf(request);
    const { doctype } = request.params as { doctype: string };
    return { ok: true, data: mapTargetsFor(doctype), meta: {} };
  });

  app.get("/api/trading/settings", pre, async (request) => {
    const auth = authOf(request);
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      getTradingSetting(client, auth.tenantId));
    return { ok: true, data, meta: {} };
  });

  app.put("/api/trading/settings", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.includes("System Manager")) {
      throw new ApiError("FORBIDDEN", "Chỉ System Manager sửa cấu hình mua/bán");
    }
    const body = settingBody.parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      setTradingSetting(client, auth.tenantId,
        Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))));
    return { ok: true, data, meta: {} };
  });

  app.get("/api/stock/availability", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["item"] || !q["warehouse"] || !q["company"]) {
      throw new ApiError("VALIDATION",
        "Thiếu tham số item/warehouse/company",
        { item: "Bắt buộc", warehouse: "Bắt buộc", company: "Bắt buộc" });
    }
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        stockAvailability(client, auth.tenantId,
          q["item"] as string, q["warehouse"] as string, q["company"] as string));
      return { ok: true, data, meta: {} };
    } catch (error) {
      rethrow(error);
    }
  });

  for (const [path, fn] of [
    ["request-approval", requestPoApproval],
    ["approve", approvePo],
    ["reject", rejectPo],
  ] as const) {
    app.post(`/api/purchase-orders/:id/${path}`, pre, async (request) => {
      const auth = authOf(request);
      const { id } = request.params as { id: string };
      try {
        const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
          fn(client, auth.tenantId, id, { id: auth.userId, roles: auth.roles }));
        return { ok: true, data, meta: {} };
      } catch (error) {
        rethrow(error);
      }
    });
  }

  app.post("/api/leads/:id/convert", pre, async (request, reply) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    const body = z.object({
      company: z.string().optional(),
      opportunityAmount: z.string().optional(),
      probability: z.string().optional(),
    }).parse(request.body ?? {});
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        convertLeadToOpportunity(client, auth.tenantId, id, auth.userId,
          Object.fromEntries(
            Object.entries(body).filter(([, v]) => v !== undefined))));
      return reply.status(201).send({ ok: true, data, meta: {} });
    } catch (error) {
      rethrow(error);
    }
  });

  // Sơ đồ liên kết: chứng từ nguồn/đích quanh một chứng từ (document_link).
  app.get("/api/documents/:id/links", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const doc = await getDocument(client, auth.tenantId, id);
        const outgoing = await client.query(
          `SELECT DISTINCT d.doctype, d.id, d.name, d.docstatus, d.data->>'status' AS status
           FROM document_link l
           JOIN document d ON d.tenant_id = l.tenant_id AND d.id = l.to_id
           WHERE l.tenant_id = $1 AND l.from_id = $2 ORDER BY d.name`,
          [auth.tenantId, id]);
        const incoming = await client.query(
          `SELECT DISTINCT d.doctype, d.id, d.name, d.docstatus, d.data->>'status' AS status
           FROM document_link l
           JOIN document d ON d.tenant_id = l.tenant_id AND d.id = l.from_id
           WHERE l.tenant_id = $1 AND l.to_id = $2 ORDER BY d.name`,
          [auth.tenantId, id]);
        return {
          document: { doctype: doc.doctype, id: doc.id, name: doc.name },
          sources: incoming.rows, targets: outgoing.rows,
          mapTargets: mapTargetsFor(doc.doctype),
        };
      });
      return { ok: true, data, meta: {} };
    } catch (error) {
      rethrow(error);
    }
  });
}
