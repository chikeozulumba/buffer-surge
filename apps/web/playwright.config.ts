import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// DATABASE_URL etc. for the test's seeding (CI sets them in the environment).
if (existsSync("../../.env")) process.loadEnvFile("../../.env");

// The smoke test runs the production web bundle in `wrangler dev` (https, so
// Buffer-style secure cookies work) in front of the real API, with Buffer's
// OAuth and GraphQL answered by fixtures. Separate ports from `pnpm dev`.
const WEB = "https://localhost:5180";
const API_PORT = 3100;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: WEB, ignoreHTTPSErrors: true, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm --filter @surge/api e2e:server",
      url: `http://localhost:${API_PORT}/api/health`,
      // Own BullMQ prefix: jobs it queues (e.g. the sync after sign-in) never reach a dev worker.
      env: {
        PORT: String(API_PORT),
        BETTER_AUTH_URL: WEB,
        NODE_ENV: "test",
        BULLMQ_PREFIX: "e2e",
        // The mocked Buffer accepts every scope, whatever the local .env says.
        BUFFER_INSIGHTS_SCOPE: "on",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command:
        "pnpm build && pnpm exec wrangler dev -c dist/surge_web/wrangler.json --port 5180 " +
        "--local-protocol https --https-key-path .certs/key.pem --https-cert-path .certs/cert.pem " +
        `--var API_ORIGIN:http://localhost:${API_PORT}`,
      url: `${WEB}/`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
