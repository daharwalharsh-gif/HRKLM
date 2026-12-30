/**
 * The HRMS data engine: one in-memory database with the rules the PostgreSQL schema
 * enforces — defaults, unique constraints, employee-code / ticket / asset numbering,
 * the attendance lock guard, self-service guards, cascade deletes, audit logging and
 * row-level security (./rls.ts).
 *
 * It runs in two places:
 *  - the browser demo (LocalDataSource, persisted in IndexedDB), and
 *  - the Hostinger server (server/, persisted in MySQL), where every request names
 *    the signed-in user explicitly and `takeTouched()` tells the server which rows
 *    an operation changed so it can write exactly those.
 *
 * Every method is synchronous: an operation runs start to finish without yielding.
 */
import type { DirectoryEntry, Filter, ListOptions, SessionInfo } from "../datasource";
import { DataError } from "../datasource";
import type { AppUser, Company, Employee, Permission, Role, RowOf, TableName } from "../types";
import { canAccessEmployee, canSelect, canWrite, hasPerm, selfGuardViolation, type RlsContext } from "./rls";

export type AnyRow = Record<string, unknown> & { id: string };
export interface Credential {
  user_id: string;
  email: string;
  /** Plain text in the browser demo; a scrypt hash on the server. */
  password: string;
}
export type LocalDB = { [K in TableName]: RowOf<K>[] } & { __auth: Credential[]; __version: number };

export const LOCAL_DB_VERSION = 4;

/** Every table the database holds (an older backup may lack newer ones). */
export const LOCAL_TABLES: TableName[] = [
  "companies", "branches", "departments", "designations", "shifts", "roles", "permissions", "users", "employees", "employee_financials",
  "salary_structures", "attendance", "leave_types", "leave_balances", "leave_requests", "leave_register", "holidays", "salary_components", "payroll", "payslips",
  "documents", "performance", "tasks", "expenses", "assets", "helpdesk_tickets", "exit_requests", "workflows", "notifications", "audit_logs", "announcements", "bonus_register",
  "salary_advances", "extra_work_payments",
];

/** Pseudo-table name the engine uses when it changes a login credential. */
export const AUTH_TABLE = "__auth";

const TABLES_WITHOUT_AUDIT: TableName[] = ["notifications", "audit_logs"];
const SENSITIVE_KEYS = ["aadhaar_number", "pan_number", "bank_account_number", "uan_number", "esic_number", "pf_number"];

const UNIQUES: Partial<Record<TableName, string[][]>> = {
  employees: [["company_id", "employee_code"]],
  employee_financials: [["employee_id"]],
  attendance: [["employee_id", "date"]],
  leave_balances: [["employee_id", "leave_type_id", "year"]],
  leave_register: [["employee_id", "year", "month"]],
  bonus_register: [["employee_id", "fy_start"]],
  extra_work_payments: [["employee_id", "month"]],
  payroll: [["company_id", "month"]],
  payslips: [["payroll_id", "employee_id"]],
  permissions: [["role_id", "module"]],
  roles: [["company_id", "key"]],
  helpdesk_tickets: [["company_id", "ticket_no"]],
  assets: [["company_id", "asset_code"]],
  workflows: [["company_id", "key"]],
  users: [["email"]],
};

const PROFILE_WHITELIST = [
  "mobile", "personal_email", "current_address", "permanent_address", "emergency_contact_name", "emergency_contact_phone",
  "emergency_contact_relation", "blood_group", "marital_status", "photo_url", "skills", "qualifications",
];

const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const clone = <T>(v: T): T => structuredClone(v);

export function maskSensitive(data: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!data) return data;
  const out = { ...data };
  for (const k of SENSITIVE_KEYS) {
    const v = out[k];
    if (typeof v === "string" && v) out[k] = "XXXX" + v.slice(-4);
  }
  return out;
}

