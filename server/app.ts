/**
 * KLM HRMS server for Hostinger: serves the built app (dist/) and the /api the
 * browser's ApiDataSource talks to. All rules run in the shared engine
 * (src/data/local/engine.ts); data lives in MySQL / MariaDB (./store.ts).
 */
import express, { type NextFunction, type Request, type Response } from "express";
import compression from "compression";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { DataError, type Filter, type ListOptions } from "../src/data/datasource";
import { Engine, LOCAL_TABLES, type AnyRow } from "../src/data/local/engine";
import { buildSeed } from "../src/data/local/seed";
import type { TableName } from "../src/data/types";
import * as A from "./auth";
import { BUCKETS, FileStore, fileHeaders, type Bucket } from "./files";
import { MySqlStore, type ServerCredential, type StoreConfig } from "./store";

export interface ServerConfig {
  store: StoreConfig;
  /** Folder with the built front end (index.html); null for API only. */
  staticDir: string | null;
  /** First administrator, used only when the database is empty. */
  admin?: { email: string; password: string; name?: string };
  /** Seed the sample company instead of an empty one (testing only). */
  seedDemo?: boolean;
  /** Expose POST /api/__test/reset (testing only — never in production). */
  testReset?: boolean;
  sessionSecret?: string;
  filesDir?: string;
  /**
   * One-time login bootstrap: a JSON file { email, full_name, role_key, password_hash } (scrypt hash, never
   * the password) that creates that login at start-up when no login has that email, then is deleted.
   * Only someone who can put files on the server can use it.
   */
  bootstrapLoginFile?: string;
}

const MAX_ROWS = 5000;
const READ_ONLY_RPC = new Set(["employee_directory"]);

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Drop keys that could reach an object's prototype. */
function clean<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clean) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (k !== "__proto__" && k !== "constructor" && k !== "prototype") out[k] = clean(x);
    return out as T;
  }
  return v;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function asTable(t: unknown): TableName {
  if (typeof t !== "string" || !LOCAL_TABLES.includes(t as TableName)) throw new HttpError(400, "Unknown table");
  return t as TableName;
}
function asRows(v: unknown): AnyRow[] {
  if (!Array.isArray(v) || v.length > MAX_ROWS || !v.every(isObj)) throw new HttpError(400, "Invalid rows");
  return clean(v) as AnyRow[];
}
function asFilters(v: unknown): Filter[] {
  if (v == null) return [];
  if (!Array.isArray(v) || !v.every((x) => isObj(x) && typeof x.col === "string" && typeof x.op === "string")) throw new HttpError(400, "Invalid filters");
  return clean(v) as Filter[];
}
function asOpts(v: unknown): ListOptions {
  if (v == null) return {};
  if (!isObj(v)) throw new HttpError(400, "Invalid options");
  const o = clean(v) as ListOptions;
  return { ...o, filters: asFilters(o.filters) };
}
function asId(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > 64) throw new HttpError(400, "Invalid id");
  return v;
}

function statusOf(e: unknown): number {
  if (e instanceof HttpError) return e.status;
  if (e instanceof DataError) {
    if (e.code === "401") return 401;
    if (e.code === "42501") return 403;
    if (e.code === "23505") return 409;
    if (e.code === "503") return 503;
    return 400;
  }
  const s = (e as { status?: number })?.status;
  return typeof s === "number" ? s : 500;
}

