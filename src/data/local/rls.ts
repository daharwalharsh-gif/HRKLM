/**
 * Local-mode emulation of the PostgreSQL row-level security policies in
 * supabase/migrations/*_rls.sql. Keep the two in sync.
 */
import type { AppUser, Employee, ModuleKey, Permission, PermissionAction, Role, TableName } from "../types";

export interface RlsContext {
  user: AppUser;
  role: Role;
  perms: Map<string, Permission>;
  employee: Employee | null;
  employees: Map<string, Employee>;
}

type Rule = { module: ModuleKey; selfInsert: boolean; selfUpdate: boolean; selfDelete: boolean; managerVisible: boolean };

const R = (module: ModuleKey, selfInsert: boolean, selfUpdate: boolean, selfDelete: boolean, managerVisible: boolean): Rule => ({
  module,
  selfInsert,
  selfUpdate,
  selfDelete,
  managerVisible,
});

/** Employee-linked tables: (module, self insert, self update, self delete, manager visible). */
export const EMPLOYEE_TABLE_RULES: Partial<Record<TableName, Rule>> = {
  attendance: R("attendance", true, true, false, true),
  leave_requests: R("leave", true, true, false, true),
  leave_balances: R("leave", false, false, false, true),
  leave_register: R("leave", false, false, false, true),
  bonus_register: R("payroll", false, false, false, false),
  salary_advances: R("payroll", false, false, false, false),
  extra_work_payments: R("payroll", false, false, false, false),
  tasks: R("tasks", false, true, false, true),
  performance: R("performance", false, true, false, true),
  expenses: R("expenses", true, true, true, true),
  exit_requests: R("exit", true, true, false, true),
  documents: R("documents", true, false, true, false),
  helpdesk_tickets: R("helpdesk", true, true, false, false),
  employee_financials: R("payroll", false, false, false, false),
  salary_structures: R("payroll", false, false, false, false),
  payslips: R("payroll", false, false, false, false),
};

const ORG_TABLE_MODULE: Partial<Record<TableName, ModuleKey>> = {
  branches: "settings",
  departments: "settings",
  designations: "settings",
  holidays: "settings",
  leave_types: "settings",
  salary_components: "settings",
  announcements: "settings",
  companies: "settings",
  shifts: "shifts",
  workflows: "workflows",
  roles: "users",
  permissions: "users",
  users: "users",
};

export function hasPerm(ctx: RlsContext, module: ModuleKey, action: PermissionAction): boolean {
  if (!ctx.user.is_active) return false;
  const p = ctx.perms.get(module);
  return !!p && !!p[`can_${action}` as const];
}

const selfId = (ctx: RlsContext) => ctx.employee?.id ?? "__none__";

export function isManagerOf(ctx: RlsContext, employeeId: string | null | undefined): boolean {
  if (!employeeId || !ctx.employee) return false;
  return ctx.employees.get(employeeId)?.reporting_manager_id === ctx.employee.id;
}

export function canAccessEmployee(ctx: RlsContext, employeeId: string | null | undefined): boolean {
  if (!employeeId) return false;
  const e = ctx.employees.get(employeeId);
  if (!e || e.company_id !== ctx.user.company_id) return false;
  if (e.id === selfId(ctx)) return true;
  if (e.reporting_manager_id && e.reporting_manager_id === ctx.employee?.id) return true;
  if (ctx.role.scope === "company") return true;
  if (ctx.role.scope === "department") return !!ctx.employee?.department_id && e.department_id === ctx.employee.department_id;
  return false;
}

type AnyRow = Record<string, unknown>;

