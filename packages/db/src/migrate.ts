import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

// src/migrate.ts (tsx) → ../migrations; dist/src/migrate.js → ../../migrations.
const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = existsSync(join(here, "..", "migrations"))
  ? join(here, "..", "migrations")
  : join(here, "..", "..", "migrations");

/** Chạy mọi migration SQL chưa áp dụng, theo thứ tự tên file, mỗi file một transaction. */
export async function migrate(pool: Pool): Promise<string[]> {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const applied = new Set(
    (await pool.query<{ name: string }>("SELECT name FROM _migrations")).rows.map((r) => r.name),
  );
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO _migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      done.push(file);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  return done;
}
