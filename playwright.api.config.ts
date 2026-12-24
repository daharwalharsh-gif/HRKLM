import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * The same E2E suite against the Hostinger build: the Node.js server (server/) on a
 * MariaDB / MySQL database. Needs a disposable database, e.g. a local MariaDB:
 *   KLM_E2E_DB_PORT=3307 KLM_E2E_DB_NAME=klm_e2e npx playwright test -c playwright.api.config.ts
 * The server seeds the sample company and exposes a reset hook only for this run.
 */
process.env.KLM_E2E_API = "1";
const env = process.env;

export default defineConfig({
  ...base,
  use: { ...base.use, baseURL: "http://127.0.0.1:5180" },
  webServer: {
    command: "npm run build:hostinger && node server-dist/index.mjs",
    url: "http://127.0.0.1:5180/api/health",
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "ignore",
    env: {
      PORT: "5180",
      HOST: "127.0.0.1",
      DB_HOST: env.KLM_E2E_DB_HOST ?? "127.0.0.1",
      DB_PORT: env.KLM_E2E_DB_PORT ?? "3307",
      DB_USER: env.KLM_E2E_DB_USER ?? "root",
      DB_PASSWORD: env.KLM_E2E_DB_PASSWORD ?? "",
      DB_NAME: env.KLM_E2E_DB_NAME ?? "klm_e2e",
      SEED_DEMO: "1",
      KLM_TEST_RESET: "1",
      FILES_DIR: env.KLM_E2E_FILES_DIR ?? "test-results/e2e-files",
    },
  },
});
