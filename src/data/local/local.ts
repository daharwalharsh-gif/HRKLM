/**
 * Local demo backend: the shared data engine (./engine.ts) persisted in this browser's
 * IndexedDB. Implements the same DataSource contract as Supabase and the Hostinger API.
 */
import type { Bucket, DataSource, Filter, ListOptions, SessionInfo } from "../datasource";
import { DataError } from "../datasource";
import type { InsertOf, RowOf, TableName } from "../types";
import { Engine, LOCAL_DB_VERSION, LOCAL_TABLES, type AnyRow, type LocalDB } from "./engine";
import { idb } from "./idb";

export { LOCAL_DB_VERSION, LOCAL_TABLES };
export type { Credential, LocalDB } from "./engine";

const SESSION_KEY = "hrms-local-session";

export class LocalDataSource implements DataSource {
  readonly mode = "local" as const;
  private engine!: Engine;
  private ready: Promise<void>;
  private session: SessionInfo | null = null;
  private listeners = new Set<(s: SessionInfo | null) => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private dirty = false;
  private urlCache = new Map<string, string>();

  constructor() {
    this.ready = this.load();
  }

  /* ---------------------------------------------------------------- */
  /* persistence                                                       */
  /* ---------------------------------------------------------------- */

  private get db(): LocalDB {
    return this.engine.db;
  }

  private use(db: LocalDB) {
    this.engine = new Engine(db);
  }

