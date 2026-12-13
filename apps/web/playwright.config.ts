import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3100" },
  webServer: [
    {
      command: "node ../../scripts/e2e-api.mjs",
      url: "http://127.0.0.1:4100/health",
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: "pnpm start -p 3100",
      url: "http://127.0.0.1:3100",
      reuseExistingServer: true,
      timeout: 120_000,
      env: { HASS_API_URL: "http://127.0.0.1:4100" },
    },
  ],
});
