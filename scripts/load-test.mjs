#!/usr/bin/env node
// Kịch bản tải M10-T07 (k6 không có trên máy vòng lặp → script Node tương đương).
// Khởi động embedded PostgreSQL thật (hoặc DATABASE_URL), migrate + seed dev,
// nạp dữ liệu lớn (mặc định 100k document + 200k GL entry; chỉnh bằng
// LOAD_DOCS/LOAD_GL), rồi đo qua API thật (Fastify inject, không qua mạng):
//  - list chứng từ đồng thời LOAD_USERS user ảo
//  - post voucher Journal Entry (tạo + ghi sổ) tuần tự
// In p50/p95/p99/max + lỗi; không khẳng định đạt chuẩn nếu số đo chưa đạt.
// Chạy sau khi build: pnpm --filter @hass/api build && node scripts/load-test.mjs
import { chownSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const requireDb = createRequire(join(root, "packages/db/package.json"));
const requireTestkit = createRequire(join(root, "packages/testkit/package.json"));
const pg = requireDb("pg");
const DOCS = Number(process.env.LOAD_DOCS ?? 100_000);
const GL = Number(process.env.LOAD_GL ?? 200_000);
const USERS = Number(process.env.LOAD_USERS ?? 20);
const LIST_REQUESTS = Number(process.env.LOAD_LIST_REQUESTS ?? 200);
const POSTS = Number(process.env.LOAD_POSTS ?? 50);

const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
function stats(name, times, errors) {
  const sorted = [...times].sort((a, b) => a - b);
  const r = {
    name, n: times.length, errors,
    p50: +pct(sorted, 0.5).toFixed(1), p95: +pct(sorted, 0.95).toFixed(1),
    p99: +pct(sorted, 0.99).toFixed(1),
    max: +(sorted[sorted.length - 1] ?? 0).toFixed(1),
  };
  console.log(JSON.stringify(r));
  return r;
}

async function startDb() {
  if (process.env.DATABASE_URL) {
    return { url: process.env.DATABASE_URL, stop: async () => {} };
  }
  const EmbeddedPostgres = requireTestkit("embedded-postgres").default;
  const port = 20000 + Math.floor(Math.random() * 40000);
  const dir = process.env.LOAD_PG_DIR ?? mkdtempSync(join(tmpdir(), "hass-load-"));
  if (process.getuid?.() === 0) chownSync(dir, 1000, 1000);
  const embedded = new EmbeddedPostgres({
    databaseDir: dir, user: "hass", password: "hass", port, persistent: false,
    createPostgresUser: process.getuid?.() === 0,
    initdbFlags: ["--lc-messages=C", "--locale=C.utf8", "--encoding=UTF8"],
  });
  const prev = process.umask(0o022);
  try { await embedded.initialise(); } catch { /* thư mục đã có dữ liệu: dùng lại */ }
  finally { process.umask(prev); }
  await embedded.start();
  await embedded.createDatabase("hass_load").catch(() => undefined);
  return {
    url: `postgres://hass:hass@127.0.0.1:${port}/hass_load`,
    stop: () => embedded.stop(),
  };
}

const db = await startDb();
const pool = new pg.Pool({ connectionString: db.url, max: Number(process.env.LOAD_POOL ?? 20) });
pool.on("error", () => {});
try {
  const dbPkg = await import(pathToFileURL(join(root, "packages/db/dist/src/index.js")).href);
  const apiPkg = await import(pathToFileURL(join(root, "apps/api/dist/app.js")).href);
  const t0 = Date.now();
  await dbPkg.migrate(pool);
  const { tenantId } = await dbPkg.seedDev(pool);
  console.log(JSON.stringify({
    machine: { cpus: cpus().length, memGB: +(totalmem() / 1e9).toFixed(1),
      node: process.version },
    docs: DOCS, glEntries: GL, users: USERS,
    migrateSeedMs: Date.now() - t0,
  }));

  const company = await pool.query(
    "SELECT id, name FROM company WHERE tenant_id = $1 ORDER BY abbr LIMIT 1", [tenantId]);
  const companyId = company.rows[0].id;
  const companyName = company.rows[0].name;
  const accounts = await pool.query(
    `SELECT id, account_number FROM account
     WHERE tenant_id = $1 AND company_id = $2 AND account_number IN ('1110','5110')`,
    [tenantId, companyId]);
  const cashId = accounts.rows.find((a) => a.account_number === "1110").id;
  const revId = accounts.rows.find((a) => a.account_number === "5110").id;

  // Nạp document lớn theo lô (một transaction/lô, RLS qua owner pool cho seed tải).
  let t = Date.now();
  const skipSeed = process.env.LOAD_SKIP_SEED === "1";
  const batch = 20_000;
  for (let from = 1; !skipSeed && from <= DOCS; from += batch) {
    const to = Math.min(DOCS, from + batch - 1);
    await pool.query(
      `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data, created_at)
       SELECT $1, 'Task', 'LOAD-TASK-' || i, 0, 'load',
         jsonb_build_object('title', 'Việc tải ' || i, 'status', 'Mở',
           'priority', 'Trung bình', 'budget', (i * 1000)::text),
         now() - (i || ' seconds')::interval
       FROM generate_series($2::int, $3::int) AS i
       ON CONFLICT (tenant_id, doctype, name) DO NOTHING`,
      [tenantId, from, to]);
  }
  console.log(JSON.stringify({ seedDocsMs: Date.now() - t, docs: DOCS }));

  // Nạp GL entry cân bằng từng voucher (cặp Nợ/Có), lô 10k voucher/transaction
  // để trigger cân bằng deferred và WAL có giới hạn.
  t = Date.now();
  const vouchers = Math.floor(GL / 2);
  for (let from = 1; !skipSeed && from <= vouchers; from += 10_000) {
    const to = Math.min(vouchers, from + 10_000 - 1);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id,
           debit, credit, voucher_type, voucher_id)
         SELECT $1, $2, DATE '2026-01-01' + (i % 330), $3, 1000, 0,
           'Load Voucher', 'LOAD-' || i
         FROM generate_series($4::int, $5::int) AS i`,
        [tenantId, companyId, cashId, from, to]);
      await client.query(
        `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id,
           debit, credit, voucher_type, voucher_id)
         SELECT $1, $2, DATE '2026-01-01' + (i % 330), $3, 0, 1000,
           'Load Voucher', 'LOAD-' || i
         FROM generate_series($4::int, $5::int) AS i`,
        [tenantId, companyId, revId, from, to]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally { client.release(); }
  }
  const glCount = await pool.query(
    "SELECT count(*) AS n FROM gl_entry WHERE tenant_id = $1", [tenantId]);
  const docCount = await pool.query(
    "SELECT count(*) AS n FROM document WHERE tenant_id = $1", [tenantId]);
  console.log(JSON.stringify({
    seedGlMs: Date.now() - t, glEntriesInDb: Number(glCount.rows[0].n),
    documentsInDb: Number(docCount.rows[0].n),
  }));
  await pool.query("ANALYZE document");
  await pool.query("ANALYZE gl_entry");

  const app = apiPkg.buildApp({ jwtSecret: "load-secret", pool,
    rateLimit: { loginLimit: 1000, apiLimit: 1_000_000 } });
  const login = await app.inject({ method: "POST", url: "/auth/login",
    payload: { email: "admin@mau.local", password: "hass-dev" } });
  if (login.statusCode !== 200) throw new Error(`Login lỗi ${login.statusCode}: ${login.body}`);
  const headers = { authorization: `Bearer ${login.json().data.token}` };

  // List đồng thời ở nhiều mức user ảo trong cùng lần chạy.
  async function measureList(users, requests) {
    const times = [];
    let errors = 0;
    let next = 0;
    const worker = async () => {
      while (next < requests) {
        next += 1;
        const start = performance.now();
        const res = await app.inject({
          method: "GET", url: "/api/Task?limit=50", headers });
        times.push(performance.now() - start);
        if (res.statusCode !== 200) errors += 1;
      }
    };
    const startWall = Date.now();
    await Promise.all(Array.from({ length: users }, worker));
    const result = stats(`list Task limit=50 users=${users}`, times, errors);
    console.log(JSON.stringify({ users, listWallMs: Date.now() - startWall,
      listRps: +(requests / ((Date.now() - startWall) / 1000)).toFixed(1) }));
    return result;
  }
  await measureList(1, 50);
  await measureList(20, 200);
  const list = await measureList(USERS, LIST_REQUESTS);

  // Báo cáo sổ cái trên dữ liệu GL lớn.
  const glTimes = [];
  let glErrors = 0;
  for (let i = 0; i < 20; i += 1) {
    const start = performance.now();
    const res = await app.inject({ method: "GET", headers,
      url: `/api/accounting/reports/general-ledger?companyId=${companyId}` });
    glTimes.push(performance.now() - start);
    if (res.statusCode !== 200) glErrors += 1;
  }
  stats("general-ledger report (API inject)", glTimes, glErrors);

  // Post voucher: tạo Journal Entry + ghi sổ qua API, tuần tự.
  const postTimes = [];
  let postErrors = 0;
  for (let i = 0; i < POSTS; i += 1) {
    const start = performance.now();
    const created = await app.inject({ method: "POST", headers,
      url: "/api/Journal%20Entry",
      payload: {
        data: { company: companyName, posting_date: "2026-12-13",
          remark: `Bút toán tải ${i}` },
        children: { accounts: [
          { account: "1110", debit: "1000", credit: "0" },
          { account: "5110", debit: "0", credit: "1000" },
        ] },
      } });
    if (created.statusCode >= 300) { postErrors += 1; continue; }
    const id = created.json().data.id;
    const submitted = await app.inject({ method: "POST", headers,
      url: `/api/Journal%20Entry/${id}/submit` });
    postTimes.push(performance.now() - start);
    if (submitted.statusCode !== 200) postErrors += 1;
  }
  const post = stats("post voucher JE create+submit (API inject)", postTimes, postErrors);
  console.log(JSON.stringify({
    targets: { listP95Ms: 300, postP95Ms: 200 },
    listP95Pass: list.p95 < 300, postP95Pass: post.p95 < 200,
    note: "Đo trên embedded PG + Fastify inject cùng máy; không qua mạng, " +
      "chưa phải 1M GL/100 user nếu tham số nhỏ hơn.",
  }));
  await app.close();
} finally {
  await pool.end().catch(() => undefined);
  await db.stop().catch(() => undefined);
}