  private async load() {
    const stored = await idb.get<LocalDB>("kv", "db");
    if (stored && stored.__version === LOCAL_DB_VERSION) {
      // Tables added after this browser saved its database start empty.
      for (const t of LOCAL_TABLES) if (!Array.isArray((stored as unknown as Record<string, unknown>)[t])) (stored as unknown as Record<string, unknown[]>)[t] = [];
      this.use(stored);
    }
    else {
      const { buildSeed } = await import("./seed");
      this.use(buildSeed());
      await idb.set("kv", "db", this.db);
    }
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw) {
        const s = JSON.parse(raw) as SessionInfo;
        if (this.engine.activeUser(s.userId)) this.session = s;
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * Schedule a save. Writes made in the same tick share one save, and it starts
   * right away: a reload or navigation straight after an action must not lose it.
   */
  private persist() {
    this.engine.takeTouched(); // the whole database is saved, not single rows
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save().catch((e) => console.error("Local DB save failed", e));
    }, 0);
  }

  /** One save at a time; a change made while saving triggers one more. */
  private save(): Promise<void> {
    if (this.saving) return this.saving;
    this.saving = (async () => {
      try {
        while (this.dirty) {
          this.dirty = false;
          await idb.set("kv", "db", this.db);
        }
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  /** Resolve once every change so far is in IndexedDB (actions await this before reporting success). */
  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.saving) await this.saving;
    if (this.dirty) await this.save();
  }

  async resetDemo(empty = false) {
    const { buildSeed } = await import("./seed");
    this.use(buildSeed({ empty }));
    await idb.clear("files");
    await idb.set("kv", "db", this.db);
  }

  async exportBackup(): Promise<string> {
    await this.ready;
    return JSON.stringify(this.db);
  }

  async importBackup(json: string) {
    const parsed = JSON.parse(json) as LocalDB;
    if (!parsed.employees || !parsed.companies) throw new DataError("Not a valid HRMS backup file");
    parsed.__version = LOCAL_DB_VERSION;
    // Backups taken before a table existed simply have none of its rows.
    for (const t of LOCAL_TABLES) if (!Array.isArray(parsed[t])) (parsed as unknown as Record<string, unknown[]>)[t] = [];
    for (const b of parsed.leave_balances) b.encashed ??= 0;
    this.use(parsed);
    this.dirty = true;
    await this.flush();
  }

  /** Demo accounts shown on the login screen (local mode only). */
  async demoAccounts(): Promise<{ email: string; password: string; role: string; name: string }[]> {
    await this.ready;
    return this.db.__auth
      .map((c) => {
        const u = this.db.users.find((x) => x.id === c.user_id);
        const r = u && this.db.roles.find((x) => x.id === u.role_id);
        return u && r && u.is_active ? { email: c.email, password: c.password, role: r.name, name: u.full_name } : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
  }

  private uid(): string {
    if (!this.session) throw new DataError("Not signed in", "401");
    return this.session.userId;
  }

  /** Run a write, then save. */
  private async write<R>(fn: () => R): Promise<R> {
    await this.ready;
    try {
      return fn();
    } finally {
      this.persist();
    }
  }

  /* ---------------------------------------------------------------- */
  /* DataSource                                                        */
  /* ---------------------------------------------------------------- */

  async list<T extends TableName>(table: T, opts: ListOptions = {}) {
    await this.ready;
    const r = this.engine.list(this.uid(), table, opts);
    return { rows: r.rows as unknown as RowOf<T>[], count: r.count };
  }

  async get<T extends TableName>(table: T, id: string) {
    await this.ready;
    return this.engine.get(this.uid(), table, id) as unknown as RowOf<T> | null;
  }

  async insert<T extends TableName>(table: T, rows: InsertOf<T>[], opts?: { returning?: boolean }) {
    return this.write(() => this.engine.insert(this.uid(), table, rows as unknown as AnyRow[], opts) as unknown as RowOf<T>[]);
  }

  async update<T extends TableName>(table: T, id: string, patch: InsertOf<T>) {
    return this.write(() => this.engine.update(this.uid(), table, id, patch as unknown as AnyRow) as unknown as RowOf<T>);
  }

  async updateWhere<T extends TableName>(table: T, filters: Filter[], patch: InsertOf<T>) {
    return this.write(() => this.engine.updateWhere(this.uid(), table, filters, patch as unknown as AnyRow) as unknown as RowOf<T>[]);
  }

  async upsert<T extends TableName>(table: T, rows: InsertOf<T>[], onConflict: string) {
    return this.write(() => this.engine.upsert(this.uid(), table, rows as unknown as AnyRow[], onConflict) as unknown as RowOf<T>[]);
  }

  async remove(table: TableName, id: string) {
    return this.write(() => this.engine.remove(this.uid(), table, id));
  }

  async removeWhere(table: TableName, filters: Filter[]) {
    if (!filters.length) throw new DataError("Refusing to delete without a filter");
    return this.write(() => this.engine.removeWhere(this.uid(), table, filters));
  }

  async rpc<R>(fn: string, args: Record<string, unknown> = {}): Promise<R> {
    if (fn === "employee_directory") {
      await this.ready;
      return this.engine.rpc(this.uid(), fn, args) as R;
    }
    return this.write(() => this.engine.rpc(this.uid(), fn, args) as R);
  }

  /* ---------------------------------------------------------------- */
  /* auth                                                              */
  /* ---------------------------------------------------------------- */

  private emit() {
    for (const l of this.listeners) l(this.session);
  }

  auth = {
    getSession: async () => {
      await this.ready;
      return this.session;
    },
    signIn: async (email: string, password: string) => {
      const s = await this.write(() => this.engine.signIn(email, password));
      this.session = s;
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      this.emit();
      return s;
    },
    signUp: async (): Promise<SessionInfo> => {
      throw new DataError("Company sign-up is only available when connected to Supabase. Use a demo account.");
    },
    signOut: async () => {
      this.session = null;
      localStorage.removeItem(SESSION_KEY);
      this.emit();
    },
    changePassword: async (newPassword: string) => {
      await this.write(() => this.engine.changePassword(this.uid(), newPassword));
    },
    onChange: (cb: (s: SessionInfo | null) => void) => {
      this.listeners.add(cb);
      return () => {
        this.listeners.delete(cb);
      };
    },
  };

  admin = {
    createUser: async (input: { email: string; password: string; full_name: string; role_id: string; employee_id?: string | null }) =>
      this.write(() => this.engine.createUser(this.uid(), input)),
    setPassword: async (userId: string, password: string) => this.write(() => this.engine.setPassword(this.uid(), userId, password)),
    setActive: async (userId: string, isActive: boolean) => this.write(() => this.engine.setActive(this.uid(), userId, isActive)),
  };

  storage = {
    upload: async (bucket: Bucket, path: string, file: Blob) => {
      await idb.set("files", `${bucket}/${path}`, file);
      this.urlCache.delete(`${bucket}/${path}`);
      return path;
    },
    url: async (bucket: Bucket, path: string) => {
      if (/^(https?:|data:|blob:)/.test(path)) return path;
      const key = `${bucket}/${path}`;
      const cached = this.urlCache.get(key);
      if (cached) return cached;
      const blob = await idb.get<Blob>("files", key);
      if (!blob) throw new DataError("File not found in local storage");
      const url = URL.createObjectURL(blob);
      this.urlCache.set(key, url);
      return url;
    },
    remove: async (bucket: Bucket, paths: string[]) => {
      for (const p of paths) {
        await idb.del("files", `${bucket}/${p}`);
        this.urlCache.delete(`${bucket}/${p}`);
      }
    },
  };
}
