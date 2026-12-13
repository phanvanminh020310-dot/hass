import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

/** Report builder M9-T02: chọn cột/filter/group by trên document kernel,
 * tổng hợp Decimal phía server (P1/P3), saved views lưu server theo user. */
export type ReportFilterOp = "eq" | "neq" | "contains" | "gte" | "lte";
export interface ReportFilter { field: string; op: ReportFilterOp; value: string }
export interface ReportConfig {
  doctype: string;
  columns: string[];
  filters?: ReportFilter[];
  groupBy?: string;
  sumField?: string;
  docstatus?: number;
  limit?: number;
}
export interface ReportResult {
  columns: string[];
  rows: Record<string, string>[];
  groups: { key: string; count: number; sum: string }[];
}
export interface ReportView {
  id: string; name: string; doctype: string; config: ReportConfig; isShared: boolean;
}

const FIELD_RE = /^[a-z][a-z0-9_]*$/;
const SYSTEM_FIELDS = new Set(["name", "docstatus", "owner_id"]);
function checkField(field: string): string {
  if (!FIELD_RE.test(field)) {
    throw new KernelError("VALIDATION", `Tên trường báo cáo không hợp lệ: ${field}`, { field: "Không hợp lệ" });
  }
  return field;
}
/** Biểu thức SQL lấy giá trị trường: cột hệ thống hoặc data JSONB (field đã whitelist regex). */
function fieldExpr(field: string): string {
  checkField(field);
  if (field === "name") return "name";
  if (field === "docstatus") return "docstatus::text";
  if (field === "owner_id") return "owner_id";
  return `data->>'${field}'`;
}

export async function runReport(
  client: PoolClient, tenantId: string, config: ReportConfig,
): Promise<ReportResult> {
  if (!config.doctype || config.columns.length === 0) {
    throw new KernelError("VALIDATION", "Báo cáo cần DocType và ít nhất một cột", { columns: "Bắt buộc" });
  }
  const columns = config.columns.map(checkField);
  const params: unknown[] = [tenantId, config.doctype];
  const where: string[] = ["tenant_id=$1", "doctype=$2"];
  if (config.docstatus !== undefined) {
    params.push(config.docstatus);
    where.push(`docstatus=$${params.length}`);
  }
  for (const filter of config.filters ?? []) {
    const expr = fieldExpr(filter.field);
    params.push(filter.value);
    const p = `$${params.length}`;
    if (filter.op === "eq") where.push(`${expr} = ${p}`);
    else if (filter.op === "neq") where.push(`${expr} IS DISTINCT FROM ${p}`);
    else if (filter.op === "contains") where.push(`${expr} ILIKE '%' || ${p} || '%'`);
    else if (filter.op === "gte") where.push(`(${expr})::numeric >= (${p})::numeric`);
    else if (filter.op === "lte") where.push(`(${expr})::numeric <= (${p})::numeric`);
    else throw new KernelError("VALIDATION", `Toán tử lọc không hợp lệ: ${filter.op as string}`);
  }
  const limit = Math.min(Math.max(config.limit ?? 1000, 1), 5000);
  params.push(limit);
  const selectCols = columns.map((c, i) => `${fieldExpr(c)} AS c${i}`).join(", ");
  const r = await client.query<Record<string, string | null>>(
    `SELECT ${selectCols} FROM document WHERE ${where.join(" AND ")} ORDER BY name LIMIT $${params.length}`,
    params);
  const rows = r.rows.map((row) => {
    const out: Record<string, string> = {};
    columns.forEach((c, i) => { out[c] = row[`c${i}`] ?? ""; });
    return out;
  });

  let groups: ReportResult["groups"] = [];
  if (config.groupBy) {
    const groupExpr = fieldExpr(config.groupBy);
    const sumExpr = config.sumField
      ? `COALESCE(SUM((${fieldExpr(config.sumField)})::numeric),0)::text`
      : `'0'::text`;
    const g = await client.query<{ key: string | null; count: string; sum: string }>(
      `SELECT ${groupExpr} AS key, COUNT(*)::text AS count, ${sumExpr} AS sum
       FROM document WHERE ${where.join(" AND ")}
       GROUP BY ${groupExpr} ORDER BY ${groupExpr}`,
      params.slice(0, -1));
    groups = g.rows.map((row) => ({
      key: row.key ?? "", count: Number(row.count), sum: new Decimal(row.sum).toFixed(4),
    }));
  }
  return { columns, rows, groups };
}

const csvCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export async function exportReportCsv(
  client: PoolClient, tenantId: string, config: ReportConfig,
): Promise<string> {
  const result = await runReport(client, tenantId, { ...config, limit: config.limit ?? 5000 });
  const lines = [result.columns.map(csvCell).join(",")];
  for (const row of result.rows) {
    lines.push(result.columns.map((c) => csvCell(row[c] ?? "")).join(","));
  }
  return lines.join("\n");
}

interface ViewRow { id: string; name: string; doctype: string; config: ReportConfig; is_shared: boolean }
const toView = (r: ViewRow): ReportView =>
  ({ id: r.id, name: r.name, doctype: r.doctype, config: r.config, isShared: r.is_shared });

export async function saveReportView(
  client: PoolClient, tenantId: string, userId: string,
  input: { name: string; config: ReportConfig; isShared?: boolean },
): Promise<ReportView> {
  if (!input.name.trim()) throw new KernelError("VALIDATION", "Tên view không được trống", { name: "Bắt buộc" });
  const r = await client.query<ViewRow>(
    `INSERT INTO report_view (tenant_id, user_id, name, doctype, config, is_shared)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6)
     ON CONFLICT (tenant_id, user_id, doctype, name)
     DO UPDATE SET config=EXCLUDED.config, is_shared=EXCLUDED.is_shared, updated_at=now()
     RETURNING id, name, doctype, config, is_shared`,
    [tenantId, userId, input.name, input.config.doctype, JSON.stringify(input.config), input.isShared ?? false]);
  return toView(r.rows[0] as ViewRow);
}

export async function listReportViews(
  client: PoolClient, tenantId: string, userId: string, doctype?: string,
): Promise<ReportView[]> {
  const r = await client.query<ViewRow>(
    `SELECT id, name, doctype, config, is_shared FROM report_view
     WHERE tenant_id=$1 AND (user_id=$2 OR is_shared)
       AND ($3::text IS NULL OR doctype=$3)
     ORDER BY doctype, name`,
    [tenantId, userId, doctype ?? null]);
  return r.rows.map(toView);
}

export async function getReportView(
  client: PoolClient, tenantId: string, userId: string, id: string,
): Promise<ReportView | null> {
  const r = await client.query<ViewRow>(
    `SELECT id, name, doctype, config, is_shared FROM report_view
     WHERE tenant_id=$1 AND id=$2 AND (user_id=$3 OR is_shared)`,
    [tenantId, id, userId]);
  return r.rows[0] ? toView(r.rows[0]) : null;
}

export async function deleteReportView(
  client: PoolClient, tenantId: string, userId: string, id: string,
): Promise<void> {
  await client.query(
    "DELETE FROM report_view WHERE tenant_id=$1 AND user_id=$2 AND id=$3",
    [tenantId, userId, id]);
}
export { SYSTEM_FIELDS };
