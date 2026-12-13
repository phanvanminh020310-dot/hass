// Harness E2E: PostgreSQL thật (embedded, ADR-001) + API thật + seed dev.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startTestDatabase } from "../packages/testkit/dist/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

delete process.env.DATABASE_URL;
const db = await startTestDatabase();
const api = spawn("node", [join(root, "apps/api/dist/server.js")], {
  cwd: root,
  env: {
    ...process.env,
    DATABASE_URL: db.connectionString,
    JWT_SECRET: "e2e-secret",
    PORT: "4100",
    SEED_DEV: "1",
  },
  stdio: "inherit",
});
const shutdown = async () => {
  api.kill("SIGTERM");
  await db.stop().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
api.on("exit", (code) => process.exit(code ?? 1));
