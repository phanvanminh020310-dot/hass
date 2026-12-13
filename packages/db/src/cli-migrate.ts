import { Pool } from "pg";
import { migrate } from "./migrate.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  console.error("Thiếu DATABASE_URL. Ví dụ: DATABASE_URL=postgres://hass:hass@localhost:5432/hass pnpm db:migrate");
  process.exit(1);
}
const pool = new Pool({ connectionString: url });
const done = await migrate(pool);
console.log(done.length > 0 ? `Đã áp dụng: ${done.join(", ")}` : "Không có migration mới.");
await pool.end();
