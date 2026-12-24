import type { InsertOf, RowOf, TableName, UUID } from "./types";

export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "ilike" | "in" | "is";

export interface Filter {
  col: string;
  op: FilterOp;
  value: unknown;
}

export interface ListOptions {
  filters?: Filter[];
  /** Case-insensitive "contains" across any of the given columns. */
  search?: { columns: string[]; term: string };
  order?: { col: string; asc?: boolean }[];
  /** Inclusive row range for pagination, e.g. [0, 24]. Omit to fetch everything. */
  range?: [number, number];
  /** Fetch only the first N rows. */
  limit?: number;
}

export interface ListResult<T> {
  rows: T[];
  count: number;
}

/** Limited, company-wide employee listing every signed-in user may read. */
export interface DirectoryEntry {
  id: UUID;
  employee_code: string;
  full_name: string;
  photo_url: string | null;
  department_id: UUID | null;
  designation_id: UUID | null;
  branch_id: UUID | null;
  reporting_manager_id: UUID | null;
  shift_id: UUID | null;
  status: string;
  user_id: UUID | null;
  gender: string | null;
  date_of_joining: string | null;
  birth_day: string | null; // MM-DD
  work_email: string | null;
}

export interface SessionInfo {
  userId: UUID;
  email: string;
}

export interface AuthApi {
  getSession(): Promise<SessionInfo | null>;
  signIn(email: string, password: string): Promise<SessionInfo>;
  signUp(email: string, password: string): Promise<SessionInfo>;
  signOut(): Promise<void>;
  changePassword(newPassword: string): Promise<void>;
  onChange(cb: (s: SessionInfo | null) => void): () => void;
}

export interface CreateUserInput {
  email: string;
  password: string;
  full_name: string;
  role_id: UUID;
  employee_id?: UUID | null;
}

/** Privileged user administration (Supabase: `admin-users` edge function). */
export interface AdminApi {
  createUser(input: CreateUserInput): Promise<{ user_id: UUID }>;
  setPassword(userId: UUID, password: string): Promise<void>;
  setActive(userId: UUID, isActive: boolean): Promise<void>;
}

export type Bucket = "avatars" | "documents";

export interface StorageApi {
  upload(bucket: Bucket, path: string, file: Blob): Promise<string>;
  /** Public URL (avatars) or short-lived signed URL (documents). */
  url(bucket: Bucket, path: string): Promise<string>;
  remove(bucket: Bucket, paths: string[]): Promise<void>;
}

export interface DataSource {
  readonly mode: "supabase" | "local" | "api";
  /** Local mode only: resolve once pending writes are durable. Supabase writes are durable when they return. */
  flush?(): Promise<void>;
  list<T extends TableName>(table: T, opts?: ListOptions): Promise<ListResult<RowOf<T>>>;
  get<T extends TableName>(table: T, id: UUID): Promise<RowOf<T> | null>;
  /** `returning: false` for write-only tables (e.g. salary rows written by users who cannot read them). */
  insert<T extends TableName>(table: T, rows: InsertOf<T>[], opts?: { returning?: boolean }): Promise<RowOf<T>[]>;
  update<T extends TableName>(table: T, id: UUID, patch: InsertOf<T>): Promise<RowOf<T>>;
  updateWhere<T extends TableName>(table: T, filters: Filter[], patch: InsertOf<T>): Promise<RowOf<T>[]>;
  upsert<T extends TableName>(table: T, rows: InsertOf<T>[], onConflict: string): Promise<RowOf<T>[]>;
  remove(table: TableName, id: UUID): Promise<void>;
  removeWhere(table: TableName, filters: Filter[]): Promise<void>;
  rpc<R>(fn: "employee_directory" | "update_my_profile" | "bootstrap_company", args?: Record<string, unknown>): Promise<R>;
  auth: AuthApi;
  admin: AdminApi;
  storage: StorageApi;
}

/** Filter helpers: f.eq("status", "active"). */
export const f = {
  eq: (col: string, value: unknown): Filter => ({ col, op: "eq", value }),
  neq: (col: string, value: unknown): Filter => ({ col, op: "neq", value }),
  gt: (col: string, value: unknown): Filter => ({ col, op: "gt", value }),
  gte: (col: string, value: unknown): Filter => ({ col, op: "gte", value }),
  lt: (col: string, value: unknown): Filter => ({ col, op: "lt", value }),
  lte: (col: string, value: unknown): Filter => ({ col, op: "lte", value }),
  ilike: (col: string, value: string): Filter => ({ col, op: "ilike", value }),
  in: (col: string, value: unknown[]): Filter => ({ col, op: "in", value }),
  isNull: (col: string): Filter => ({ col, op: "is", value: null }),
};

export class DataError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "DataError";
  }
}
