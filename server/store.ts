/**
 * MySQL / MariaDB persistence for the HRMS engine.
 *
 * Layout (one database):
 *  - one table per HRMS table (employees, attendance, …): id, company_id, employee_id,
 *    data (the row as JSON text), updated_at;
 *  - audit_logs with real columns (it grows fastest, so it is read with SQL instead of
 *    being held in memory);
 *  - _auth: logins (scrypt hashes) · _changes: write log that keeps several server
 *    processes in step · _meta: settings such as the schema version.
 *
 * The engine keeps every other table in memory. A write runs under a database-wide
 * lock: catch up on other processes' changes, run the operation, write the rows it
 * touched in one transaction.
 */
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import type { ListOptions } from "../src/data/datasource";
import { DataError } from "../src/data/datasource";
import { AUTH_TABLE, LOCAL_DB_VERSION, LOCAL_TABLES, type AnyRow, type Credential, type LocalDB } from "../src/data/local/engine";
import type { TableName } from "../src/data/types";

export type ServerCredential = Credential & { token_version?: number };

const ROW_TABLES = LOCAL_TABLES.filter((t) => t !== "audit_logs");
const AUDIT_COLUMNS = ["id", "company_id", "user_id", "actor_name", "action", "entity", "entity_id", "employee_id", "summary", "old_data", "new_data", "created_at"] as const;
const AUDIT_FILTERABLE = new Set<string>(AUDIT_COLUMNS.filter((c) => c !== "old_data" && c !== "new_data"));
const SCHEMA_VERSION = "1";
const WRITE_LOCK = "klm_hrms_write";
const BATCH = 400;

