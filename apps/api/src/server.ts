import { migrate, seedDev } from "@hass/db";
import pg from "pg";
import { buildApp } from "./app.js";

const secret = process.env["JWT_SECRET"];
if (!secret) {
  console.error("Thiếu JWT_SECRET");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 4000);
const databaseUrl = process.env["DATABASE_URL"];
let pool: pg.Pool | undefined;
if (databaseUrl) {
  pool = new pg.Pool({ connectionString: databaseUrl,
    max: Number(process.env["DATABASE_POOL_MAX"] ?? 20) });
  await migrate(pool);
  if (process.env["SEED_DEV"] === "1") {
    const { tenantId } = await seedDev(pool);
    console.log(`Seed dev xong, tenant ${tenantId}`);
  }
}
const app = buildApp({ jwtSecret: secret, ...(pool ? { pool } : {}) });
await app.listen({ port, host: "0.0.0.0" });
console.log(`API đang chạy tại http://localhost:${port}`);
