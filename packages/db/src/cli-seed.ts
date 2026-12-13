import { Pool } from "pg";
import { migrate } from "./migrate.js";
import { seedDev } from "../seed/dev.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  console.error("Thiếu DATABASE_URL. Ví dụ: DATABASE_URL=postgres://hass:hass@localhost:5432/hass pnpm db:seed:dev");
  process.exit(1);
}
const pool = new Pool({ connectionString: url });
await migrate(pool);
const { tenantId } = await seedDev(pool);
console.log(`Seed dev xong. tenant_id=${tenantId}`);
await pool.end();
