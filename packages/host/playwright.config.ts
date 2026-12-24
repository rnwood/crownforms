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
      testIgnore: /(captcha|mfa|passkeys)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "captcha",
      testMatch: /captcha\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:3103" },
    },
    {
      name: "mfa",
      testMatch: /mfa\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:3104" },
    },
    {
      name: "passkeys",
      testMatch: /passkeys\.spec\.ts/,
      // WebAuthn requires a valid domain RP ID; localhost is a secure context (unlike 127.0.0.1).
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3105" },
    },
  ],
  webServer: [
    {
      command:
        "node dist/cli.js --port 3102 --database :memory: --forms ../../corpus/converted/achieve --corpus ../../corpus --uploads-dir ../../.e2e-uploads",
      url: "http://127.0.0.1:3102/healthz",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command:
        "node dist/cli.js --port 3103 --database :memory: --forms ../../corpus/converted/achieve --corpus ../../corpus --captcha-provider mock --captcha-site-key captcha-e2e-site --no-outbox",
      url: "http://127.0.0.1:3103/healthz",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command:
        "node dist/cli.js --port 3104 --database :memory: --forms ../../corpus/converted/achieve --corpus ../../corpus --mfa-require-global-admin --mfa-issuer \"CrownForms E2E\" --no-outbox",
      url: "http://127.0.0.1:3104/healthz",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command:
        "node dist/cli.js --port 3105 --host 0.0.0.0 --database :memory: --forms ../../corpus/converted/achieve --corpus ../../corpus --mfa-require-global-admin --no-outbox",
      url: "http://127.0.0.1:3105/healthz",
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