export function canSelect(ctx: RlsContext, table: TableName, row: AnyRow): boolean {
  const cid = ctx.user.company_id;
  if (table === "companies") return row.id === cid;
  if (row.company_id !== cid) return false;

  if (table === "notifications") return row.user_id === ctx.user.id;
  if (table === "employees") {
    const id = row.id as string;
    return id === selfId(ctx) || (hasPerm(ctx, "employees", "view") && canAccessEmployee(ctx, id)) || isManagerOf(ctx, id);
  }
  if (table === "assets") return hasPerm(ctx, "assets", "view") || row.employee_id === selfId(ctx);
  if (table === "payroll") return hasPerm(ctx, "payroll", "view") || row.status === "approved" || row.status === "paid";
  if (table === "audit_logs") {
    const eid = row.employee_id as string | null;
    return (
      hasPerm(ctx, "audit", "view") ||
      (!!eid && canAccessEmployee(ctx, eid) && hasPerm(ctx, "employees", "view")) ||
      (!!eid && eid === selfId(ctx))
    );
  }
  const rule = EMPLOYEE_TABLE_RULES[table];
  if (rule) {
    const eid = row.employee_id as string;
    if (eid === selfId(ctx)) {
      if (table === "payslips") return row.status === "approved" || row.status === "paid";
      return true;
    }
    return (hasPerm(ctx, rule.module, "view") && canAccessEmployee(ctx, eid)) || (rule.managerVisible && isManagerOf(ctx, eid));
  }
  // Organisation masters, users, roles, permissions, workflows…: any company member may read.
  return true;
}

export function canWrite(ctx: RlsContext, table: TableName, op: "insert" | "update" | "delete", row: AnyRow): boolean {
  const cid = ctx.user.company_id;
  if (table === "companies") return row.id === cid && hasPerm(ctx, "settings", "edit");
  if (row.company_id !== cid) return false;
  const action: PermissionAction = op === "insert" ? "add" : op === "update" ? "edit" : "delete";
  const me = selfId(ctx);

  switch (table) {
    case "notifications":
      return op === "insert" ? true : row.user_id === ctx.user.id;
    case "audit_logs":
      return op === "insert" && row.user_id === ctx.user.id;
    case "employees": {
      const id = row.id as string;
      if (op === "insert") return hasPerm(ctx, "employees", "add");
      return hasPerm(ctx, "employees", action) && canAccessEmployee(ctx, id);
    }
    case "users":
      return hasPerm(ctx, "users", action) || (op === "update" && row.id === ctx.user.id);
    case "assets":
      return hasPerm(ctx, "assets", action);
    case "payroll":
      return hasPerm(ctx, "payroll", action);
  }

  const rule = EMPLOYEE_TABLE_RULES[table];
  if (rule) {
    const eid = row.employee_id as string;
    const access = canAccessEmployee(ctx, eid);
    // Special grants that let workflow steps write across modules.
    if (table === "attendance" && op !== "delete" && row.source === "leave" && hasPerm(ctx, "leave", "approve") && access) return true;
    if (table === "leave_balances" && op !== "delete" && hasPerm(ctx, "leave", "approve") && access) return true;
    if (table === "leave_balances" && op === "insert" && hasPerm(ctx, "employees", "add")) return true;
    const wide = ctx.role.scope === "company" || ctx.role.scope === "department";
    // EL encashment may be run by payroll.
    if (table === "leave_balances" && op === "update" && hasPerm(ctx, "payroll", "edit") && wide && access) return true;
    // The EL register is written only by leave editors with company / department reach (no manager / self writes).
    if (table === "leave_register") return hasPerm(ctx, "leave", "edit") && wide && access;
    if ((table === "employee_financials" || table === "salary_structures") && op === "insert" && hasPerm(ctx, "employees", "add")) return true;
    if ((table === "employee_financials" || table === "salary_structures") && op === "update" && hasPerm(ctx, "employees", "edit")) return true;

    if (op === "insert") return (hasPerm(ctx, rule.module, "add") && access) || (rule.selfInsert && eid === me);
    if (op === "update")
      return (
        ((hasPerm(ctx, rule.module, "edit") || hasPerm(ctx, rule.module, "approve")) && access) ||
        (rule.selfUpdate && eid === me) ||
        (rule.managerVisible && isManagerOf(ctx, eid))
      );
    return (hasPerm(ctx, rule.module, "delete") && access) || (rule.selfDelete && eid === me);
  }

  const mod = ORG_TABLE_MODULE[table];
  if (mod) return hasPerm(ctx, mod, action);
  return false;
}

