import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3102",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command:
      "node dist/cli.js --port 3102 --database :memory: --forms ../../corpus/converted/achieve --corpus ../../corpus",
    url: "http://127.0.0.1:3102/healthz",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
