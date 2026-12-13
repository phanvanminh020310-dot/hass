import { chownSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";

export interface TestDatabase {
  connectionString: string;
  pool: Pool;
  stop: () => Promise<void>;
}

// Cổng ngẫu nhiên để nhiều package test song song không xung đột.
function randomPort(): number {
  return 20000 + Math.floor(Math.random() * 40000);
}

/**
 * Khởi động PostgreSQL thật cho test.
 * - Nếu DATABASE_URL được đặt: dùng DB đó (docker-compose/CI).
 * - Nếu TESTKIT_USE_TESTCONTAINERS=1: dùng Testcontainers (cần Docker).
 * - Mặc định: embedded-postgres (binary Postgres thật, không Docker). Xem ADR-001.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const externalUrl = process.env["DATABASE_URL"];
  if (externalUrl) {
    const pool = new Pool({ connectionString: externalUrl });
    pool.on("error", () => {}); // client idle bị server đóng khi stop không phải lỗi test
    return { connectionString: externalUrl, pool, stop: async () => pool.end() };
  }

  if (process.env["TESTKIT_USE_TESTCONTAINERS"] === "1") {
    const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
    const container = await new PostgreSqlContainer("postgres:16").start();
    const connectionString = container.getConnectionUri();
    const pool = new Pool({ connectionString });
    pool.on("error", () => {});
    return {
      connectionString,
      pool,
      stop: async () => {
        await pool.end();
        await container.stop();
      },
    };
  }

  const port = randomPort();
  const databaseDir = mkdtempSync(join(tmpdir(), "hass-pg-"));
  if (process.getuid?.() === 0) {
    // Postgres không chạy bằng root; thư mục dữ liệu phải thuộc user postgres (uid 1000).
    chownSync(databaseDir, 1000, 1000);
  }
  const embedded = new EmbeddedPostgres({
    databaseDir,
    user: "hass",
    password: "hass",
    port,
    persistent: false,
    createPostgresUser: process.getuid?.() === 0,
    initdbFlags: ["--lc-messages=C", "--locale=C.utf8", "--encoding=UTF8"],
  });
  // embedded-postgres ghi pwfile trong tmpdir; umask chặt (027) khiến user
  // postgres không đọc được. Nới umask tạm thời quanh initialise().
  const prevUmask = process.umask(0o022);
  try {
    await embedded.initialise();
  } finally {
    process.umask(prevUmask);
  }
  await embedded.start();
  await embedded.createDatabase("hass_test");
  const connectionString = `postgres://hass:hass@127.0.0.1:${port}/hass_test`;
  const pool = new Pool({ connectionString });
  pool.on("error", () => {});
  return {
    connectionString,
    pool,
    stop: async () => {
      await pool.end();
      await embedded.stop();
    },
  };
}