/* ------------------------------------------------------------------ */
/* Self-service guards (mirror app.tg_self_service_guard in SQL)       */
/* ------------------------------------------------------------------ */

interface SelfGuard {
  module: ModuleKey;
  ops: ("insert" | "update" | "delete")[];
  /** Columns an employee may not change on their own record. */
  protected: string[];
  /** Statuses an employee may move their own record to. */
  updateStatuses: string[];
  /** Statuses allowed on insert ([] = any). */
  insertStatuses: string[];
  /** Statuses in which the employee may still edit, delete or change status ([] = any). */
  editStatuses: string[];
}

const SELF_GUARDS: Partial<Record<TableName, SelfGuard>> = {
  leave_requests: {
    module: "leave",
    ops: ["insert", "update"],
    protected: ["employee_id", "manager_id", "manager_action_at", "manager_remarks", "hr_action_by", "hr_action_at", "hr_remarks"],
    updateStatuses: ["cancelled"],
    insertStatuses: ["pending", "manager_approved"],
    editStatuses: ["pending", "manager_approved"],
  },
  expenses: {
    module: "expenses",
    ops: ["insert", "update", "delete"],
    protected: ["employee_id", "approver_id", "approved_at", "payroll_id", "reimbursed_at"],
    updateStatuses: [],
    insertStatuses: ["pending"],
    editStatuses: ["pending"],
  },
  exit_requests: {
    module: "exit",
    ops: ["insert", "update"],
    protected: ["employee_id", "exit_type", "manager_approved_by", "manager_approved_at", "hr_approved_by", "hr_approved_at", "last_working_day", "checklist", "settlement", "completed_at"],
    updateStatuses: ["withdrawn"],
    insertStatuses: ["submitted"],
    editStatuses: ["submitted"],
  },
  performance: {
    module: "performance",
    ops: ["update"],
    protected: ["employee_id", "reviewer_id", "cycle", "period_start", "period_end", "manager_rating", "final_rating", "completed_at"],
    updateStatuses: ["manager_review"],
    insertStatuses: [],
    editStatuses: ["self_review"],
  },
};

/** Throws a message when an employee tries to approve / alter their own request. Returns null when allowed. */
export function selfGuardViolation(ctx: RlsContext, table: TableName, op: "insert" | "update" | "delete", oldRow: AnyRow | null, newRow: AnyRow | null): string | null {
  const g = SELF_GUARDS[table];
  if (!g || !g.ops.includes(op)) return null;
  const row = (newRow ?? oldRow)!;
  if (row.employee_id !== selfId(ctx)) return null;
  if (ctx.role.scope === "company" && (hasPerm(ctx, g.module, "approve") || hasPerm(ctx, g.module, "edit"))) return null;
  const status = (r: AnyRow | null) => (r?.status as string | undefined) ?? "";
  if (op === "insert") {
    return g.insertStatuses.length && !g.insertStatuses.includes(status(newRow)) ? `You cannot create this record with status "${status(newRow)}".` : null;
  }
  if (op === "delete") {
    return g.editStatuses.length && !g.editStatuses.includes(status(oldRow)) ? `This record can no longer be deleted (status "${status(oldRow)}").` : null;
  }
  for (const k of g.protected) {
    if (JSON.stringify(oldRow?.[k] ?? null) !== JSON.stringify(newRow?.[k] ?? null)) return `You are not allowed to change "${k}" on your own record.`;
  }
  if (g.editStatuses.length && !g.editStatuses.includes(status(oldRow))) return `This record can no longer be changed (status "${status(oldRow)}").`;
  if (status(oldRow) !== status(newRow) && !g.updateStatuses.includes(status(newRow))) return `You cannot move your own record to status "${status(newRow)}".`;
  return null;
}
