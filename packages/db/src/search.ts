import type { PermissionDef, PermissionUser } from "@hass/core";
import type { PoolClient } from "pg";
import { userPermissionConditions } from "./permissions-sql.js";

/**
 * Global search (M10-T03): tsvector + pg_trgm, không dấu tiếng Việt,
 * lọc quyền NGAY TRONG SQL theo từng DocType — kết quả không lộ bản ghi
 * ngoài quyền (role read, ifOwner, User Permission, tenant/RLS).
 */
export interface SearchDocType extends PermissionDef {
  titleField: string;
  isChild?: boolean;
}

export interface SearchResult {
  doctype: string;
  id: string;
  name: string;
  title: string;
  docstatus: number;
  rank: number;
  /** Chuỗi không dấu để ⌘K khớp khi gõ không dấu. */
  keywords: string;
}

interface SearchRow {
  doctype: string; id: string; name: string; docstatus: number;
  title: string | null; rank: number; keywords: string;
}

export async function globalSearch(
  client: PoolClient, tenantId: string, user: PermissionUser,
  doctypes: SearchDocType[], query: string, limit = 20,
): Promise<SearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const branches: string[] = [];
  const params: unknown[] = [tenantId, q];
  let p = 3;

  for (const def of doctypes) {
    if (def.isChild) continue;
    const granted = def.permissions.filter(
      (perm) => perm.permlevel === 0 && perm.read && user.roles.includes(perm.role));
    if (granted.length === 0) continue; // không quyền read → không vào truy vấn

    const conditions = ["tenant_id = $1", `doctype = $${p}`];
    params.push(def.name);
    p += 1;
    // ifOwner: chỉ khi mọi quyền cấp đều ifOwner (khớp evaluate §4.4).
    if (granted.every((perm) => perm.ifOwner)) {
      conditions.push(`owner_id = $${p}`);
      params.push(user.id);
      p += 1;
    }
    const permSql = userPermissionConditions(user.userPermissions, p);
    conditions.push(...permSql.sql);
    params.push(...permSql.params);
    p += permSql.params.length;

    const titleField = /^[a-z][a-z0-9_]*$/.test(def.titleField) ? def.titleField : "name";
    branches.push(
      `SELECT doctype, id, name, docstatus,
              data->>'${titleField}' AS title,
              (ts_rank(search_vector,
                 websearch_to_tsquery('simple', unaccent(lower($2))))
               + similarity(search_text, unaccent(lower($2))))::float8 AS rank,
              search_text AS keywords
       FROM document
       WHERE ${conditions.join(" AND ")}
         AND (search_vector @@ websearch_to_tsquery('simple', unaccent(lower($2)))
              OR search_text ILIKE '%' || unaccent(lower($2)) || '%'
              OR similarity(search_text, unaccent(lower($2))) > 0.3)`,
    );
  }
  if (branches.length === 0) return [];

  const capped = Math.min(Math.max(limit, 1), 100);
  const r = await client.query<SearchRow>(
    `SELECT * FROM (${branches.join(" UNION ALL ")}) hits
     ORDER BY rank DESC, name ASC LIMIT ${capped}`,
    params,
  );
  return r.rows.map((row) => ({
    doctype: row.doctype, id: row.id, name: row.name,
    title: row.title ?? row.name, docstatus: row.docstatus,
    rank: row.rank, keywords: row.keywords.slice(0, 300),
  }));
}
