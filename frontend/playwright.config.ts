import { defineConfig } from "@playwright/test";

const port = process.env.PORT ?? "5173";

/** The backend, its worker and the seeded database must already be running. */
export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  use: {
    baseURL: `http://localhost:${port}`,
    locale: "cs-CZ",
    timezoneId: "Europe/Prague",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev",
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
  },
});