const q = (name: string) => "`" + name.replace(/`/g, "") + "`";

export interface StoreConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export class MySqlStore {
  readonly pool: Pool;
  /** Highest _changes.seq this process has applied. */
  lastSeq = 0;

  constructor(cfg: StoreConfig) {
    this.pool = mysql.createPool({
      ...cfg,
      waitForConnections: true,
      connectionLimit: 8,
      charset: "utf8mb4",
      supportBigNumbers: true,
      dateStrings: true,
      enableKeepAlive: true,
    });
  }

  async close() {
    await this.pool.end();
  }

  /* ---------------------------------------------------------------- */
  /* schema                                                            */
  /* ---------------------------------------------------------------- */

  async ensureSchema() {
    const opts = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
    for (const t of ROW_TABLES) {
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS ${q(t)} (
          id VARCHAR(64) NOT NULL PRIMARY KEY,
          company_id VARCHAR(64) NULL,
          employee_id VARCHAR(64) NULL,
          data LONGTEXT NOT NULL,
          updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
          KEY company_idx (company_id),
          KEY employee_idx (employee_id)
        ) ${opts}`,
      );
    }
    await this.pool.query(
      `CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NULL,
        actor_name VARCHAR(255) NULL,
        action VARCHAR(32) NOT NULL,
        entity VARCHAR(64) NOT NULL,
        entity_id VARCHAR(64) NULL,
        employee_id VARCHAR(64) NULL,
        summary TEXT NULL,
        old_data LONGTEXT NULL,
        new_data LONGTEXT NULL,
        created_at VARCHAR(40) NOT NULL,
        KEY company_time (company_id, created_at),
        KEY company_employee (company_id, employee_id, created_at),
        KEY company_entity (company_id, entity, entity_id)
      ) ${opts}`,
    );
    await this.pool.query(
      `CREATE TABLE IF NOT EXISTS _auth (
        user_id VARCHAR(64) NOT NULL PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        token_version INT NOT NULL DEFAULT 0,
        UNIQUE KEY email_uq (email)
      ) ${opts}`,
    );
    await this.pool.query(
      `CREATE TABLE IF NOT EXISTS _changes (
        seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        tbl VARCHAR(64) NOT NULL,
        row_id VARCHAR(64) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ${opts}`,
    );
    await this.pool.query(`CREATE TABLE IF NOT EXISTS _meta (k VARCHAR(64) NOT NULL PRIMARY KEY, v TEXT NOT NULL) ${opts}`);
    await this.setMeta("schema_version", SCHEMA_VERSION);
  }

  async getMeta(k: string): Promise<string | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>("SELECT v FROM _meta WHERE k = ?", [k]);
    return rows[0]?.v ?? null;
  }

  async setMeta(k: string, v: string, conn: Pool | PoolConnection = this.pool) {
    await conn.query("INSERT INTO _meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [k, v]);
  }

  /* ---------------------------------------------------------------- */
  /* whole-database load / seed                                        */
  /* ---------------------------------------------------------------- */

  async isInitialized() {
    return (await this.getMeta("initialized")) === "1";
  }

  /** Write a freshly built database (first start). Replaces whatever is there. */
  async seed(db: LocalDB) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const t of ROW_TABLES) await conn.query(`DELETE FROM ${q(t)}`);
      await conn.query("DELETE FROM audit_logs");
      await conn.query("DELETE FROM _auth");
      for (const t of ROW_TABLES) await this.writeRows(conn, t, db[t] as unknown as AnyRow[]);
      await this.writeAudit(conn, db.audit_logs as unknown as AnyRow[]);
      for (const c of db.__auth as ServerCredential[]) await this.writeCred(conn, c);
      await this.setMeta("initialized", "1", conn);
      await conn.query("INSERT INTO _changes (tbl, row_id) VALUES ('*', '*')"); // tells other processes to reload
      await conn.commit();
    } catch (e) {
      await conn.rollback().catch(() => undefined);
      throw e;
    } finally {
      conn.release();
    }
  }

  /** Every table except audit_logs (read with SQL), plus logins. */
  async loadAll(): Promise<LocalDB> {
    const [[seqRow]] = await this.pool.query<RowDataPacket[]>("SELECT COALESCE(MAX(seq), 0) AS s FROM _changes");
    const db = { __version: LOCAL_DB_VERSION, __auth: [] } as unknown as LocalDB;
    for (const t of LOCAL_TABLES) (db as unknown as Record<string, unknown[]>)[t] = [];
    for (const t of ROW_TABLES) {
      const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT data FROM ${q(t)}`);
      (db as unknown as Record<string, unknown[]>)[t] = rows.map((r) => JSON.parse(r.data as string));
    }
    const [creds] = await this.pool.query<RowDataPacket[]>("SELECT user_id, email, password_hash, token_version FROM _auth");
    db.__auth = creds.map((c) => ({ user_id: c.user_id, email: c.email, password: c.password_hash, token_version: Number(c.token_version) })) as ServerCredential[];
    this.lastSeq = Number(seqRow.s);
    return db;
  }

  /* ---------------------------------------------------------------- */
  /* writes                                                            */
  /* ---------------------------------------------------------------- */

  private async writeRows(conn: PoolConnection, table: string, rows: AnyRow[]) {
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const values = chunk.map((r) => [r.id, (table === "companies" ? r.id : r.company_id) ?? null, (r.employee_id as string | null | undefined) ?? null, JSON.stringify(r)]);
      await conn.query(
        `INSERT INTO ${q(table)} (id, company_id, employee_id, data) VALUES ? ON DUPLICATE KEY UPDATE company_id = VALUES(company_id), employee_id = VALUES(employee_id), data = VALUES(data)`,
        [values],
      );
    }
  }

  private async writeAudit(conn: PoolConnection, rows: AnyRow[]) {
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const values = chunk.map((r) =>
        AUDIT_COLUMNS.map((c) => {
          const v = r[c];
          if (c === "old_data" || c === "new_data") return v == null ? null : JSON.stringify(v);
          return v ?? null;
        }),
      );
      await conn.query(`INSERT IGNORE INTO audit_logs (${AUDIT_COLUMNS.join(", ")}) VALUES ?`, [values]);
    }
  }

  private async writeCred(conn: PoolConnection, c: ServerCredential) {
    await conn.query(
      "INSERT INTO _auth (user_id, email, password_hash, token_version) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE email = VALUES(email), password_hash = VALUES(password_hash), token_version = VALUES(token_version)",
      [c.user_id, c.email.toLowerCase(), c.password, c.token_version ?? 0],
    );
  }

  /**
   * Write the rows an operation touched, in one transaction on `conn`, and log them
   * for other processes. Audit rows are moved out of memory once stored.
   */
  async persist(conn: PoolConnection, db: LocalDB, touched: Map<string, Set<string>>) {
    if (!touched.size) return;
    await conn.beginTransaction();
    try {
      const changes: [string, string][] = [];
      for (const [table, ids] of touched) {
        if (table === "audit_logs") {
          await this.writeAudit(conn, (db.audit_logs as unknown as AnyRow[]).filter((r) => ids.has(r.id)));
          continue;
        }
        if (table === AUTH_TABLE) {
          for (const id of ids) {
            const c = db.__auth.find((x) => x.user_id === id) as ServerCredential | undefined;
            if (c) await this.writeCred(conn, c);
            else await conn.query("DELETE FROM _auth WHERE user_id = ?", [id]);
            changes.push([AUTH_TABLE, id]);
          }
          continue;
        }
        const arr = db[table as TableName] as unknown as AnyRow[] | undefined;
        if (!arr) throw new Error(`Unknown table ${table}`);
        const byId = new Map(arr.map((r) => [r.id, r]));
        const upserts: AnyRow[] = [];
        const deletes: string[] = [];
        for (const id of ids) {
          const r = byId.get(id);
          if (r) upserts.push(r);
          else deletes.push(id);
          changes.push([table, id]);
        }
        if (upserts.length) await this.writeRows(conn, table, upserts);
        for (let i = 0; i < deletes.length; i += BATCH) await conn.query(`DELETE FROM ${q(table)} WHERE id IN (?)`, [deletes.slice(i, i + BATCH)]);
      }
      for (let i = 0; i < changes.length; i += BATCH) await conn.query("INSERT INTO _changes (tbl, row_id) VALUES ?", [changes.slice(i, i + BATCH)]);
      const [[m]] = await conn.query<RowDataPacket[]>("SELECT COALESCE(MAX(seq), 0) AS s FROM _changes");
      await conn.commit();
      this.lastSeq = Number(m.s);
    } catch (e) {
      await conn.rollback().catch(() => undefined);
      throw e;
    }
    db.audit_logs.length = 0;
  }

  /** Run `fn` while holding the database-wide write lock (one writer across all processes). */
  async withWriteLock<R>(fn: (conn: PoolConnection) => Promise<R>): Promise<R> {
    const conn = await this.pool.getConnection();
    try {
      const [[r]] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?, 20) AS ok", [WRITE_LOCK]);
      if (Number(r.ok) !== 1) throw new DataError("The server is busy saving other changes. Please try again.", "503");
      try {
        return await fn(conn);
      } finally {
        await conn.query("SELECT RELEASE_LOCK(?)", [WRITE_LOCK]).catch(() => undefined);
      }
    } finally {
      conn.release();
    }
  }

  /* ---------------------------------------------------------------- */
  /* catching up with other processes                                  */
  /* ---------------------------------------------------------------- */

  /**
   * Apply rows other processes wrote since lastSeq. Returns "reload" when the whole
   * database must be read again (re-seed, or too far behind).
   */
  async catchUp(db: LocalDB, conn: Pool | PoolConnection = this.pool): Promise<"ok" | "reload"> {
    const [changes] = await conn.query<RowDataPacket[]>("SELECT seq, tbl, row_id FROM _changes WHERE seq > ? ORDER BY seq LIMIT 5001", [this.lastSeq]);
    if (!changes.length) return "ok";
    if (changes.length > 5000 || changes.some((c) => c.tbl === "*")) return "reload";
    const pruned = Number((await this.getMeta("pruned_below")) ?? 0);
    if (this.lastSeq < pruned) return "reload";
    const byTable = new Map<string, Set<string>>();
    for (const c of changes) {
      let s = byTable.get(c.tbl);
      if (!s) byTable.set(c.tbl, (s = new Set()));
      s.add(c.row_id);
    }
    await this.refresh(db, byTable, conn);
    this.lastSeq = Number(changes[changes.length - 1].seq);
    return "ok";
  }

  /** Replace the given rows in memory with what the database holds (deleting the missing). */
  async refresh(db: LocalDB, byTable: Map<string, Set<string>>, conn: Pool | PoolConnection = this.pool) {
    for (const [table, idSet] of byTable) {
      if (table === "audit_logs") continue;
      const ids = [...idSet];
      if (table === AUTH_TABLE) {
        const [rows] = await conn.query<RowDataPacket[]>("SELECT user_id, email, password_hash, token_version FROM _auth WHERE user_id IN (?)", [ids]);
        const fresh = new Map(rows.map((c) => [c.user_id as string, { user_id: c.user_id, email: c.email, password: c.password_hash, token_version: Number(c.token_version) } as ServerCredential]));
        db.__auth = (db.__auth as ServerCredential[]).filter((c) => !idSet.has(c.user_id) || fresh.has(c.user_id)).map((c) => fresh.get(c.user_id) ?? c);
        for (const [id, c] of fresh) if (!db.__auth.some((x) => x.user_id === id)) db.__auth.push(c);
        continue;
      }
      const arr = db[table as TableName] as unknown as AnyRow[] | undefined;
      if (!arr) continue;
      const fresh = new Map<string, AnyRow>();
      for (let i = 0; i < ids.length; i += BATCH) {
        const [rows] = await conn.query<RowDataPacket[]>(`SELECT id, data FROM ${q(table)} WHERE id IN (?)`, [ids.slice(i, i + BATCH)]);
        for (const r of rows) fresh.set(r.id as string, JSON.parse(r.data as string));
      }
      for (let i = arr.length - 1; i >= 0; i--) {
        const id = arr[i].id;
        if (!idSet.has(id)) continue;
        const f = fresh.get(id);
        if (f) {
          arr[i] = f;
          fresh.delete(id);
        } else arr.splice(i, 1);
      }
      for (const r of fresh.values()) arr.push(r);
    }
  }

  /** Keep the change log short: entries older than two days are no longer needed. */
  async pruneChanges() {
    const [[r]] = await this.pool.query<RowDataPacket[]>("SELECT COALESCE(MAX(seq), 0) AS s FROM _changes WHERE created_at < (NOW() - INTERVAL 2 DAY)");
    const below = Number(r.s);
    if (below > 0) {
      await this.setMeta("pruned_below", String(below));
      await this.pool.query("DELETE FROM _changes WHERE seq <= ?", [below]);
    }
  }

  /* ---------------------------------------------------------------- */
  /* audit log (SQL)                                                   */
  /* ---------------------------------------------------------------- */

  private auditWhere(scope: { companyId: string; all: boolean; employeeIds: string[] }, opts: ListOptions, extra?: { id: string }) {
    const where: string[] = ["company_id = ?"];
    const args: unknown[] = [scope.companyId];
    if (!scope.all) {
      if (!scope.employeeIds.length) where.push("1 = 0");
      else {
        where.push("employee_id IN (?)");
        args.push(scope.employeeIds);
      }
    }
    if (extra) {
      where.push("id = ?");
      args.push(extra.id);
    }
    for (const fl of opts.filters ?? []) {
      if (!AUDIT_FILTERABLE.has(fl.col)) throw new DataError(`Cannot filter audit log by ${fl.col}`);
      const col = q(fl.col);
      switch (fl.op) {
        case "eq":
          if (fl.value == null) where.push(`${col} IS NULL`);
          else {
            where.push(`${col} = ?`);
            args.push(String(fl.value));
          }
          break;
        case "neq":
          where.push(`${col} <> ?`);
          args.push(String(fl.value));
          break;
        case "gt":
        case "gte":
        case "lt":
        case "lte":
          where.push(`${col} ${{ gt: ">", gte: ">=", lt: "<", lte: "<=" }[fl.op]} ?`);
          args.push(String(fl.value));
          break;
        case "ilike":
          where.push(`${col} LIKE ?`);
          args.push("%" + String(fl.value).replace(/[\\%_]/g, (c) => "\\" + c) + "%");
          break;
        case "in": {
          const list = Array.isArray(fl.value) ? fl.value.map(String) : [];
          if (!list.length) where.push("1 = 0");
          else {
            where.push(`${col} IN (?)`);
            args.push(list);
          }
          break;
        }
        case "is":
          where.push(fl.value === null ? `${col} IS NULL` : `${col} = ?`);
          if (fl.value !== null) args.push(String(fl.value));
          break;
        default:
          throw new DataError("Unsupported filter");
      }
    }
    const term = opts.search?.term?.trim();
    if (term) {
      const cols = opts.search!.columns.filter((c) => AUDIT_FILTERABLE.has(c));
      if (cols.length) {
        where.push("(" + cols.map((c) => `${q(c)} LIKE ?`).join(" OR ") + ")");
        for (let i = 0; i < cols.length; i++) args.push("%" + term.replace(/[\\%_]/g, (c) => "\\" + c) + "%");
      }
    }
    return { sql: where.join(" AND "), args };
  }

  private auditRow(r: RowDataPacket): AnyRow {
    const out: Record<string, unknown> = {};
    for (const c of AUDIT_COLUMNS) out[c] = r[c] ?? null;
    out.old_data = r.old_data ? JSON.parse(r.old_data as string) : null;
    out.new_data = r.new_data ? JSON.parse(r.new_data as string) : null;
    return out as AnyRow;
  }

  async auditList(scope: { companyId: string; all: boolean; employeeIds: string[] }, opts: ListOptions) {
    const { sql, args } = this.auditWhere(scope, opts);
    const order = (opts.order?.length ? opts.order : [{ col: "created_at", asc: false }]).filter((o) => AUDIT_FILTERABLE.has(o.col));
    const orderSql = order.length ? " ORDER BY " + order.map((o) => `${q(o.col)} ${o.asc === false ? "DESC" : "ASC"}`).join(", ") : "";
    let limitSql = "";
    if (opts.range) limitSql = ` LIMIT ${Math.max(0, Math.floor(opts.range[1] - opts.range[0] + 1))} OFFSET ${Math.max(0, Math.floor(opts.range[0]))}`;
    else if (opts.limit) limitSql = ` LIMIT ${Math.max(0, Math.floor(opts.limit))}`;
    const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT ${AUDIT_COLUMNS.join(", ")} FROM audit_logs WHERE ${sql}${orderSql}${limitSql}`, args);
    const [[c]] = await this.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${sql}`, args);
    return { rows: rows.map((r) => this.auditRow(r)), count: Number(c.n) };
  }

  async auditGet(scope: { companyId: string; all: boolean; employeeIds: string[] }, id: string) {
    const { sql, args } = this.auditWhere(scope, {}, { id });
    const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT ${AUDIT_COLUMNS.join(", ")} FROM audit_logs WHERE ${sql} LIMIT 1`, args);
    return rows[0] ? this.auditRow(rows[0]) : null;
  }
}
