import { defineConfig } from "@playwright/test";

const WEB = "http://localhost:5174";
const API = "http://127.0.0.1:8001";

/** Starts its own API, worker, database content and production build, apart from the development ones. */
export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  expect: { timeout: 15_000 },
  timeout: 60_000,
  use: {
    baseURL: WEB,
    locale: "cs-CZ",
    timezoneId: "Europe/Prague",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "uv run python -m scripts.e2e_server",
      cwd: "../backend",
      url: `${API}/api/health/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npm run build && npm run preview",
      url: WEB,
      env: { PORT: "5174", API_PROXY_TARGET: API },
      reuseExistingServer: false,
    },
  ],
});
