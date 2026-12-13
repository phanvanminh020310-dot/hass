import { buildZodSchema, type DocTypeDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { createDocument, type DocumentRecord } from "./lifecycle.js";

export interface ImportRowError {
  row: number;
  fields: Record<string, string>;
}

export interface ImportDryRun {
  total: number;
  valid: number;
  errors: ImportRowError[];
}

/** Import dry-run: validate từng dòng, báo lỗi, KHÔNG ghi dữ liệu. */
export function dryRunImport(
  def: DocTypeDef, rows: Record<string, unknown>[],
): ImportDryRun {
  const schema = buildZodSchema(def);
  const errors: ImportRowError[] = [];
  rows.forEach((row, index) => {
    const result = schema.safeParse(row);
    if (!result.success) {
      const fields: Record<string, string> = {};
      for (const issue of result.error.issues) {
        fields[issue.path.join(".")] = issue.message;
      }
      errors.push({ row: index + 1, fields });
    }
  });
  return { total: rows.length, valid: rows.length - errors.length, errors };
}

/** Import thật: dòng lỗi bị bỏ qua kèm báo cáo, dòng đúng được tạo. */
export async function importDocuments(
  client: PoolClient, tenantId: string, def: DocTypeDef,
  rows: Record<string, unknown>[], ownerId: string,
): Promise<{ created: DocumentRecord[]; dryRun: ImportDryRun }> {
  const dryRun = dryRunImport(def, rows);
  const badRows = new Set(dryRun.errors.map((e) => e.row));
  const created: DocumentRecord[] = [];
  for (const [index, row] of rows.entries()) {
    if (badRows.has(index + 1)) continue;
    created.push(await createDocument(client, tenantId, def, row, ownerId));
  }
  return { created, dryRun };
}
