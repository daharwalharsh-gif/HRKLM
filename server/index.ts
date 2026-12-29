/**
 * Entry point on Hostinger (built to server-dist/index.mjs by `npm run build:hostinger`).
 *
 * Environment (set in hPanel → the website → Node.js → Environment variables):
 *   DB_HOST (127.0.0.1) · DB_PORT (3306) · DB_NAME · DB_USER · DB_PASSWORD
 *   ADMIN_EMAIL · ADMIN_PASSWORD · ADMIN_NAME   first start only: the administrator login
 *   SESSION_SECRET   optional; generated and kept in the database when absent
 *   FILES_DIR        optional; default ~/klm-hrms-files (outside the app folder)
 *   PORT             set by Hostinger
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "./app";

const env = process.env;
const here = dirname(fileURLToPath(import.meta.url));

const missing = ["DB_NAME", "DB_USER", "DB_PASSWORD"].filter((k) => !env[k]);
if (missing.length) console.error(`[klm-hrms] missing environment variables: ${missing.join(", ")}`);

const server = createServer({
  store: {
    // Hostinger writes DB_HOST=localhost; Node may resolve that to ::1, which the database user is not granted.
    host: !env.DB_HOST || env.DB_HOST === "localhost" ? "127.0.0.1" : env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || "",
    password: env.DB_PASSWORD || "",
    database: env.DB_NAME || "",
  },
  staticDir: env.STATIC_DIR || join(here, "..", "dist"),
  admin: env.ADMIN_EMAIL && env.ADMIN_PASSWORD ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: env.ADMIN_NAME } : undefined,
  seedDemo: env.SEED_DEMO === "1",
  testReset: env.KLM_TEST_RESET === "1",
  sessionSecret: env.SESSION_SECRET || undefined,
  filesDir: env.FILES_DIR || undefined,
  bootstrapLoginFile: join(here, "..", "bootstrap-login.json"),
});

const port = Number(env.PORT || 3000);
void server.listen(port, env.HOST || undefined).then(() => console.log(`[klm-hrms] listening on ${port}`));
