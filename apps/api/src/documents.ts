import { documentPermissions, evaluate, KernelError, type PermissionAction } from "@hass/core";
import {
  addAttachment, addComment, amendDocument, cancelDocument, createDocument,
  documentCollabSummary, getDocument, listAudit, listChildren, listComments,
  queryDocuments, saveDocument, submitDocument, syncChildren, updateSubmittedFields,
  withTenant, type DocumentRecord, type ListFilter,
} from "@hass/db";
import { buildFormLayout, buildListColumns, buildStandardFilters, type DocTypeDef } from "@hass/meta";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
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
function defOf(deps: Deps, name: string): DocTypeDef {
  const def = deps.doctypes.find((d) => d.name === name);
  if (!def) throw new ApiError("NOT_FOUND", `DocType không tồn tại: ${name}`);
  return def;
}
function userOf(auth: AuthContext) {
  return { id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions };
}
function guard(auth: AuthContext, def: DocTypeDef, doc: DocumentRecord | null, action: PermissionAction): void {
  const result = evaluate(
    userOf(auth), def,
    doc ? { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data } : null,
    action,
  );
  if (!result.allowed) throw new ApiError("FORBIDDEN", result.reason ?? "Không có quyền thực hiện thao tác này");
}
function present(auth: AuthContext, def: DocTypeDef, doc: DocumentRecord) {
  return {
    ...doc,
    permissions: documentPermissions(userOf(auth), def, {
      docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data,
    }),
  };
}
function rethrowKernel(error: unknown): never {
  if (error instanceof KernelError) {
    throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
  }
  throw error;
}

const dataBody = z.object({
  data: z.record(z.string(), z.unknown()),
  children: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(),
});
const saveBody = z.object({
  data: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  children: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(),
});

/** API chứng từ động theo metadata (M2): list/CRUD/lifecycle/collab, quyền ở server (§4.4). */
/** Đồng bộ dòng con, server tính thành tiền amount = qty × rate (P1/P3). */
async function syncChildrenWithTotals(
  client: Parameters<typeof syncChildren>[0], tenantId: string, docId: string,
  children: Record<string, Record<string, unknown>[]>,
): Promise<void> {
  for (const [fieldname, rows] of Object.entries(children)) {
    const computed: Record<string, unknown>[] = rows.map((r) => {
      const qty = typeof r["qty"] === "string" ? r["qty"] : "";
      const rate = typeof r["rate"] === "string" ? r["rate"] : "";
      const amount = /^-?\d+(\.\d+)?$/.test(qty) && /^-?\d+(\.\d+)?$/.test(rate)
        ? new Decimal(qty).times(rate).toString()
        : String(r["amount"] ?? "");
      return { ...r, amount };
    });
    await syncChildren(client, tenantId, docId, fieldname,
      computed.map((r) => ({ ...(typeof r["id"] === "string" ? { id: r["id"] } : {}), data: r })));
  }
}

