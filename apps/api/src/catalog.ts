import {
  convertQty, createAddress, createContact, createCustomer, createItem, createItemGroup,
  createItemPrice, createPriceList, createSupplier, createUom, createUomConversion,
  getItemPrice, listAddresses, listContacts, listCustomers, listItemGroups, listItems,
  listSuppliers, listUoms, withTenant,
} from "@hass/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, poolOf, rethrowKernel, type AccountingDeps } from "./accounting.js";
import { ApiError } from "./errors.js";

const ok = <T>(data: T) => ({ ok: true, data, meta: {} });
const clean = <T>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;
function guardCatalogWrite(roles: string[]): void {
  if (!roles.some((r) => ["System Manager", "Accountant", "Sales User", "Stock User"].includes(r))) {
    throw new ApiError("FORBIDDEN", "Không có quyền sửa danh mục hàng hóa");
  }
}

/** API danh mục M4-T03: Item/UoM/Item Group/Price List. */
export function registerCatalogRoutes(app: FastifyInstance, deps: AccountingDeps): void {
  const pre = { preHandler: deps.requireAuth };
  app.get("/api/catalog/items", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listItems(c, auth.tenantId)));
  });
  app.post("/api/catalog/items", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ itemCode: z.string().min(1), name: z.string().min(1),
      itemGroup: z.string().optional(), stockUom: z.string().optional(),
      isStockItem: z.boolean().optional(), valuationMethod: z.string().optional(),
      incomeAccount: z.string().optional(), expenseAccount: z.string().optional() })
      .parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createItem(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.get("/api/catalog/item-groups", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listItemGroups(c, auth.tenantId)));
  });
  app.post("/api/catalog/item-groups", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ name: z.string().min(1), parentId: z.string().uuid().optional() })
      .parse(request.body);
    try {
      const data = await withTenant(poolOf(deps), auth.tenantId,
        (c) => createItemGroup(c, auth.tenantId, clean(body)));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrowKernel(error); }
  });
  app.get("/api/catalog/uoms", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listUoms(c, auth.tenantId)));
  });
  app.post("/api/catalog/uoms", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ name: z.string().min(1), symbol: z.string().optional() })
      .parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createUom(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.post("/api/catalog/uom-conversions", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ fromUom: z.string().min(1), toUom: z.string().min(1),
      factor: z.string() }).parse(request.body);
    try {
      await withTenant(poolOf(deps), auth.tenantId,
        (c) => createUomConversion(c, auth.tenantId, body));
      return reply.status(201).send(ok(body));
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/catalog/convert-qty", pre, async (request) => {
    const auth = authOf(request);
    const body = z.object({ qty: z.string(), fromUom: z.string(), toUom: z.string() })
      .parse(request.body);
    try {
      const converted = await withTenant(poolOf(deps), auth.tenantId,
        (c) => convertQty(c, auth.tenantId, body.qty, body.fromUom, body.toUom));
      return ok({ qty: converted, fromUom: body.fromUom, toUom: body.toUom });
    } catch (error) { rethrowKernel(error); }
  });
  app.post("/api/catalog/price-lists", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ name: z.string().min(1), currency: z.string().optional(),
      buying: z.boolean().optional(), selling: z.boolean().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createPriceList(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.post("/api/catalog/item-prices", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ itemCode: z.string().min(1), priceList: z.string().min(1),
      rate: z.string(), uom: z.string().optional(),
      validFrom: z.string().optional(), validUpto: z.string().optional() }).parse(request.body);
    await withTenant(poolOf(deps), auth.tenantId,
      (c) => createItemPrice(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(body));
  });
  app.get("/api/catalog/item-price", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    const rate = await withTenant(poolOf(deps), auth.tenantId,
      (c) => getItemPrice(c, auth.tenantId, q["itemCode"] ?? "", q["priceList"] ?? "",
        q["date"] ?? new Date().toISOString().slice(0, 10)));
    return ok({ rate });
  });

  // M4-T04: Customer/Supplier/Address/Contact
  app.get("/api/parties/customers", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listCustomers(c, auth.tenantId)));
  });
  app.post("/api/parties/customers", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ name: z.string().min(1), taxId: z.string().optional(),
      customerGroup: z.string().optional(), creditLimit: z.string().optional(),
      defaultPriceList: z.string().optional(), paymentTerms: z.string().optional(),
      receivableAccount: z.string().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createCustomer(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.get("/api/parties/suppliers", pre, async (request) => {
    const auth = authOf(request);
    return ok(await withTenant(poolOf(deps), auth.tenantId, (c) => listSuppliers(c, auth.tenantId)));
  });
  app.post("/api/parties/suppliers", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ name: z.string().min(1), taxId: z.string().optional(),
      supplierGroup: z.string().optional(), defaultPriceList: z.string().optional(),
      paymentTerms: z.string().optional(), payableAccount: z.string().optional() })
      .parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createSupplier(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.get("/api/parties/addresses", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listAddresses(c, auth.tenantId, q["partyType"] ?? "", q["partyName"] ?? "")));
  });
  app.post("/api/parties/addresses", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ partyType: z.string(), partyName: z.string().min(1),
      title: z.string().optional(), addressLine: z.string().optional(),
      city: z.string().optional(), isPrimary: z.boolean().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createAddress(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
  app.get("/api/parties/contacts", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(deps), auth.tenantId,
      (c) => listContacts(c, auth.tenantId, q["partyType"] ?? "", q["partyName"] ?? "")));
  });
  app.post("/api/parties/contacts", pre, async (request, reply) => {
    const auth = authOf(request); guardCatalogWrite(auth.roles);
    const body = z.object({ partyType: z.string(), partyName: z.string().min(1),
      name: z.string().min(1), email: z.string().optional(), phone: z.string().optional(),
      isPrimary: z.boolean().optional() }).parse(request.body);
    const data = await withTenant(poolOf(deps), auth.tenantId,
      (c) => createContact(c, auth.tenantId, clean(body)));
    return reply.status(201).send(ok(data));
  });
}
