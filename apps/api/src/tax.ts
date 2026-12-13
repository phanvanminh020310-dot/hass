import {
  applyTaxTemplate, createItemTax, createPricingRule, createReturnInvoice,
  createTaxTemplate, createWithholdingCategory, evaluatePricingForTenant,
  createPaymentTermsTemplate, listItemTaxes, listPricingRules, listTaxTemplates,
  listWithholdingCategories,
  withTenant, type InvoiceKind,
} from "@hass/db";
import { calculateTaxes } from "@hass/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, guardAccountingWrite, poolOf, rethrowKernel, type AccountingDeps } from "./accounting.js";

const ok = <T>(data: T) => ({ ok: true, data, meta: {} });
const clean = <T>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;
const taxRowSchema = z.object({
  chargeType: z.enum(["ON_NET_TOTAL", "ON_PREVIOUS_ROW_AMOUNT", "ON_PREVIOUS_ROW_TOTAL", "ACTUAL"]),
  rate: z.string().optional(), amount: z.string().optional(), rowId: z.number().int().optional(),
  accountHead: z.string().optional(), description: z.string().optional(),
  includedInPrintRate: z.boolean().optional(), addDeduct: z.enum(["Add", "Deduct"]).optional(),
});

/** API thuế M4-T02: template, item tax, withholding, áp template tính totals server. */
export function registerTaxRoutes(app: FastifyInstance, deps: AccountingDeps): void {
  const pre = { preHandler: deps.requireAuth };
  app.get("/api/tax/templates", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listTaxTemplates(c, auth.tenantId, q["kind"])));
  });
  app.post("/api/tax/templates", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ name: z.string().min(1), kind: z.string().optional(),
      companyId: z.string().uuid().optional(), isDefault: z.boolean().optional(),
      rows: z.array(taxRowSchema) }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createTaxTemplate(c, auth.tenantId, clean(body)));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/tax/apply", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ template: z.string().min(1), precision: z.number().int().optional(),
      items: z.array(z.object({ qty: z.string(), rate: z.string(),
        discountPercent: z.string().optional(), discountAmount: z.string().optional() })) })
      .parse(request.body);
    try {
      return ok(await withTenant(poolOf(deps), auth.tenantId,
        (c) => applyTaxTemplate(c, auth.tenantId, body.template, clean(body.items), body.precision ?? 2)));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/tax/item-taxes", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listItemTaxes(c, auth.tenantId, q["itemCode"] ?? "")));
  });
  app.post("/api/tax/item-taxes", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ itemCode: z.string().min(1), accountHead: z.string().min(1),
      rate: z.string() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createItemTax(c, auth.tenantId, body));
    return reply.status(201).send(ok(data));
  });
  app.get("/api/tax/withholding", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listWithholdingCategories(c, auth.tenantId)));
  });
  app.post("/api/tax/withholding", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ name: z.string().min(1), rate: z.string(),
      accountHead: z.string().optional(), threshold: z.string().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createWithholdingCategory(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });

  // M4-T07: tạo credit/debit note từ hóa đơn gốc
  app.post("/api/invoices/return", pre, async (request, reply) => {
    const auth = authOf(request);
    const body = z.object({ kind: z.enum(["Sales Invoice", "Purchase Invoice"]),
      originalId: z.string().uuid(), postingDate: z.string().optional() }).parse(request.body);
    try {
      const doc = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createReturnInvoice(c, auth.tenantId, body.kind as InvoiceKind,
          body.originalId, auth.userId, body.postingDate));
      return reply.status(201).send(ok(doc));
    } catch (error) { rethrowKernel(error); }
  });

  // M4-T08: Pricing Rule + evaluate kèm explain
  app.get("/api/pricing/rules", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listPricingRules(c, auth.tenantId)));
  });
  app.post("/api/pricing/rules", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ name: z.string().min(1), priority: z.number().int(),
      itemCode: z.string().optional(), itemGroup: z.string().optional(),
      customer: z.string().optional(), priceList: z.string().optional(),
      minQty: z.string().optional(), maxQty: z.string().optional(),
      validFrom: z.string().optional(), validUpto: z.string().optional(),
      rate: z.string().optional(), discountPercent: z.string().optional(),
      discountAmount: z.string().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createPricingRule(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.post("/api/pricing/evaluate", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ itemCode: z.string().min(1), itemGroup: z.string().optional(),
      customer: z.string().optional(), priceList: z.string().optional(),
      qty: z.string(), date: z.string(), baseRate: z.string() }).parse(request.body);
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => evaluatePricingForTenant(c, auth.tenantId, clean(body))));
  });

  // M4-T09: xem trước tổng hóa đơn tính ở server (frontend không tính tiền, P1)
  app.post("/api/invoices/calculate", pre, async (request) => {
    authOf(request);
    const body = z.object({
      items: z.array(z.object({ qty: z.string(), rate: z.string(),
        discountPercent: z.string().optional() })),
      taxes: z.array(taxRowSchema),
      discountAmount: z.string().optional(),
    }).parse(request.body);
    return ok(calculateTaxes(clean(body)));
  });

  // M4-X1: Payment Terms Template
  app.post("/api/payment-terms", pre, async (request, reply) => {
    const auth = authOf(request); guardAccountingWrite(auth);
    const body = z.object({ name: z.string().min(1),
      rows: z.array(z.object({ portion: z.string(), dueDays: z.number().int(),
        description: z.string().optional() })) }).parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createPaymentTermsTemplate(c, auth.tenantId,
          { name: body.name, rows: body.rows.map((r) => clean(r)) }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
}
