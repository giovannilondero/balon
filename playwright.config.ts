import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:8791";
export default defineConfig({
  testDir: "./e2e",
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: true,
  workers: 1,
  use: {
    baseURL,
    locale: "en-US",
    trace: "on-first-retry",
    // The CI runner has no hardware GPU.
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: "pnpm exec wrangler dev --local --ip 127.0.0.1 --port 8791 --show-interactive-dev-session=false",
    url: baseURL,
    env: { WRANGLER_SEND_METRICS: "false" },
  },
});
