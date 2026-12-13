import { defineConfig } from "vitest/config";

// Mỗi file test khởi động một PostgreSQL thật (embedded); chạy tuần tự để
// tránh tranh chấp tài nguyên khiến kết nối bị ngắt giữa chừng.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