export function registerDocumentRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.get("/api/meta", pre, async () => ({
    ok: true,
    data: deps.doctypes.filter((d) => !d.isChild).map((d) => ({ name: d.name, module: d.module })),
    meta: {},
  }));

  app.get("/api/meta/:doctype", pre, async (request) => {
    const def = defOf(deps, (request.params as { doctype: string }).doctype);
    return {
      ok: true,
      data: {
        def,
        columns: buildListColumns(def),
        filters: buildStandardFilters(def),
        layout: buildFormLayout(def),
        childDefs: deps.doctypes.filter((d) =>
          def.fields.some((f) => f.fieldtype === "Table" && f.options === d.name)),
      },
      meta: {},
    };
  });

  app.get("/api/:doctype", pre, async (request) => {
    const auth = authOf(request);
    const def = defOf(deps, (request.params as { doctype: string }).doctype);
    const q = request.query as Record<string, string | undefined>;
    let filters: ListFilter[] = [];
    if (q["filters"]) {
      try {
        filters = z.array(z.object({
          field: z.string(), op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "in"]),
          value: z.union([z.string(), z.array(z.string())]),
        })).parse(JSON.parse(q["filters"]));
      } catch {
        throw new ApiError("VALIDATION", "filters không hợp lệ", { filters: "JSON không đúng định dạng" });
      }
    }
    try {
      const page = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        queryDocuments(client, auth.tenantId, def.name, {
          filters,
          ...(q["search"] ? { search: q["search"] } : {}),
          ...(q["cursor"] ? { cursor: q["cursor"] } : {}),
          ...(q["sort"] ? { sort: { field: q["sort"], direction: q["dir"] === "asc" ? "asc" as const : "desc" as const } } : {}),
          limit: Math.min(Number(q["limit"] ?? 50) || 50, 200),
          userPermissions: auth.userPermissions,
        }),
      );
      const visible = page.rows.filter((doc) =>
        evaluate(userOf(auth), def, { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data }, "read").allowed);
      return {
        ok: true,
        data: visible.map((doc) => present(auth, def, doc)),
        meta: {
          nextCursor: page.nextCursor,
          permissions: { can_create: evaluate(userOf(auth), def, null, "create").allowed },
        },
      };
    } catch (error) {
      rethrowKernel(error);
    }
  });

  app.post("/api/:doctype", pre, async (request, reply) => {
    const auth = authOf(request);
    const def = defOf(deps, (request.params as { doctype: string }).doctype);
    guard(auth, def, null, "create");
    const body = dataBody.parse(request.body);
    try {
      const doc = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const created = await createDocument(client, auth.tenantId, def, body.data, auth.userId);
        await syncChildrenWithTotals(client, auth.tenantId, created.id, body.children ?? {});
        return created;
      });
      return reply.status(201).send({ ok: true, data: present(auth, def, doc), meta: {} });
    } catch (error) {
      rethrowKernel(error);
    }
  });

  app.get("/api/:doctype/:id", pre, async (request) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(deps, doctype);
    try {
      const result = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const doc = await getDocument(client, auth.tenantId, id);
        guard(auth, def, doc, "read");
        const children: Record<string, unknown[]> = {};
        const childrenTotals: Record<string, Record<string, string>> = {};
        for (const field of def.fields.filter((f) => f.fieldtype === "Table")) {
          const rows = await listChildren(client, auth.tenantId, id, field.fieldname);
          children[field.fieldname] = rows;
          const totals: Record<string, Decimal> = {};
          for (const row of rows) {
            for (const key of ["qty", "amount", "debit", "credit"]) {
              const value = row.data[key];
              if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) {
                totals[key] = (totals[key] ?? new Decimal(0)).plus(value);
              }
            }
          }
          childrenTotals[field.fieldname] = Object.fromEntries(
            Object.entries(totals).map(([k, v]) => [k, v.toString()]),
          );
        }
        return { ...present(auth, def, doc), children, childrenTotals };
      });
      return { ok: true, data: result, meta: {} };
    } catch (error) {
      rethrowKernel(error);
    }
  });

  app.patch("/api/:doctype/:id", pre, async (request) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(deps, doctype);
    const body = saveBody.parse(request.body);
    try {
      const doc = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const current = await getDocument(client, auth.tenantId, id);
        guard(auth, def, current, "write");
        const saved = current.docstatus === 1
          ? await updateSubmittedFields(client, auth.tenantId, def, id, body.data)
          : await saveDocument(client, auth.tenantId, def, id, body.data, body.version);
        for (const [fieldname, rows] of Object.entries(body.children ?? {})) {
          // Server tính thành tiền dòng (P1): amount = qty × rate bằng Decimal (P3).
          const computed: Record<string, unknown>[] = rows.map((r) => {
            const qty = typeof r["qty"] === "string" ? r["qty"] : "";
            const rate = typeof r["rate"] === "string" ? r["rate"] : "";
            const amount = /^-?\d+(\.\d+)?$/.test(qty) && /^-?\d+(\.\d+)?$/.test(rate)
              ? new Decimal(qty).times(rate).toString()
              : String(r["amount"] ?? "");
            return { ...r, amount };
          });
          await syncChildren(client, auth.tenantId, id, fieldname,
            computed.map((r) => ({ ...(typeof r["id"] === "string" ? { id: r["id"] } : {}), data: r })));
        }
        return saved;
      });
      return { ok: true, data: present(auth, def, doc), meta: {} };
    } catch (error) {
      rethrowKernel(error);
    }
  });

  for (const action of ["submit", "cancel", "amend"] as const) {
    app.post(`/api/:doctype/:id/${action}`, pre, async (request) => {
      const auth = authOf(request);
      const { doctype, id } = request.params as { doctype: string; id: string };
      const def = defOf(deps, doctype);
      try {
        const doc = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
          const current = await getDocument(client, auth.tenantId, id);
          guard(auth, def, current, action);
          if (action === "submit") return submitDocument(client, auth.tenantId, def, id);
          if (action === "cancel") return cancelDocument(client, auth.tenantId, def, id);
          return amendDocument(client, auth.tenantId, def, id, auth.userId);
        });
        return { ok: true, data: present(auth, def, doc), meta: {} };
      } catch (error) {
        rethrowKernel(error);
      }
    });
  }

  app.get("/api/:doctype/:id/timeline", pre, async (request) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(deps, doctype);
    const data = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      const doc = await getDocument(client, auth.tenantId, id);
      guard(auth, def, doc, "read");
      const ref = { doctype: def.name, documentId: id };
      const comments = await listComments(client, auth.tenantId, ref);
      const audit = await listAudit(client, auth.tenantId, def.name, id);
      const summary = await documentCollabSummary(client, auth.tenantId, ref);
      const attachments = (
        await client.query(
          `SELECT id, file_name, content_type, size_bytes, created_at FROM document_attachment
           WHERE tenant_id = $1 AND document_id = $2 ORDER BY created_at`,
          [auth.tenantId, id],
        )
      ).rows;
      return { comments, audit, summary, attachments };
    });
    return { ok: true, data, meta: {} };
  });

  app.post("/api/:doctype/:id/comments", pre, async (request, reply) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(deps, doctype);
    const body = z.object({ body: z.string().min(1) }).parse(request.body);
    const commentId = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      const doc = await getDocument(client, auth.tenantId, id);
      guard(auth, def, doc, "read");
      return addComment(client, auth.tenantId, { doctype: def.name, documentId: id }, auth.userId, body.body);
    });
    return reply.status(201).send({ ok: true, data: { id: commentId }, meta: {} });
  });

  app.post("/api/:doctype/:id/attachments", pre, async (request, reply) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(deps, doctype);
    const body = z.object({
      fileName: z.string().min(1), contentType: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
    }).parse(request.body);
    const attachmentId = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      const doc = await getDocument(client, auth.tenantId, id);
      guard(auth, def, doc, "write");
      return addAttachment(client, auth.tenantId, { doctype: def.name, documentId: id }, {
        ...body, storageKey: `${auth.tenantId}/${id}/${body.fileName}`, uploadedBy: auth.userId,
      });
    });
    return reply.status(201).send({ ok: true, data: { id: attachmentId }, meta: {} });
  });

  // Tìm bản ghi cho Link field: Company/Site từ bảng danh mục, còn lại từ document.
  app.get("/api/link/:doctype", pre, async (request) => {
    const auth = authOf(request);
    const { doctype } = request.params as { doctype: string };
    const search = (request.query as Record<string, string | undefined>)["search"] ?? "";
    const rows = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      if (doctype === "Account") {
        const r = await client.query<{ id: string; account_number: string; name: string }>(
          `SELECT id, account_number, name FROM account
           WHERE tenant_id = $1 AND NOT is_group AND (account_number ILIKE $2 OR name ILIKE $2)
           ORDER BY path LIMIT 20`, [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.account_number, label: `${row.account_number} - ${row.name}`, id: row.id }));
      }
      if (doctype === "Cost Center") {
        const r = await client.query<{ id: string; code: string; name: string }>(
          `SELECT id, code, name FROM cost_center
           WHERE tenant_id = $1 AND NOT is_group AND (code ILIKE $2 OR name ILIKE $2)
           ORDER BY path LIMIT 20`, [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.code, label: `${row.code} - ${row.name}`, id: row.id }));
      }
      if (doctype === "Currency") {
        const r = await client.query<{ id: string; code: string; name: string }>(
          "SELECT id, code, name FROM currency WHERE tenant_id = $1 AND (code ILIKE $2 OR name ILIKE $2) ORDER BY code LIMIT 20",
          [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.code, label: `${row.code} - ${row.name}`, id: row.id }));
      }
      if (doctype === "Customer" || doctype === "Supplier") {
        const table = doctype === "Customer" ? "customer" : "supplier";
        const r = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM ${table} WHERE tenant_id = $1 AND NOT disabled AND name ILIKE $2 ORDER BY name LIMIT 20`,
          [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.name, label: row.name, id: row.id }));
      }
      if (doctype === "Item") {
        const r = await client.query<{ id: string; item_code: string; name: string }>(
          `SELECT id, item_code, name FROM item
           WHERE tenant_id = $1 AND NOT disabled AND (item_code ILIKE $2 OR name ILIKE $2)
           ORDER BY item_code LIMIT 20`, [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.item_code, label: `${row.item_code} - ${row.name}`, id: row.id }));
      }
      if (doctype === "UOM") {
        const r = await client.query<{ id: string; name: string }>(
          "SELECT id, name FROM uom WHERE tenant_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 20",
          [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.name, label: row.name, id: row.id }));
      }
      if (doctype === "Warehouse") {
        const r = await client.query<{ id: string; code: string; name: string }>(
          `SELECT id, code, name FROM warehouse
           WHERE tenant_id = $1 AND NOT is_group AND NOT disabled
             AND (code ILIKE $2 OR name ILIKE $2) ORDER BY path LIMIT 20`,
          [auth.tenantId, `%${search}%`]);
        return r.rows.map((row) => ({ value: row.code, label: `${row.code} - ${row.name}`, id: row.id }));
      }
      if (doctype === "Company" || doctype === "Site") {
        const table = doctype === "Company" ? "company" : "site";
        const r = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM ${table} WHERE tenant_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 20`,
          [auth.tenantId, `%${search}%`],
        );
        return r.rows.map((row) => ({ value: row.name, label: row.name, id: row.id }));
      }
      const def = defOf(deps, doctype);
      const page = await queryDocuments(client, auth.tenantId, def.name, {
        search, limit: 20, userPermissions: auth.userPermissions,
      });
      return page.rows.map((doc) => ({
        value: doc.name,
        label: String(doc.data[def.titleField] ?? doc.name),
        id: doc.id,
      }));
    });
    return { ok: true, data: rows, meta: {} };
  });
}
