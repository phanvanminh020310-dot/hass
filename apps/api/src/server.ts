import { buildApp } from "./app.js";

const secret = process.env["JWT_SECRET"];
if (!secret) {
  console.error("Thiếu JWT_SECRET");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 4000);
const app = buildApp({ jwtSecret: secret });
await app.listen({ port, host: "0.0.0.0" });
console.log(`API đang chạy tại http://localhost:${port}`);
