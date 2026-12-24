import { defineConfig, devices } from "@playwright/test";

/** E2E runs against the local demo backend (IndexedDB), so no Supabase project is needed. */
export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5179",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  // Uses the locally installed Chrome (no browser download needed). Run `npx playwright install chromium` and drop `channel` to use the bundled one.
  projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1440, height: 900 } } }],
  webServer: {
    // Production build + preview: deterministic (no HMR reloads mid-test) and closest to what ships.
    command: "npx vite build && npx vite preview --port 5179 --strictPort",
    url: "http://localhost:5179",
    reuseExistingServer: false,
    timeout: 240_000,
    env: { VITE_DATA_MODE: "local" },
  },
});