export function createServer(cfg: ServerConfig) {
  const store = new MySqlStore(cfg.store);
  const files = new FileStore(cfg.filesDir);
  const engineOpts = { hashPassword: A.hashPassword, verifyPassword: A.verifyPassword };
  let engine!: Engine;
  let secret = cfg.sessionSecret ?? "";
  let initError: string | null = null;

  /* ---------------- start-up ---------------- */

  async function reloadAll() {
    engine = new Engine(await store.loadAll(), engineOpts);
  }

  async function seedDatabase(kind: "demo" | "empty") {
    const db = buildSeed({ empty: kind === "empty" });
    if (kind === "empty") {
      if (!cfg.admin?.email || !cfg.admin.password) throw new Error("First start: set ADMIN_EMAIL and ADMIN_PASSWORD so the administrator login can be created.");
      const email = cfg.admin.email.trim().toLowerCase();
      A.assertPassword(cfg.admin.password);
      const admin = db.users.find((u) => db.__auth.some((c) => c.user_id === u.id))!;
      admin.email = email;
      admin.full_name = cfg.admin.name?.trim() || "HR Administrator";
      db.__auth = [{ user_id: admin.id, email, password: A.hashPassword(cfg.admin.password), token_version: 0 } as ServerCredential];
      db.companies[0].email = email;
      db.audit_logs.length = 0;
    } else {
      db.__auth = db.__auth.map((c) => ({ ...c, password: A.hashPassword(c.password), token_version: 0 }));
    }
    await store.seed(db);
  }

  const ready = (async () => {
    await store.ensureSchema();
    if (!secret) {
      secret = (await store.getMeta("session_secret")) ?? "";
      if (!secret) {
        secret = randomBytes(32).toString("hex");
        await store.setMeta("session_secret", secret);
      }
    }
    if (!(await store.isInitialized())) await seedDatabase(cfg.seedDemo ? "demo" : "empty");
    await store.pruneChanges().catch((e) => console.error("[klm-hrms] change-log prune failed:", e?.message));
    await reloadAll();
    console.log(`[klm-hrms] ready: ${engine.db.employees.length} employees, ${engine.db.users.length} logins`);
  })().catch((e) => {
    initError = (e as Error).message;
    console.error("[klm-hrms] start-up failed:", initError);
  });

  async function whenReady() {
    await ready;
    if (initError) throw new HttpError(503, `Server not ready: ${initError}`);
  }

  async function bootstrapLogin(file: string) {
    if (!existsSync(file)) return;
    const b = JSON.parse(readFileSync(file, "utf8")) as { email?: string; full_name?: string; role_key?: string; password_hash?: string };
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!email || !/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/.test(String(b.password_hash ?? ""))) throw new Error("bootstrap login: email and a scrypt password_hash are required");
    if (engine.db.__auth.some((c) => c.email.toLowerCase() === email)) {
      console.log(`[klm-hrms] bootstrap login: ${email} already exists, nothing to do`);
    } else {
      // The engine needs an administrator's context to create a login; the audit entry is then marked as the
      // server bootstrap, so the log never claims that administrator did it.
      const admin = engine.db.users.find((u) => u.is_active && engine.db.roles.find((r) => r.id === u.role_id)?.key === "company_admin");
      const role = admin && engine.db.roles.find((r) => r.company_id === admin.company_id && r.key === (b.role_key || "super_admin"));
      if (!admin || !role) throw new Error("bootstrap login: no active Company Admin or role not found");
      await write(() => {
        const { user_id } = engine.createUser(admin.id, { email, password: randomBytes(24).toString("hex"), full_name: String(b.full_name || "Super Admin").slice(0, 200), role_id: role.id, employee_id: null });
        engine.db.__auth.find((c) => c.user_id === user_id)!.password = String(b.password_hash);
        const log = engine.db.audit_logs.find((l) => l.entity === "users" && l.entity_id === user_id && l.action === "create");
        if (log) Object.assign(log, { user_id: null, actor_name: "System (server bootstrap)", summary: "Login created at server start-up from bootstrap-login.json" });
      });
      console.log(`[klm-hrms] bootstrap login: created ${email} (${role.name})`);
    }
    try {
      unlinkSync(file);
    } catch {
      /* read-only deploy folder: the next deploy drops it */
    }
  }
  if (cfg.bootstrapLoginFile) {
    const file = cfg.bootstrapLoginFile;
    void ready.then(() => (initError ? undefined : bootstrapLogin(file))).catch((e) => console.error("[klm-hrms] bootstrap login failed:", (e as Error).message));
  }

  /* ---------------- one operation at a time per process ---------------- */

  let chain: Promise<unknown> = Promise.resolve();
  function serial<R>(fn: () => Promise<R>): Promise<R> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  function sessionOf(req: Request): A.TokenData | null {
    const tok = A.readToken(secret, A.parseCookies(req.headers.cookie)[A.SESSION_COOKIE]);
    if (!tok) return null;
    const cred = engine.db.__auth.find((c) => c.user_id === tok.u) as ServerCredential | undefined;
    if (!cred || (cred.token_version ?? 0) !== tok.v) return null;
    return engine.activeUser(tok.u) ? tok : null;
  }

  function uidOf(req: Request): string {
    const s = sessionOf(req);
    if (!s) throw new DataError("Your session has ended. Please sign in again.", "401");
    return s.u;
  }

  /** Read: catch up with other processes, then answer from memory. */
  async function read<R>(fn: () => R): Promise<R> {
    await whenReady();
    return serial(async () => {
      if ((await store.catchUp(engine.db)) === "reload") await reloadAll();
      return fn();
    });
  }

  /** Write: under the database lock, run the operation and store exactly the rows it touched. */
  async function write<R>(fn: () => R, beforeSave?: (touched: Map<string, Set<string>>) => void): Promise<R> {
    await whenReady();
    return serial(() =>
      store.withWriteLock(async (conn) => {
        if ((await store.catchUp(engine.db, conn)) === "reload") await reloadAll();
        engine.takeTouched();
        let result: R;
        try {
          result = fn();
        } catch (e) {
          await revert(engine.takeTouched(), conn);
          throw e;
        }
        const touched = engine.takeTouched();
        try {
          beforeSave?.(touched);
          await store.persist(conn, engine.db, touched);
        } catch (e) {
          await revert(touched, conn);
          throw e;
        }
        return result;
      }),
    );
  }

  /** Undo in-memory changes of a failed operation by re-reading those rows. */
  async function revert(touched: Map<string, Set<string>>, conn: Parameters<MySqlStore["refresh"]>[2]) {
    engine.db.audit_logs.length = 0;
    touched.delete("audit_logs");
    if (touched.size) await store.refresh(engine.db, touched, conn);
  }

  function bumpTokenVersion(userId: string) {
    return () => {
      const c = engine.db.__auth.find((x) => x.user_id === userId) as ServerCredential | undefined;
      if (c) c.token_version = (c.token_version ?? 0) + 1;
    };
  }

  function issueCookie(req: Request, res: Response, userId: string) {
    const c = engine.db.__auth.find((x) => x.user_id === userId) as ServerCredential | undefined;
    const token = A.signToken(secret, { u: userId, v: c?.token_version ?? 0, e: Date.now() + A.SESSION_TTL_MS });
    res.setHeader("Set-Cookie", A.sessionCookie(token, req.secure));
  }

  /* ---------------- app ---------------- */

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(compression());
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });

  const ah = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

  // Every state-changing API call must carry this header: browsers cannot add it to
  // cross-site requests without a CORS preflight, which this server never grants.
  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "HEAD" && req.get("x-klm-hrms") !== "1") return res.status(403).json({ error: "Missing request header" });
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: !initError, mode: "api", ready: !!engine });
  });

  /* auth */

  app.get(
    "/api/auth/session",
    ah(async (req, res) => {
      const s = await read(() => sessionOf(req));
      if (!s) {
        if (req.headers.cookie?.includes(A.SESSION_COOKIE)) res.setHeader("Set-Cookie", A.sessionCookie(null, req.secure));
        return res.json({ session: null });
      }
      const cred = engine.db.__auth.find((c) => c.user_id === s.u)!;
      issueCookie(req, res, s.u); // sliding expiry
      res.json({ session: { userId: s.u, email: cred.email } });
    }),
  );

  app.post(
    "/api/auth/login",
    express.json({ limit: "20kb" }),
    ah(async (req, res) => {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const password = String(req.body?.password ?? "");
      const key = `${req.ip}|${email}`;
      if (A.loginBlocked(key)) throw new HttpError(429, "Too many failed sign-in attempts. Try again in 15 minutes.");
      let session;
      try {
        session = await write(() => engine.signIn(email, password));
      } catch (e) {
        if (e instanceof DataError) A.loginFailed(key);
        throw e;
      }
      A.loginSucceeded(key);
      issueCookie(req, res, session.userId);
      res.json({ session });
    }),
  );

  app.post("/api/auth/logout", (req, res) => {
    res.setHeader("Set-Cookie", A.sessionCookie(null, req.secure));
    res.json({ ok: true });
  });

  app.post(
    "/api/auth/password",
    express.json({ limit: "20kb" }),
    ah(async (req, res) => {
      const password = A.assertPassword(req.body?.password);
      let uid = "";
      await write(
        () => {
          uid = uidOf(req);
          engine.changePassword(uid, password);
        },
        () => bumpTokenVersion(uid)(),
      );
      issueCookie(req, res, uid); // this browser stays signed in; others are signed out
      res.json({ ok: true });
    }),
  );

  /* user administration */

  app.post(
    "/api/admin/:action",
    express.json({ limit: "50kb" }),
    ah(async (req, res) => {
      const b = clean(req.body ?? {}) as Record<string, unknown>;
      switch (req.params.action) {
        case "create-user": {
          const input = {
            email: String(b.email ?? ""),
            password: A.assertPassword(b.password),
            full_name: String(b.full_name ?? "").slice(0, 200),
            role_id: asId(b.role_id),
            employee_id: b.employee_id ? asId(b.employee_id) : null,
          };
          const out = await write(() => engine.createUser(uidOf(req), input));
          return res.json(out);
        }
        case "set-password": {
          const userId = asId(b.user_id);
          const password = A.assertPassword(b.password);
          await write(() => engine.setPassword(uidOf(req), userId, password), bumpTokenVersion(userId));
          return res.json({ ok: true });
        }
        case "set-active": {
          const userId = asId(b.user_id);
          await write(() => engine.setActive(uidOf(req), userId, b.is_active === true));
          return res.json({ ok: true });
        }
        default:
          throw new HttpError(404, "Unknown action");
      }
    }),
  );

  /* data */

  app.post(
    "/api/db",
    express.json({ limit: "30mb" }),
    ah(async (req, res) => {
      const b = req.body ?? {};
      const op = String(b.op ?? "");
      if (op === "rpc") {
        const fn = String(b.fn ?? "");
        const args = isObj(b.args) ? clean(b.args) : {};
        if (fn === "bootstrap_company") throw new HttpError(400, "This server is set up on first start; company sign-up is not used.");
        const result = READ_ONLY_RPC.has(fn) ? await read(() => engine.rpc(uidOf(req), fn, args)) : await write(() => engine.rpc(uidOf(req), fn, args));
        return res.json({ data: result });
      }
      const table = asTable(b.table);
      switch (op) {
        case "list": {
          const opts = asOpts(b.opts);
          if (table === "audit_logs") {
            const scope = await read(() => engine.auditScope(uidOf(req)));
            return res.json({ data: await store.auditList(scope, opts) });
          }
          return res.json({ data: await read(() => engine.list(uidOf(req), table, opts)) });
        }
        case "get": {
          const id = asId(b.id);
          if (table === "audit_logs") {
            const scope = await read(() => engine.auditScope(uidOf(req)));
            return res.json({ data: await store.auditGet(scope, id) });
          }
          return res.json({ data: await read(() => engine.get(uidOf(req), table, id)) });
        }
        case "insert": {
          const rows = asRows(b.rows);
          const returning = b.returning !== false;
          return res.json({ data: await write(() => engine.insert(uidOf(req), table, rows, { returning })) });
        }
        case "update": {
          const id = asId(b.id);
          if (!isObj(b.patch)) throw new HttpError(400, "Invalid patch");
          const patch = clean(b.patch) as AnyRow;
          return res.json({ data: await write(() => engine.update(uidOf(req), table, id, patch)) });
        }
        case "updateWhere": {
          const filters = asFilters(b.filters);
          if (!isObj(b.patch)) throw new HttpError(400, "Invalid patch");
          const patch = clean(b.patch) as AnyRow;
          return res.json({ data: await write(() => engine.updateWhere(uidOf(req), table, filters, patch)) });
        }
        case "upsert": {
          const rows = asRows(b.rows);
          const onConflict = String(b.onConflict ?? "");
          if (!/^[a-z_]+(,\s*[a-z_]+)*$/.test(onConflict)) throw new HttpError(400, "Invalid conflict columns");
          return res.json({ data: await write(() => engine.upsert(uidOf(req), table, rows, onConflict)) });
        }
        case "remove": {
          const id = asId(b.id);
          await write(() => engine.remove(uidOf(req), table, id));
          return res.json({ data: null });
        }
        case "removeWhere": {
          const filters = asFilters(b.filters);
          await write(() => engine.removeWhere(uidOf(req), table, filters));
          return res.json({ data: null });
        }
        default:
          throw new HttpError(400, "Unknown operation");
      }
    }),
  );

  /* files */

  const fileTarget = (req: Request) => {
    const bucket = req.params.bucket as Bucket;
    const path = req.params[0] ?? "";
    if (!BUCKETS.includes(bucket)) throw new HttpError(404, "Not found");
    const full = files.resolve(bucket, path);
    if (!full) throw new HttpError(400, "Invalid file path");
    return { bucket, path, full };
  };

  app.put(
    "/api/files/:bucket/*",
    express.raw({ type: () => true, limit: "11mb" }),
    ah(async (req, res) => {
      const { bucket, path, full } = fileTarget(req);
      const ok = await read(() => engine.storageAllowed(uidOf(req), bucket, path, "add"));
      if (!ok) throw new HttpError(403, "You don't have permission to upload this file.");
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const problem = files.checkUpload(bucket, req.get("content-type") ?? "", body.length);
      if (problem) throw new HttpError(400, problem);
      await files.save(full, body);
      res.json({ path });
    }),
  );

  app.get(
    "/api/files/:bucket/*",
    ah(async (req, res) => {
      const { bucket, path, full } = fileTarget(req);
      const ok = await read(() => engine.storageAllowed(uidOf(req), bucket, path, "view"));
      if (!ok) throw new HttpError(403, "You don't have permission to open this file.");
      const data = await files.read(full);
      if (!data) throw new HttpError(404, "File not found");
      res.set(fileHeaders(path));
      res.send(data);
    }),
  );

  app.post(
    "/api/files/:bucket",
    express.json({ limit: "100kb" }),
    ah(async (req, res) => {
      const bucket = req.params.bucket as Bucket;
      if (!BUCKETS.includes(bucket) || req.body?.action !== "remove" || !Array.isArray(req.body.paths)) throw new HttpError(400, "Invalid request");
      const paths = (req.body.paths as unknown[]).filter((p): p is string => typeof p === "string").slice(0, 100);
      const allowed = await read(() => {
        const uid = uidOf(req);
        return paths.filter((p) => engine.storageAllowed(uid, bucket, p, "delete"));
      });
      if (allowed.length !== paths.length) throw new HttpError(403, "You don't have permission to delete these files.");
      for (const p of allowed) {
        const full = files.resolve(bucket, p);
        if (full) await files.remove(full);
      }
      res.json({ ok: true });
    }),
  );

  /* testing only */

  if (cfg.testReset) {
    app.post(
      "/api/__test/reset",
      ah(async (_req, res) => {
        await whenReady();
        await serial(async () => {
          await seedDatabase("demo");
          await reloadAll();
        });
        res.json({ ok: true });
      }),
    );
  }

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));

  /* front end */

  if (cfg.staticDir && existsSync(join(cfg.staticDir, "index.html"))) {
    const dir = cfg.staticDir;
    app.use(
      express.static(dir, {
        index: false,
        setHeaders(res, file) {
          if (/[\\/]assets[\\/]/.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          else res.setHeader("Cache-Control", "no-cache");
        },
      }),
    );
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(join(dir, "index.html"));
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const status = statusOf(err);
    const message = status >= 500 && !(err instanceof HttpError) && !(err instanceof DataError) ? "Something went wrong on the server. Please try again." : (err as Error).message;
    if (status >= 500) console.error(`[klm-hrms] ${req.method} ${req.path}:`, err);
    if (status === 401 && req.path.startsWith("/api/")) res.setHeader("Set-Cookie", A.sessionCookie(null, req.secure));
    res.status(status).json({ error: message, code: err instanceof DataError ? err.code : undefined });
  });

  return {
    app,
    ready: ready.then(() => {
      if (initError) throw new Error(initError);
    }),
    store,
    listen(port: number, host?: string): Promise<Server> {
      return new Promise((resolve) => {
        const srv = host ? app.listen(port, host, () => resolve(srv)) : app.listen(port, () => resolve(srv));
      });
    },
    async close() {
      await store.close();
    },
  };
}