function cmp(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function matches(row: Record<string, unknown>, fl: Filter): boolean {
  const v = row[fl.col];
  switch (fl.op) {
    case "eq":
      return v === fl.value || (v != null && fl.value != null && String(v) === String(fl.value));
    case "neq":
      return v != null && String(v) !== String(fl.value);
    case "gt":
      return v != null && cmp(v, fl.value) > 0;
    case "gte":
      return v != null && cmp(v, fl.value) >= 0;
    case "lt":
      return v != null && cmp(v, fl.value) < 0;
    case "lte":
      return v != null && cmp(v, fl.value) <= 0;
    case "ilike":
      return String(v ?? "").toLowerCase().includes(String(fl.value).toLowerCase());
    case "in":
      return (Array.isArray(fl.value) ? fl.value : []).some((x) => String(x) === String(v));
    case "is":
      return fl.value === null ? v == null : v === fl.value;
    default:
      throw new DataError(`Unsupported filter "${String((fl as Filter).op)}"`);
  }
}

/** Sort + count + page, exactly as list() returns it. */
export function orderAndPage<T extends Record<string, unknown>>(rows: T[], opts: ListOptions): { rows: T[]; count: number } {
  let out = rows;
  if (opts.search?.term?.trim()) {
    const t = opts.search.term.trim().toLowerCase();
    out = out.filter((r) => opts.search!.columns.some((c) => String(r[c] ?? "").toLowerCase().includes(t)));
  }
  const order = opts.order?.length ? opts.order : [{ col: "created_at", asc: false }];
  out = [...out].sort((a, b) => {
    for (const o of order) {
      const av = a[o.col];
      const bv = b[o.col];
      if (av == null && bv == null) continue;
      if (av == null) return o.asc === false ? -1 : 1;
      if (bv == null) return o.asc === false ? 1 : -1;
      const c = cmp(av, bv);
      if (c !== 0) return o.asc === false ? -c : c;
    }
    return 0;
  });
  const count = out.length;
  if (opts.range) out = out.slice(opts.range[0], opts.range[1] + 1);
  else if (opts.limit) out = out.slice(0, opts.limit);
  return { rows: out, count };
}

export interface EngineOptions {
  /** Compare a stored credential with a typed password (default: plain text, browser demo). */
  verifyPassword?(stored: string, password: string): boolean;
  /** Turn a new password into what is stored (default: plain text, browser demo). */
  hashPassword?(password: string): string;
}

export interface CreateUserArgs {
  email: string;
  password: string;
  full_name: string;
  role_id: string;
  employee_id?: string | null;
}

export class Engine {
  /** table → ids of rows created, changed or deleted since the last takeTouched(). */
  private touched = new Map<string, Set<string>>();

  constructor(
    public db: LocalDB,
    private opts: EngineOptions = {},
  ) {}

  /* ---------------------------------------------------------------- */
  /* change tracking                                                   */
  /* ---------------------------------------------------------------- */

  private touch(table: string, id: string) {
    let s = this.touched.get(table);
    if (!s) this.touched.set(table, (s = new Set()));
    s.add(id);
  }

  /** The rows changed since the last call (and forget them). */
  takeTouched(): Map<string, Set<string>> {
    const t = this.touched;
    this.touched = new Map();
    return t;
  }

  /* ---------------------------------------------------------------- */
  /* context & helpers                                                 */
  /* ---------------------------------------------------------------- */

  table<T extends TableName>(t: T): AnyRow[] {
    const arr = this.db[t] as unknown as AnyRow[] | undefined;
    if (!arr) throw new DataError(`Unknown table ${t}`);
    return arr;
  }

  /** The signed-in user's active profile, or null when the session no longer stands. */
  activeUser(uid: string | null | undefined): AppUser | null {
    if (!uid) return null;
    const u = this.db.users.find((x) => x.id === uid) as AppUser | undefined;
    return u && u.is_active ? u : null;
  }

  ctx(uid: string | null | undefined): RlsContext {
    if (!uid) throw new DataError("Not signed in", "401");
    const user = this.db.users.find((u) => u.id === uid) as AppUser | undefined;
    if (!user) throw new DataError("User profile missing", "401");
    const role = this.db.roles.find((r) => r.id === user.role_id) as Role;
    const perms = new Map<string, Permission>();
    for (const p of this.db.permissions) if (p.role_id === user.role_id) perms.set(p.module, p);
    const employees = new Map<string, Employee>();
    for (const e of this.db.employees) if (e.company_id === user.company_id) employees.set(e.id, e);
    const employee = user.employee_id ? employees.get(user.employee_id) ?? null : null;
    return { user, role, perms, employee, employees };
  }

  private company(ctx: RlsContext): Company {
    return this.db.companies.find((c) => c.id === ctx.user.company_id)!;
  }

  private checkUnique(table: TableName, row: AnyRow) {
    for (const cols of UNIQUES[table] ?? []) {
      const clash = this.table(table).find(
        (r) => r.id !== row.id && cols.every((c) => r[c] != null && String(r[c]).toLowerCase() === String(row[c]).toLowerCase()),
      );
      if (clash) throw new DataError(`Duplicate value for ${cols.filter((c) => c !== "company_id").join(", ")}: ${cols.map((c) => row[c]).filter(Boolean).slice(-1)[0]}`, "23505");
    }
  }

  private audit(ctx: RlsContext | null, table: TableName, action: "create" | "update" | "delete", oldRow: AnyRow | null, newRow: AnyRow | null) {
    if (TABLES_WITHOUT_AUDIT.includes(table)) return;
    const row = (newRow ?? oldRow)!;
    const id = uuid();
    this.db.audit_logs.push({
      id,
      company_id: (table === "companies" ? row.id : row.company_id) as string,
      user_id: ctx?.user.id ?? null,
      actor_name: ctx?.user.full_name ?? "System",
      action,
      entity: table,
      entity_id: row.id,
      employee_id: (table === "employees" ? row.id : (row.employee_id as string | null)) ?? null,
      summary: null,
      old_data: maskSensitive(oldRow ? clone(oldRow) : null),
      new_data: maskSensitive(newRow ? clone(newRow) : null),
      created_at: now(),
    });
    this.touch("audit_logs", id);
  }

  /** BEFORE INSERT triggers. */
  private beforeInsert(ctx: RlsContext, table: TableName, row: AnyRow) {
    const company = this.company(ctx);
    if (table === "employees") {
      const code = (row.employee_code as string | undefined)?.trim();
      if (!code) {
        row.employee_code = company.employee_code_prefix + String(company.next_employee_number).padStart(company.employee_code_padding, "0");
        company.next_employee_number += 1;
      } else {
        row.employee_code = code;
        const n = Number(/(\d+)\s*$/.exec(code)?.[1]);
        if (Number.isFinite(n) && n >= company.next_employee_number) company.next_employee_number = n + 1;
      }
      this.touch("companies", company.id);
    }
    if (table === "helpdesk_tickets" && !row.ticket_no) {
      const max = this.db.helpdesk_tickets.filter((t) => t.company_id === company.id).reduce((m, t) => Math.max(m, Number(/(\d+)$/.exec(t.ticket_no)?.[1] ?? 0)), 0);
      row.ticket_no = "HD-" + String(max + 1).padStart(5, "0");
    }
    if (table === "assets" && !row.asset_code) {
      const max = this.db.assets.filter((t) => t.company_id === company.id).reduce((m, t) => Math.max(m, Number(/(\d+)$/.exec(t.asset_code)?.[1] ?? 0)), 0);
      row.asset_code = "AST-" + String(max + 1).padStart(4, "0");
    }
    // Column defaults (mirrors the SQL schema).
    if (table === "leave_balances") row.encashed ??= 0;
    if (table === "leave_register") {
      row.worked_days ??= 0;
      row.used_el ??= 0;
      row.used_cl ??= 0;
      row.paid_days ??= null;
      row.source ??= "manual";
      row.remarks ??= null;
      const m = Number(row.month);
      if (!Number.isInteger(m) || m < 1 || m > 12) throw new DataError("Month must be 1-12.", "23514");
      for (const k of ["worked_days", "used_el", "used_cl"]) if (Number(row[k]) < 0 || Number(row[k]) > 31) throw new DataError("Days must be between 0 and 31.", "23514");
    }
    if (table === "attendance") {
      const month = String(row.date).slice(0, 7) + "-01";
      const locked = this.db.payroll.some((p) => p.company_id === company.id && p.month === month && p.attendance_locked);
      if (locked) throw new DataError(`Attendance for ${month.slice(0, 7)} is locked for payroll.`);
    }
  }

  private guardAttendance(ctx: RlsContext, oldRow: AnyRow, newRow: AnyRow | null) {
    if (!oldRow.is_locked) return;
    const unlocking = newRow && newRow.is_locked === false;
    if (unlocking && hasPerm(ctx, "payroll", "edit")) return;
    throw new DataError("This attendance record is locked for payroll and cannot be changed.");
  }

  private selfGuard(ctx: RlsContext, table: TableName, op: "insert" | "update" | "delete", oldRow: AnyRow | null, newRow: AnyRow | null) {
    const msg = selfGuardViolation(ctx, table, op, oldRow, newRow);
    if (msg) throw new DataError(msg, "42501");
  }

  private doInsert(ctx: RlsContext, table: TableName, input: AnyRow): AnyRow {
    const ts = now();
    const row: AnyRow = { ...clone(input), id: (input.id as string) || uuid(), created_at: ts, updated_at: ts };
    if (table !== "companies" && !row.company_id) row.company_id = ctx.user.company_id;
    if (table === "employees" && row.created_by === undefined) row.created_by = ctx.user.id;
    if (table === "documents" && row.uploaded_by === undefined) row.uploaded_by = ctx.user.id;
    if (table === "announcements" && row.created_by === undefined) row.created_by = ctx.user.id;
    this.beforeInsert(ctx, table, row);
    if (!canWrite(ctx, table, "insert", row)) throw new DataError(`You don't have permission to add ${table.replace(/_/g, " ")}.`, "42501");
    this.selfGuard(ctx, table, "insert", null, row);
    this.checkUnique(table, row);
    this.table(table).push(row);
    this.touch(table, row.id);
    this.audit(ctx, table, "create", null, row);
    return row;
  }

  private doUpdate(ctx: RlsContext, table: TableName, existing: AnyRow, patch: AnyRow, throwOnDeny = true): AnyRow | null {
    const next: AnyRow = { ...existing, ...clone(patch), id: existing.id, company_id: existing.company_id };
    const allowed = canWrite(ctx, table, "update", existing) && canWrite(ctx, table, "update", next);
    if (!allowed) {
      if (throwOnDeny) throw new DataError(`You don't have permission to update this ${table.replace(/_/g, " ")} record.`, "42501");
      return null;
    }
    if (table === "attendance") this.guardAttendance(ctx, existing, next);
    this.selfGuard(ctx, table, "update", existing, next);
    const changed = Object.keys(patch).some((k) => JSON.stringify(existing[k]) !== JSON.stringify(next[k]));
    if (!changed) return existing;
    next.updated_at = now();
    this.checkUnique(table, next);
    const old = clone(existing);
    Object.assign(existing, next);
    this.touch(table, existing.id);
    this.audit(ctx, table, "update", old, existing);
    return existing;
  }

  private doDelete(ctx: RlsContext, table: TableName, existing: AnyRow) {
    if (!canWrite(ctx, table, "delete", existing)) throw new DataError(`You don't have permission to delete this ${table.replace(/_/g, " ")} record.`, "42501");
    if (table === "attendance") this.guardAttendance(ctx, existing, null);
    this.selfGuard(ctx, table, "delete", existing, null);
    const arr = this.table(table);
    arr.splice(arr.indexOf(existing), 1);
    this.touch(table, existing.id);
    this.audit(ctx, table, "delete", existing, null);
    if (table === "employees") {
      // ON DELETE CASCADE / SET NULL
      for (const t of LOCAL_TABLES) {
        if (t === "employees" || t === "audit_logs") continue;
        const rows = this.table(t);
        if (t === "assets" || t === "users" || t === "departments") {
          for (const r of rows) {
            if (r.employee_id === existing.id) {
              r.employee_id = null;
              this.touch(t, r.id);
            }
            if (r.head_employee_id === existing.id) {
              r.head_employee_id = null;
              this.touch(t, r.id);
            }
          }
          continue;
        }
        if (rows.length && "employee_id" in rows[0]) {
          for (let i = rows.length - 1; i >= 0; i--)
            if (rows[i].employee_id === existing.id) {
              this.touch(t, rows[i].id);
              rows.splice(i, 1);
            }
        }
      }
      for (const e of this.db.employees)
        if (e.reporting_manager_id === existing.id) {
          e.reporting_manager_id = null;
          this.touch("employees", e.id);
        }
    }
    if (table === "payroll") {
      const ps = this.db.payslips;
      for (let i = ps.length - 1; i >= 0; i--)
        if (ps[i].payroll_id === existing.id) {
          this.touch("payslips", ps[i].id);
          ps.splice(i, 1);
        }
    }
  }

  private select(ctx: RlsContext, table: TableName, filters: Filter[] = []): AnyRow[] {
    return this.table(table).filter((r) => canSelect(ctx, table, r) && filters.every((fl) => matches(r, fl)));
  }

  /* ---------------------------------------------------------------- */
  /* data operations                                                   */
  /* ---------------------------------------------------------------- */

  list(uid: string, table: TableName, opts: ListOptions = {}): { rows: AnyRow[]; count: number } {
    const ctx = this.ctx(uid);
    const { rows, count } = orderAndPage(this.select(ctx, table, opts.filters), opts);
    return { rows: clone(rows), count };
  }

  get(uid: string, table: TableName, id: string): AnyRow | null {
    const ctx = this.ctx(uid);
    const row = this.table(table).find((r) => r.id === id);
    return row && canSelect(ctx, table, row) ? clone(row) : null;
  }

  insert(uid: string, table: TableName, rows: AnyRow[], opts?: { returning?: boolean }): AnyRow[] {
    const ctx = this.ctx(uid);
    const snapshot = this.table(table).length;
    const companySnap = clone(this.company(ctx));
    const auditSnap = this.db.audit_logs.length;
    try {
      const out = rows.map((r) => this.doInsert(ctx, table, r));
      if (opts?.returning === false) return [];
      return clone(out);
    } catch (e) {
      // statement-level atomicity
      this.table(table).splice(snapshot);
      this.db.audit_logs.splice(auditSnap);
      Object.assign(this.company(ctx), companySnap);
      throw e;
    }
  }

  update(uid: string, table: TableName, id: string, patch: AnyRow): AnyRow {
    const ctx = this.ctx(uid);
    const existing = this.table(table).find((r) => r.id === id);
    if (!existing || !canSelect(ctx, table, existing)) throw new DataError("Record not found or you don't have permission to change it.", "PGRST116");
    return clone(this.doUpdate(ctx, table, existing, patch)!);
  }

  updateWhere(uid: string, table: TableName, filters: Filter[], patch: AnyRow): AnyRow[] {
    const ctx = this.ctx(uid);
    const out: AnyRow[] = [];
    for (const r of this.select(ctx, table, filters)) {
      const u = this.doUpdate(ctx, table, r, patch, false);
      if (u) out.push(u);
    }
    return clone(out);
  }

  upsert(uid: string, table: TableName, rows: AnyRow[], onConflict: string): AnyRow[] {
    const ctx = this.ctx(uid);
    const cols = onConflict.split(",").map((c) => c.trim());
    const out: AnyRow[] = [];
    for (const input of rows) {
      const probe: AnyRow = { company_id: ctx.user.company_id, ...input };
      const existing = this.table(table).find((r) => cols.every((c) => String(r[c]) === String(probe[c])));
      if (existing) {
        if (!canSelect(ctx, table, existing)) throw new DataError("You don't have permission to update this record.", "42501");
        out.push(this.doUpdate(ctx, table, existing, input)!);
      } else out.push(this.doInsert(ctx, table, input));
    }
    return clone(out);
  }

  remove(uid: string, table: TableName, id: string): void {
    const ctx = this.ctx(uid);
    const existing = this.table(table).find((r) => r.id === id);
    if (!existing || !canSelect(ctx, table, existing)) return;
    this.doDelete(ctx, table, existing);
  }

  removeWhere(uid: string, table: TableName, filters: Filter[]): void {
    if (!filters.length) throw new DataError("Refusing to delete without a filter");
    const ctx = this.ctx(uid);
    for (const r of this.select(ctx, table, filters)) this.doDelete(ctx, table, r);
  }

  rpc(uid: string, fn: string, args: Record<string, unknown> = {}): unknown {
    const ctx = this.ctx(uid);
    if (fn === "employee_directory") {
      const list: DirectoryEntry[] = this.db.employees
        .filter((e) => e.company_id === ctx.user.company_id)
        .map((e) => ({
          id: e.id,
          employee_code: e.employee_code,
          full_name: e.full_name,
          photo_url: e.photo_url,
          department_id: e.department_id,
          designation_id: e.designation_id,
          branch_id: e.branch_id,
          reporting_manager_id: e.reporting_manager_id,
          shift_id: e.shift_id,
          status: e.status,
          user_id: e.user_id,
          gender: e.gender,
          date_of_joining: e.date_of_joining,
          birth_day: e.date_of_birth ? e.date_of_birth.slice(5, 10) : null,
          work_email: e.work_email,
        }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name));
      return list;
    }
    if (fn === "update_my_profile") {
      const me = ctx.employee;
      if (!me) throw new DataError("Your login is not linked to an employee record.");
      const patch = (args.p_patch ?? {}) as Record<string, unknown>;
      const allowed: AnyRow = { id: me.id };
      for (const k of PROFILE_WHITELIST) if (k in patch) allowed[k] = patch[k];
      const row = this.db.employees.find((e) => e.id === me.id) as unknown as AnyRow;
      const old = clone(row);
      Object.assign(row, allowed, { updated_at: now() });
      this.touch("employees", row.id);
      this.audit(ctx, "employees", "update", old, row);
      return [clone(row)];
    }
    throw new DataError(`RPC ${fn} is not available.`);
  }

  /* ---------------------------------------------------------------- */
  /* auth & user administration                                        */
  /* ---------------------------------------------------------------- */

  private verify(stored: string, password: string) {
    return this.opts.verifyPassword ? this.opts.verifyPassword(stored, password) : stored === password;
  }

  private hash(password: string) {
    return this.opts.hashPassword ? this.opts.hashPassword(password) : password;
  }

  signIn(email: string, password: string): SessionInfo {
    const cred = this.db.__auth.find((c) => c.email.toLowerCase() === email.trim().toLowerCase());
    if (!cred || !this.verify(cred.password, password)) throw new DataError("Invalid email or password.");
    const user = this.db.users.find((u) => u.id === cred.user_id);
    if (!user) throw new DataError("No HRMS profile is linked to this login.");
    if (!user.is_active) throw new DataError("This account has been deactivated. Contact HR.");
    user.last_login_at = now();
    this.touch("users", user.id);
    return { userId: user.id, email: cred.email };
  }

  changePassword(uid: string, newPassword: string) {
    const cred = this.db.__auth.find((c) => c.user_id === uid);
    if (!cred) throw new DataError("Not signed in", "401");
    cred.password = this.hash(newPassword);
    this.touch(AUTH_TABLE, uid);
  }

  createUser(uid: string, input: CreateUserArgs): { user_id: string } {
    const ctx = this.ctx(uid);
    if (!hasPerm(ctx, "users", "add") && !hasPerm(ctx, "employees", "add")) throw new DataError("You don't have permission to create logins.", "42501");
    const email = input.email.trim().toLowerCase();
    if (!email) throw new DataError("Email is required to create a login.");
    if (this.db.__auth.some((c) => c.email.toLowerCase() === email)) throw new DataError(`A login already exists for ${email}.`);
    if (!this.db.roles.some((r) => r.id === input.role_id && r.company_id === ctx.user.company_id)) throw new DataError("Invalid role");
    const ts = now();
    const user: AppUser = {
      id: uuid(),
      company_id: ctx.user.company_id,
      email,
      full_name: input.full_name,
      role_id: input.role_id,
      employee_id: input.employee_id ?? null,
      avatar_url: null,
      is_active: true,
      last_login_at: null,
      created_at: ts,
      updated_at: ts,
    };
    this.db.users.push(user);
    this.touch("users", user.id);
    this.db.__auth.push({ user_id: user.id, email, password: this.hash(input.password) });
    this.touch(AUTH_TABLE, user.id);
    this.audit(ctx, "users", "create", null, user as unknown as AnyRow);
    if (input.employee_id) {
      const emp = this.db.employees.find((e) => e.id === input.employee_id && e.company_id === ctx.user.company_id);
      if (emp) {
        const old = clone(emp);
        emp.user_id = user.id;
        emp.login_enabled = true;
        this.touch("employees", emp.id);
        this.audit(ctx, "employees", "update", old as unknown as AnyRow, emp as unknown as AnyRow);
      }
    }
    return { user_id: user.id };
  }

  setPassword(uid: string, userId: string, password: string) {
    const ctx = this.ctx(uid);
    if (!hasPerm(ctx, "users", "edit")) throw new DataError("You don't have permission to reset passwords.", "42501");
    const target = this.db.users.find((u) => u.id === userId && u.company_id === ctx.user.company_id);
    const cred = target && this.db.__auth.find((c) => c.user_id === userId);
    if (!cred) throw new DataError("Login not found");
    cred.password = this.hash(password);
    this.touch(AUTH_TABLE, userId);
  }

  setActive(uid: string, userId: string, isActive: boolean) {
    const ctx = this.ctx(uid);
    if (!hasPerm(ctx, "users", "edit")) throw new DataError("You don't have permission to change logins.", "42501");
    const u = this.db.users.find((x) => x.id === userId && x.company_id === ctx.user.company_id);
    if (!u) throw new DataError("User not found");
    const old = clone(u);
    u.is_active = isActive;
    u.updated_at = now();
    this.touch("users", u.id);
    this.audit(ctx, "users", "update", old as unknown as AnyRow, u as unknown as AnyRow);
  }

  /* ---------------------------------------------------------------- */
  /* file storage rules (mirror app.document_object_allowed / avatar)  */
  /* ---------------------------------------------------------------- */

  storageAllowed(uid: string, bucket: "avatars" | "documents", path: string, action: "view" | "add" | "delete"): boolean {
    const ctx = this.ctx(uid);
    if (!ctx.user.is_active) return false;
    const parts = path.split("/");
    if (parts.some((p) => !p || p === "." || p === "..")) return false;
    if (parts[0] !== ctx.user.company_id) return false;
    const self = ctx.employee?.id;
    if (bucket === "avatars") {
      if (action === "view") return parts.length >= 2;
      if (parts.length < 2) return false;
      return hasPerm(ctx, "employees", "edit") || hasPerm(ctx, "employees", "add") || (parts.length >= 3 && !!self && parts[1] === self);
    }
    if (parts.length < 3) return false;
    if (self && parts[1] === self) return true;
    if (hasPerm(ctx, "documents", action)) return true;
    const kind = parts.length >= 4 ? parts[2] : null;
    if (action === "view" && (kind === "expenses" || kind === "leave") && hasPerm(ctx, kind, "view")) return canAccessEmployee(ctx, parts[1]);
    return false;
  }

  /** Which audit rows the user may read: all of the company, or those about these employees. */
  auditScope(uid: string): { companyId: string; all: boolean; employeeIds: string[] } {
    const ctx = this.ctx(uid);
    if (hasPerm(ctx, "audit", "view")) return { companyId: ctx.user.company_id, all: true, employeeIds: [] };
    const ids = new Set<string>();
    if (ctx.employee) ids.add(ctx.employee.id);
    if (hasPerm(ctx, "employees", "view")) for (const id of ctx.employees.keys()) if (canAccessEmployee(ctx, id)) ids.add(id);
    return { companyId: ctx.user.company_id, all: false, employeeIds: [...ids] };
  }
}
