import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Bucket, DataSource, Filter, ListOptions, SessionInfo } from "./datasource";
import { DataError } from "./datasource";
import type { TableName } from "./types";

const PAGE = 1000; // PostgREST default max-rows

function mapError(e: { message: string; code?: string; details?: string | null; hint?: string | null } | null): never {
  const msg = e?.message ?? "Unknown database error";
  if (e?.code === "PGRST116") throw new DataError("Record not found or you don't have permission to change it.", e.code);
  if (e?.code === "42501" || /row-level security/i.test(msg)) throw new DataError("You don't have permission to perform this action.", e?.code);
  if (e?.code === "23505") throw new DataError(`Duplicate value: ${e.details ?? msg}`, e.code);
  if (e?.code === "23503") throw new DataError("This record is linked to other records and cannot be changed.", e.code);
  throw new DataError(msg, e?.code);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = any;

function applyFilters(q: Q, filters: Filter[] = []): Q {
  for (const fl of filters) {
    switch (fl.op) {
      case "eq": q = q.eq(fl.col, fl.value); break;
      case "neq": q = q.neq(fl.col, fl.value); break;
      case "gt": q = q.gt(fl.col, fl.value); break;
      case "gte": q = q.gte(fl.col, fl.value); break;
      case "lt": q = q.lt(fl.col, fl.value); break;
      case "lte": q = q.lte(fl.col, fl.value); break;
      case "ilike": q = q.ilike(fl.col, `%${fl.value}%`); break;
      case "in": q = q.in(fl.col, fl.value as unknown[]); break;
      case "is": q = q.is(fl.col, fl.value); break;
    }
  }
  return q;
}

const sanitize = (term: string) => term.replace(/[,()*%\\]/g, " ").trim();

export function createSupabaseDataSource(url: string, anonKey: string): DataSource {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
  });

  function buildQuery(table: TableName, opts: ListOptions, withCount: boolean) {
    let q: Q = sb.from(table).select("*", withCount ? { count: "exact" } : undefined);
    q = applyFilters(q, opts.filters);
    if (opts.search?.term && sanitize(opts.search.term)) {
      const t = sanitize(opts.search.term);
      q = q.or(opts.search.columns.map((c) => `${c}.ilike.*${t}*`).join(","));
    }
    for (const o of opts.order ?? []) q = q.order(o.col, { ascending: o.asc ?? true });
    if (!opts.order?.length) q = q.order("created_at", { ascending: false });
    return q;
  }

  const ds: DataSource = {
    mode: "supabase",

    async list(table, opts = {}) {
      if (opts.range || opts.limit) {
        let q = buildQuery(table, opts, true);
        if (opts.range) q = q.range(opts.range[0], opts.range[1]);
        else if (opts.limit) q = q.limit(opts.limit);
        const { data, error, count } = await q;
        if (error) mapError(error);
        return { rows: data ?? [], count: count ?? data?.length ?? 0 };
      }
      // No range: page through everything (PostgREST caps each response).
      const rows: unknown[] = [];
      let from = 0;
      let total = 0;
      for (;;) {
        const { data, error, count } = await buildQuery(table, opts, from === 0).range(from, from + PAGE - 1);
        if (error) mapError(error);
        if (from === 0) total = count ?? 0;
        rows.push(...(data ?? []));
        if (!data || data.length < PAGE) break;
        from += PAGE;
      }
      return { rows: rows as never[], count: total || rows.length };
    },

    async get(table, id) {
      const { data, error } = await sb.from(table).select("*").eq("id", id).maybeSingle();
      if (error) mapError(error);
      return data;
    },

    async insert(table, rows, opts) {
      if (!rows.length) return [];
      if (opts?.returning === false) {
        const { error } = await sb.from(table).insert(rows as never[]);
        if (error) mapError(error);
        return [];
      }
      const { data, error } = await sb.from(table).insert(rows as never[]).select("*");
      if (error) mapError(error);
      return data ?? [];
    },

    async update(table, id, patch) {
      const { data, error } = await sb.from(table).update(patch as never).eq("id", id).select("*").single();
      if (error) mapError(error);
      return data;
    },

    async updateWhere(table, filters, patch) {
      const { data, error } = await applyFilters(sb.from(table).update(patch as never), filters).select("*");
      if (error) mapError(error);
      return data ?? [];
    },

    async upsert(table, rows, onConflict) {
      if (!rows.length) return [];
      const { data, error } = await sb.from(table).upsert(rows as never[], { onConflict }).select("*");
      if (error) mapError(error);
      return data ?? [];
    },

    async remove(table, id) {
      const { error } = await sb.from(table).delete().eq("id", id);
      if (error) mapError(error);
    },

    async removeWhere(table, filters) {
      if (!filters.length) throw new DataError("Refusing to delete without a filter");
      const { error } = await applyFilters(sb.from(table).delete(), filters);
      if (error) mapError(error);
    },

    async rpc(fn, args) {
      const { data, error } = await sb.rpc(fn, args ?? {});
      if (error) mapError(error);
      return data;
    },

    auth: {
      async getSession() {
        const { data } = await sb.auth.getSession();
        const u = data.session?.user;
        return u ? { userId: u.id, email: u.email ?? "" } : null;
      },
      async signIn(email, password) {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw new DataError(error.message);
        return { userId: data.user.id, email: data.user.email ?? email };
      },
      async signUp(email, password) {
        const { data, error } = await sb.auth.signUp({ email, password });
        if (error) throw new DataError(error.message);
        if (!data.session || !data.user)
          throw new DataError("Account created. Confirm your email (or disable email confirmation in Supabase Auth settings), then sign in to finish setup.");
        return { userId: data.user.id, email: data.user.email ?? email };
      },
      async signOut() {
        await sb.auth.signOut();
      },
      async changePassword(newPassword) {
        const { error } = await sb.auth.updateUser({ password: newPassword });
        if (error) throw new DataError(error.message);
      },
      onChange(cb) {
        const { data } = sb.auth.onAuthStateChange((_evt, session) => {
          const s: SessionInfo | null = session?.user ? { userId: session.user.id, email: session.user.email ?? "" } : null;
          cb(s);
        });
        return () => data.subscription.unsubscribe();
      },
    },

    admin: {
      async createUser(input) {
        const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "create", ...input } });
        if (error) throw new DataError(await fnError(error));
        if (data?.error) throw new DataError(data.error);
        return { user_id: data.user_id };
      },
      async setPassword(userId, password) {
        const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "set_password", user_id: userId, password } });
        if (error) throw new DataError(await fnError(error));
        if (data?.error) throw new DataError(data.error);
      },
      async setActive(userId, isActive) {
        const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "set_active", user_id: userId, is_active: isActive } });
        if (error) throw new DataError(await fnError(error));
        if (data?.error) throw new DataError(data.error);
      },
    },

    storage: {
      async upload(bucket: Bucket, path: string, file: Blob) {
        const { error } = await sb.storage.from(bucket).upload(path, file, { upsert: true, contentType: file.type || undefined });
        if (error) throw new DataError(error.message);
        return path;
      },
      async url(bucket: Bucket, path: string) {
        if (/^(https?:|data:|blob:)/.test(path)) return path;
        if (bucket === "avatars") return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
        const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 60 * 10);
        if (error) throw new DataError(error.message);
        return data.signedUrl;
      },
      async remove(bucket: Bucket, paths: string[]) {
        if (!paths.length) return;
        const { error } = await sb.storage.from(bucket).remove(paths);
        if (error) throw new DataError(error.message);
      },
    },
  };
  return ds;
}

async function fnError(error: { message: string; context?: unknown }): Promise<string> {
  try {
    const ctx = error.context as Response | undefined;
    if (ctx && typeof ctx.json === "function") {
      const body = await ctx.json();
      if (body?.error) return body.error;
    }
  } catch {
    /* ignore */
  }
  return error.message;
}
