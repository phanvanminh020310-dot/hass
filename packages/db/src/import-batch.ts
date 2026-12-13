import { formatName, parseNamingPattern } from "@hass/core";
import type { DocTypeDef } from "@hass/meta";
import { randomUUID } from "node:crypto";
import { from as copyFrom } from "pg-copy-streams";
import type { PoolClient } from "pg";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { dryRunImport, type ImportRowError } from "./import.js";
import { emitOutbox } from "./outbox.js";

export interface ImportBatchResult {
  total: number;
  valid: number;
  created: number;
  names: string[];
  errors: ImportRowError[];
}

/** Cấp một block số series trong cùng transaction (§4.3, không lỗ hổng khi rollback). */
async function allocateNameBlock(
  client: PoolClient, tenantId: string, pattern: string, count: number,
): Promise<string[]> {
  if (count === 0) return [];
  const parsed = parseNamingPattern(pattern, { date: new Date() });
  const r = await client.query<{ current: string }>(
    `INSERT INTO naming_counter (tenant_id, series_key, current) VALUES ($1,$2,$3)
     ON CONFLICT (tenant_id, series_key)
     DO UPDATE SET current = naming_counter.current + $3
     RETURNING current`,
    [tenantId, parsed.seriesKey, count]);
  const end = Number(r.rows[0]?.current ?? "0");
  return Array.from({ length: count }, (_, i) => formatName(parsed, end - count + 1 + i));
}

const copyEscape = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

/** Import batch M9-T04: dry-run lỗi từng dòng; dòng đúng COPY một lượt trong
 * transaction của caller (P4). Chứng từ tạo ở trạng thái Nháp; một sự kiện
 * outbox tổng kết thay cho audit từng dòng. */
export async function importBatch(
  client: PoolClient, tenantId: string, def: DocTypeDef,
  rows: Record<string, unknown>[], ownerId: string,
  options: { dryRun: boolean },
): Promise<ImportBatchResult> {
  const dry = dryRunImport(def, rows);
  const errors: ImportRowError[] = [...dry.errors];
  const badRows = new Set(errors.map((e) => e.row));

  // Tên tường minh: trùng trong file hoặc đã tồn tại -> lỗi dòng, không hỏng cả batch.
  const explicitNames = new Map<string, number>();
  rows.forEach((row, index) => {
    if (badRows.has(index + 1)) return;
    const name = typeof row["name"] === "string" ? row["name"].trim() : "";
    if (!name) return;
    if (explicitNames.has(name)) {
      errors.push({ row: index + 1, fields: { name: `Tên trùng trong file: ${name}` } });
      badRows.add(index + 1);
    } else explicitNames.set(name, index + 1);
  });
  if (explicitNames.size > 0) {
    const existing = await client.query<{ name: string }>(
      "SELECT name FROM document WHERE tenant_id=$1 AND doctype=$2 AND name = ANY($3::text[])",
      [tenantId, def.name, [...explicitNames.keys()]]);
    for (const row of existing.rows) {
      const line = explicitNames.get(row.name) as number;
      errors.push({ row: line, fields: { name: `Tên đã tồn tại: ${row.name}` } });
      badRows.add(line);
    }
  }
  errors.sort((a, b) => a.row - b.row);
  const validIndexes = rows.map((_, i) => i).filter((i) => !badRows.has(i + 1));
  const result: ImportBatchResult = {
    total: rows.length, valid: validIndexes.length, created: 0, names: [], errors,
  };
  if (options.dryRun || validIndexes.length === 0) return result;

  const needSeries = validIndexes.filter((i) => {
    const row = rows[i] as Record<string, unknown>;
    return !(typeof row["name"] === "string" && row["name"].trim())
      && def.namingRule.kind === "series";
  });
  const seriesNames = def.namingRule.kind === "series"
    ? await allocateNameBlock(client, tenantId, def.namingRule.pattern, needSeries.length)
    : [];
  const seriesByIndex = new Map(needSeries.map((index, i) => [index, seriesNames[i] as string]));

  const lines: string[] = [];
  for (const index of validIndexes) {
    const row = { ...(rows[index] as Record<string, unknown>) };
    const explicit = typeof row["name"] === "string" ? row["name"].trim() : "";
    delete row["name"];
    let name = explicit || seriesByIndex.get(index) || "";
    if (!name && def.namingRule.kind === "field") {
      name = String(row[def.namingRule.field] ?? "");
    }
    if (!name) name = randomUUID();
    result.names.push(name);
    lines.push([
      tenantId, def.name, name, "0", ownerId, JSON.stringify(row),
    ].map(copyEscape).join("\t"));
  }
  // Postgres cấm COPY FROM trực tiếp vào bảng RLS: COPY vào staging tạm
  // (không RLS, sống trong transaction) rồi INSERT SELECT qua RLS của document.
  await client.query(
    `CREATE TEMP TABLE IF NOT EXISTS hass_import_staging (
       tenant_id uuid, doctype text, name text, docstatus smallint,
       owner_id text, data jsonb) ON COMMIT DROP`);
  await client.query("TRUNCATE hass_import_staging");
  const stream = client.query(copyFrom(
    "COPY hass_import_staging (tenant_id, doctype, name, docstatus, owner_id, data) FROM STDIN"));
  await pipeline(Readable.from([lines.join("\n") + "\n"]), stream);
  await client.query(
    `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
     SELECT tenant_id, doctype, name, docstatus, owner_id, data
     FROM hass_import_staging WHERE tenant_id=$1 AND doctype=$2`,
    [tenantId, def.name]);
  result.created = validIndexes.length;
  await emitOutbox(client, tenantId, "document.imported", {
    doctype: def.name, created: result.created, errors: errors.length, actorId: ownerId,
  });
  return result;
}
