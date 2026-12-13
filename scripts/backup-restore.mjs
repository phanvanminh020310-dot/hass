#!/usr/bin/env node
// Fallback logical backup/restore khi máy không có pg_dump/pg_restore
// (embedded Postgres cho dev/test — M10-T05). Vận hành thật ưu tiên
// pg_dump -Fc qua scripts/backup-restore.sh.
// Backup: JSON {format, createdAt, tables:{<table>:[rows]}} mọi bảng public.
// Restore: 1 transaction, session_replication_role=replica (tắt FK/trigger,
// cần quyền superuser/owner), TRUNCATE ... CASCADE rồi INSERT lại.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "packages/db/package.json"));
const pg = require("pg");

const [cmd, file] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!cmd || !file || !url) {
  console.error("Dùng: DATABASE_URL=... node scripts/backup-restore.mjs backup|restore <file>");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: url });

function encode(value) {
  if (value instanceof Date) return { __date: value.toISOString() };
  if (Buffer.isBuffer(value)) return { __bytea: value.toString("base64") };
  return value;
}
function decode(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("__date" in value) return new Date(value.__date);
    if ("__bytea" in value) return Buffer.from(value.__bytea, "base64");
  }
  return value;
}

async function tableNames(client) {
  const r = await client.query(
    // Loại partition con (gl_entry_YYYY): dữ liệu đi qua bảng cha, tránh nhân đôi.
    `SELECT c.relname AS table_name FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       AND NOT c.relispartition ORDER BY c.relname`);
  return r.rows.map((row) => row.table_name);
}

async function backup() {
  const client = await pool.connect();
  try {
    const tables = {};
    for (const table of await tableNames(client)) {
      const r = await client.query(`SELECT * FROM "${table}"`);
      tables[table] = r.rows.map((row) =>
        Object.fromEntries(Object.entries(row).map(([k, v]) => [k, encode(v)])));
    }
    writeFileSync(file, JSON.stringify({
      format: "hass-logical-backup-v1", createdAt: new Date().toISOString(), tables,
    }));
    const total = Object.values(tables).reduce((a, rows) => a + rows.length, 0);
    console.log(`Backup logical xong: ${file} (${Object.keys(tables).length} bảng, ${total} dòng)`);
  } finally { client.release(); }
}

async function restore() {
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (data.format !== "hass-logical-backup-v1") {
    console.error(`File không phải backup logical của Hass: ${file}`);
    process.exit(1);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    const existing = new Set(await tableNames(client));
    const tables = Object.keys(data.tables).filter((t) => existing.has(t));
    if (tables.length > 0) {
      await client.query(
        `TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} CASCADE`);
    }
    // Phân biệt cột mảng (text[]) với jsonb: mảng truyền thẳng, jsonb stringify.
    const colTypes = new Map();
    const ct = await client.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public'`);
    for (const r of ct.rows) colTypes.set(`${r.table_name}.${r.column_name}`, r.data_type);
    let total = 0;
    for (const table of tables) {
      for (const row of data.tables[table]) {
        const cols = Object.keys(row);
        if (cols.length === 0) continue;
        const values = cols.map((c) => {
          const v = decode(row[c]);
          if (colTypes.get(`${table}.${c}`) === "ARRAY") return v;
          return v !== null && typeof v === "object" && !Buffer.isBuffer(v)
            && !(v instanceof Date) ? JSON.stringify(v) : v;
        });
        await client.query(
          `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")})
           VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, values);
        total += 1;
      }
    }
    await client.query("COMMIT");
    console.log(`Restore logical xong: ${file} (${tables.length} bảng, ${total} dòng)`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally { client.release(); }
}

try {
  if (cmd === "backup") await backup();
  else if (cmd === "restore") await restore();
  else { console.error(`Lệnh không rõ: ${cmd}`); process.exit(2); }
} finally {
  await pool.end();
}
