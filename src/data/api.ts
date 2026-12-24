/**
 * Data source for the Hostinger deployment: the same contract as Supabase and the local
 * demo, served by this app's own Node.js server (server/) on top of MySQL.
 * The session is an HttpOnly cookie the server sets; JavaScript never sees it.
 */
import type { Bucket, DataSource, Filter, ListOptions, SessionInfo } from "./datasource";
import { DataError } from "./datasource";
import type { InsertOf, RowOf, TableName } from "./types";

const HEADERS = { "content-type": "application/json", "x-klm-hrms": "1" };

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export class ApiDataSource implements DataSource {
  readonly mode = "api" as const;
  private listeners = new Set<(s: SessionInfo | null) => void>();
  private session: SessionInfo | null = null;

  private emit(s: SessionInfo | null) {
    const changed = (s?.userId ?? null) !== (this.session?.userId ?? null);
    this.session = s;
    if (changed) for (const l of this.listeners) l(s);
  }

  private async request<R>(url: string, init: RequestInit = {}): Promise<R> {
    let res: Response;
    try {
      res = await fetch(url, { credentials: "same-origin", ...init, headers: { ...HEADERS, ...(init.headers ?? {}) } });
    } catch {
      throw new DataError("Cannot reach the server. Check your internet connection and try again.", "network");
    }
    const text = await res.text();
    let body: { data?: unknown; error?: string; code?: string } & Record<string, unknown> = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      if (res.status === 401) this.emit(null);
      throw new DataError(body.error || `Request failed (${res.status})`, body.code ?? String(res.status));
    }
    return body as R;
  }

  private async db<R>(payload: Record<string, unknown>): Promise<R> {
    const body = await this.request<{ data: R }>("/api/db", { method: "POST", body: JSON.stringify(payload) });
    return body.data;
  }

  list<T extends TableName>(table: T, opts: ListOptions = {}) {
    return this.db<{ rows: RowOf<T>[]; count: number }>({ op: "list", table, opts });
  }
  get<T extends TableName>(table: T, id: string) {
    return this.db<RowOf<T> | null>({ op: "get", table, id });
  }
  insert<T extends TableName>(table: T, rows: InsertOf<T>[], opts?: { returning?: boolean }) {
    return this.db<RowOf<T>[]>({ op: "insert", table, rows, returning: opts?.returning !== false });
  }
  update<T extends TableName>(table: T, id: string, patch: InsertOf<T>) {
    return this.db<RowOf<T>>({ op: "update", table, id, patch });
  }
  updateWhere<T extends TableName>(table: T, filters: Filter[], patch: InsertOf<T>) {
    return this.db<RowOf<T>[]>({ op: "updateWhere", table, filters, patch });
  }
  upsert<T extends TableName>(table: T, rows: InsertOf<T>[], onConflict: string) {
    return this.db<RowOf<T>[]>({ op: "upsert", table, rows, onConflict });
  }
  async remove(table: TableName, id: string) {
    await this.db({ op: "remove", table, id });
  }
  async removeWhere(table: TableName, filters: Filter[]) {
    if (!filters.length) throw new DataError("Refusing to delete without a filter");
    await this.db({ op: "removeWhere", table, filters });
  }
  rpc<R>(fn: string, args: Record<string, unknown> = {}) {
    return this.db<R>({ op: "rpc", fn, args });
  }

  auth = {
    getSession: async () => {
      const { session } = await this.request<{ session: SessionInfo | null }>("/api/auth/session");
      this.session = session;
      return session;
    },
    signIn: async (email: string, password: string) => {
      const { session } = await this.request<{ session: SessionInfo }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      this.emit(session);
      return session;
    },
    signUp: async (): Promise<SessionInfo> => {
      throw new DataError("Ask your HR administrator to create your login.");
    },
    signOut: async () => {
      await this.request("/api/auth/logout", { method: "POST" }).catch(() => undefined);
      this.emit(null);
    },
    changePassword: async (newPassword: string) => {
      await this.request("/api/auth/password", { method: "POST", body: JSON.stringify({ password: newPassword }) });
    },
    onChange: (cb: (s: SessionInfo | null) => void) => {
      this.listeners.add(cb);
      return () => {
        this.listeners.delete(cb);
      };
    },
  };

  admin = {
    createUser: (input: { email: string; password: string; full_name: string; role_id: string; employee_id?: string | null }) =>
      this.request<{ user_id: string }>("/api/admin/create-user", { method: "POST", body: JSON.stringify(input) }),
    setPassword: async (userId: string, password: string) => {
      await this.request("/api/admin/set-password", { method: "POST", body: JSON.stringify({ user_id: userId, password }) });
    },
    setActive: async (userId: string, isActive: boolean) => {
      await this.request("/api/admin/set-active", { method: "POST", body: JSON.stringify({ user_id: userId, is_active: isActive }) });
    },
  };

  storage = {
    upload: async (bucket: Bucket, path: string, file: Blob) => {
      await this.request(`/api/files/${bucket}/${encodePath(path)}`, {
        method: "PUT",
        body: file,
        headers: { "content-type": file.type || "application/octet-stream" },
      });
      return path;
    },
    url: async (bucket: Bucket, path: string) => {
      if (/^(https?:|data:|blob:)/.test(path)) return path;
      return `/api/files/${bucket}/${encodePath(path)}`;
    },
    remove: async (bucket: Bucket, paths: string[]) => {
      if (!paths.length) return;
      await this.request(`/api/files/${bucket}`, { method: "POST", body: JSON.stringify({ action: "remove", paths }) });
    },
  };
}
