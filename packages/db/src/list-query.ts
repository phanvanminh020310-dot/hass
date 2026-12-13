import type { UserPermission } from "@hass/core";
import type { PoolClient } from "pg";
import type { DocumentRecord } from "./lifecycle.js";
import { userPermissionConditions } from "./permissions-sql.js";

export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "in";

export interface ListFilter {
  field: string;
  op: FilterOp;
  value: string | string[];
}

export interface ListQuery {
  filters?: ListFilter[];
  filterLogic?: "AND" | "OR";
  sort?: { field: string; direction: "asc" | "desc" };
  cursor?: string;
  limit?: number;
  search?: string;
  userPermissions?: UserPermission[];
}

export interface ListPage {
  rows: DocumentRecord[];
  nextCursor: string | null;
}

const FIELD_RE = /^[a-z][a-z0-9_]*$/;
const CORE_FIELDS: Record<string, string> = {
  name: "name",
  docstatus: "docstatus::text",
  owner_id: "owner_id",
  created_at: "created_at::text",
};

function fieldExpr(field: string): string {
  const core = CORE_FIELDS[field];
  if (core) return core;
  if (!FIELD_RE.test(field)) throw new Error(`field không hợp lệ: ${field}`);
  return `data->>'${field}'`;
}

interface Row {
  id: string; tenant_id: string; doctype: string; name: string;
  docstatus: number; version: number; owner_id: string;
  amended_from: string | null; data: Record<string, unknown>; custom: Record<string, unknown>;
  sort_value: string | null;
}

/** List query engine: filter/sort/keyset/search + điều kiện quyền (§3, M1-T11). */
export async function queryDocuments(
  client: PoolClient, tenantId: string, doctype: string, query: ListQuery,
): Promise<ListPage> {
  const params: unknown[] = [tenantId, doctype];
  const conditions: string[] = ["tenant_id = $1", "doctype = $2"];
  let p = 3;

  const filterSql: string[] = [];
  for (const filter of query.filters ?? []) {
    const expr = fieldExpr(filter.field);
    if (filter.op === "in") {
      params.push(Array.isArray(filter.value) ? filter.value : [filter.value]);
      filterSql.push(`${expr} = ANY($${p}::text[])`);
      p += 1;
    } else if (filter.op === "contains") {
      params.push(`%${String(filter.value)}%`);
      filterSql.push(`${expr} ILIKE $${p}`);
      p += 1;
    } else if (!CORE_FIELDS[filter.field]
        && /^(grand_total|net_total|outstanding_amount|paid_amount|amount|budget|qty|rate|debit|credit|total_debit|total_credit)$/.test(filter.field)
        && /^-?\d+(\.\d+)?$/.test(String(filter.value))) {
      const opMap = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
      params.push(String(filter.value));
      filterSql.push(
        `(CASE WHEN data->>'${filter.field}' ~ '^-?[0-9]+([.][0-9]+)?$'`
        + ` THEN (data->>'${filter.field}')::numeric END) ${opMap[filter.op]} $${p}::numeric`);
      p += 1;
    } else if (filter.op === "eq" && !CORE_FIELDS[filter.field]) {
      // Containment JSONB dùng được GIN index trên data (nhanh ở 100k+ dòng).
      params.push(JSON.stringify({ [filter.field]: String(filter.value) }));
      filterSql.push(`data @> $${p}::jsonb`);
      p += 1;
    } else {
      const opMap = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
      params.push(String(filter.value));
      filterSql.push(`${expr} ${opMap[filter.op]} $${p}`);
      p += 1;
    }
  }
  if (filterSql.length > 0) {
    conditions.push(`(${filterSql.join(query.filterLogic === "OR" ? " OR " : " AND ")})`);
  }

  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(`(name ILIKE $${p} OR data::text ILIKE $${p})`);
    p += 1;
  }

  const perm = userPermissionConditions(query.userPermissions ?? [], p);
  conditions.push(...perm.sql);
  params.push(...perm.params);
  p += perm.params.length;

  const sortField = query.sort?.field ?? "name";
  const direction = query.sort?.direction === "desc" ? "DESC" : "ASC";
  const sortExpr = fieldExpr(sortField);

  if (query.cursor) {
    const decoded = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as {
      v: string | null; id: string;
    };
    params.push(decoded.v, decoded.id);
    const cmp = direction === "ASC" ? ">" : "<";
    conditions.push(
      `((${sortExpr}) ${cmp} $${p} OR ((${sortExpr}) IS NOT DISTINCT FROM $${p} AND id ${cmp} $${p + 1}::uuid))`,
    );
    p += 2;
  }

  const limit = Math.min(query.limit ?? 50, 500);
  const r = await client.query<Row>(
    `SELECT id, tenant_id, doctype, name, docstatus, version, owner_id, amended_from, data, custom, (${sortExpr}) AS sort_value FROM document
     WHERE ${conditions.join(" AND ")}
     ORDER BY ${sortExpr} ${direction} NULLS LAST, id ${direction}
     LIMIT ${limit + 1}`,
    params,
  );
  const hasMore = r.rows.length > limit;
  const pageRows = hasMore ? r.rows.slice(0, limit) : r.rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last
      ? Buffer.from(JSON.stringify({ v: last.sort_value, id: last.id })).toString("base64url")
      : null;
  return {
    rows: pageRows.map((row) => ({
      id: row.id, tenantId: row.tenant_id, doctype: row.doctype, name: row.name,
      docstatus: row.docstatus as DocumentRecord["docstatus"], version: row.version,
      ownerId: row.owner_id, amendedFrom: row.amended_from, data: row.data, custom: row.custom,
    })),
    nextCursor,
  };
}
