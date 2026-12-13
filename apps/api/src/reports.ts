import { KernelError } from "@hass/core";
import {
  createDeferredRevenue, dashboard, deleteReportView, generateDunning, listDeferredRevenue,
  listDunning, recognizeDeferredRevenue, exportReportCsv, getPrintData, getReportView, importBatch, listReportViews,
  parseCsv, parseXlsx, renderPrintHtml,
  runReport, saveReportView, withTenant, type ReportConfig,
} from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AuthContext } from "./app.js";

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
  requireAuth: (request: FastifyRequest) => Promise<void>;
}
const ok = <T>(data: T) => ({ ok: true, data, meta: {} });
const configSchema = z.object({
  doctype: z.string().min(1),
  columns: z.array(z.string().min(1)).min(1).max(30),
  filters: z.array(z.object({
    field: z.string().min(1),
    op: z.enum(["eq", "neq", "contains", "gte", "lte"]),
    value: z.string(),
  })).max(20).optional(),
  groupBy: z.string().optional(),
  sumField: z.string().optional(),
  docstatus: z.number().int().min(0).max(2).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
});

/** API report builder M9-T02: quyền report/export kiểm ở server theo DocType (§4.4). */
export function registerReportRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };
  const authOf = (request: FastifyRequest): AuthContext => {
    if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
    return request.auth;
  };
  const poolOf = (): Pool => {
    if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
    return deps.pool;
  };
  const guard = (auth: AuthContext, doctype: string, action: "report" | "export" | "print" | "create") => {
    const def = deps.doctypes.find((d) => d.name === doctype);
    if (!def) throw new ApiError("NOT_FOUND", `Không tìm thấy DocType ${doctype}`);
    const allowed = def.permissions.some((p) => auth.roles.includes(p.role) && p[action]);
    if (!allowed) {
      throw new ApiError("FORBIDDEN",
        action === "export" ? "Vai trò của bạn không có quyền xuất báo cáo này"
          : action === "print" ? "Vai trò của bạn không có quyền in chứng từ này"
          : "Vai trò của bạn không có quyền xem báo cáo này");
    }
  };
  const rethrow = (error: unknown): never => {
    if (error instanceof KernelError) {
      throw new ApiError(error.code as ApiError["code"], error.message, error.fields);
    }
    throw error;
  };
  const parseConfig = (body: unknown): ReportConfig => {
    const parsed = configSchema.parse(body);
    return {
      doctype: parsed.doctype, columns: parsed.columns,
      ...(parsed.filters ? { filters: parsed.filters } : {}),
      ...(parsed.groupBy ? { groupBy: parsed.groupBy } : {}),
      ...(parsed.sumField ? { sumField: parsed.sumField } : {}),
      ...(parsed.docstatus !== undefined ? { docstatus: parsed.docstatus } : {}),
      ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    };
  };

  app.post("/api/reports/run", pre, async (request) => {
    const auth = authOf(request);
    const config = parseConfig(request.body);
    guard(auth, config.doctype, "report");
    try {
      return ok(await withTenant(poolOf(), auth.tenantId, (c) => runReport(c, auth.tenantId, config)));
    } catch (error) { rethrow(error); }
  });
  app.post("/api/reports/export", pre, async (request, reply) => {
    const auth = authOf(request);
    const config = parseConfig(request.body);
    guard(auth, config.doctype, "export");
    try {
      const csv = await withTenant(poolOf(), auth.tenantId, (c) => exportReportCsv(c, auth.tenantId, config));
      return reply.header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="bao-cao.csv"`)
        .send(csv);
    } catch (error) { rethrow(error); }
  });
  app.get("/api/reports/views", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await withTenant(poolOf(), auth.tenantId,
      (c) => listReportViews(c, auth.tenantId, auth.userId, q["doctype"])));
  });
  app.post("/api/reports/views", pre, async (request, reply) => {
    const auth = authOf(request);
    const body = z.object({
      name: z.string().min(1), config: configSchema, isShared: z.boolean().optional(),
    }).parse(request.body);
    const config = parseConfig(body.config);
    guard(auth, config.doctype, "report");
    try {
      const data = await withTenant(poolOf(), auth.tenantId, (c) =>
        saveReportView(c, auth.tenantId, auth.userId, {
          name: body.name, config, ...(body.isShared !== undefined ? { isShared: body.isShared } : {}),
        }));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrow(error); }
  });
  app.get("/api/reports/views/:id", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    const view = await withTenant(poolOf(), auth.tenantId,
      (c) => getReportView(c, auth.tenantId, auth.userId, id));
    if (!view) throw new ApiError("NOT_FOUND", "Không tìm thấy view báo cáo");
    return ok(view);
  });
  app.delete("/api/reports/views/:id", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    await withTenant(poolOf(), auth.tenantId, (c) => deleteReportView(c, auth.tenantId, auth.userId, id));
    return ok({ deleted: id });
  });

  // M9-T03: print format HTML + PDF Playwright, letterhead theo company
  const printHtml = async (auth: AuthContext, doctype: string, name: string): Promise<string> => {
    guard(auth, doctype, "print");
    const def = deps.doctypes.find((d) => d.name === doctype) as DocTypeDef;
    const data = await withTenant(poolOf(), auth.tenantId,
      (c) => getPrintData(c, auth.tenantId, doctype, name));
    if (!data) throw new ApiError("NOT_FOUND", "Không tìm thấy chứng từ để in");
    return renderPrintHtml(def, data);
  };
  app.get("/api/print/:doctype/:name", pre, async (request, reply) => {
    const auth = authOf(request);
    const { doctype, name } = request.params as { doctype: string; name: string };
    const html = await printHtml(auth, decodeURIComponent(doctype), decodeURIComponent(name));
    return reply.header("content-type", "text/html; charset=utf-8").send(html);
  });
  app.get("/api/print/:doctype/:name/pdf", pre, async (request, reply) => {
    const auth = authOf(request);
    const { doctype, name } = request.params as { doctype: string; name: string };
    const html = await printHtml(auth, decodeURIComponent(doctype), decodeURIComponent(name));
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: "load" });
      const pdf = await page.pdf({ format: "A4", printBackground: true });
      return reply.header("content-type", "application/pdf")
        .header("content-disposition", `attachment; filename="${decodeURIComponent(name)}.pdf"`)
        .send(pdf);
    } finally {
      await browser.close();
    }
  });

  // M9-T04: import CSV/XLSX dry-run + COPY batch, quyền create theo DocType
  app.post("/api/import/:doctype", pre, async (request) => {
    const auth = authOf(request);
    const { doctype } = request.params as { doctype: string };
    const def = deps.doctypes.find((d) => d.name === decodeURIComponent(doctype));
    if (!def) throw new ApiError("NOT_FOUND", `Không tìm thấy DocType ${doctype}`);
    guard(auth, def.name, "create");
    const body = z.object({
      format: z.enum(["csv", "xlsx"]),
      content: z.string().min(1),
      dryRun: z.boolean().default(true),
    }).parse(request.body);
    let rows: Record<string, string>[];
    try {
      rows = body.format === "csv"
        ? parseCsv(body.content)
        : parseXlsx(Buffer.from(body.content, "base64"));
    } catch (error) {
      throw new ApiError("VALIDATION", error instanceof Error ? error.message : "File không đọc được");
    }
    if (rows.length > 100_000) {
      throw new ApiError("VALIDATION", "File vượt quá 100.000 dòng cho một lần import");
    }
    try {
      return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
        importBatch(c, auth.tenantId, def, rows, auth.userId, { dryRun: body.dryRun })));
    } catch (error) { rethrow(error); }
  });

  // M9-T05: dashboard KPI theo vai trò, số liệu từ sổ thật
  app.get("/api/dashboard", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
      dashboard(c, auth.tenantId, {
        companyId: q["companyId"] as string, roles: auth.roles,
        ...(q["asOfDate"] ? { asOfDate: q["asOfDate"] } : {}),
      })));
  });

  // M9-X1: doanh thu chưa thực hiện (chỉ tài chính)
  const guardFinance = (auth: AuthContext) => {
    if (!auth.roles.some((r) => r === "System Manager" || r === "Accountant")) {
      throw new ApiError("FORBIDDEN", "Chỉ Kế toán hoặc Quản trị hệ thống mới thực hiện được");
    }
  };
  app.post("/api/deferred-revenue", pre, async (request, reply) => {
    const auth = authOf(request); guardFinance(auth);
    const body = z.object({
      companyId: z.string().uuid(), invoiceName: z.string().min(1),
      amount: z.string(), startDate: z.string(), months: z.number().int().positive(),
    }).parse(request.body);
    try {
      const data = await withTenant(poolOf(), auth.tenantId, (c) =>
        createDeferredRevenue(c, auth.tenantId, body));
      return reply.status(201).send(ok(data));
    } catch (error) { rethrow(error); }
  });
  app.post("/api/deferred-revenue/recognize", pre, async (request) => {
    const auth = authOf(request); guardFinance(auth);
    const body = z.object({ companyId: z.string().uuid(), upToDate: z.string() }).parse(request.body);
    try {
      return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
        recognizeDeferredRevenue(c, auth.tenantId, body)));
    } catch (error) { rethrow(error); }
  });
  app.get("/api/deferred-revenue", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
      listDeferredRevenue(c, auth.tenantId, q["companyId"] as string)));
  });

  // M9-X2: nhắc nợ quá hạn
  app.post("/api/dunning/generate", pre, async (request) => {
    const auth = authOf(request); guardFinance(auth);
    const body = z.object({ companyId: z.string().uuid(), asOfDate: z.string() }).parse(request.body);
    return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
      generateDunning(c, auth.tenantId, body)));
  });
  app.get("/api/dunning", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    if (!q["companyId"]) throw new ApiError("VALIDATION", "Thiếu companyId", { companyId: "Bắt buộc" });
    return ok(await withTenant(poolOf(), auth.tenantId, (c) =>
      listDunning(c, auth.tenantId, q["companyId"] as string, q["asOfDate"])));
  });
}
