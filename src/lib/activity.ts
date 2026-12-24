/** Turns raw audit_logs rows into human-readable activity (employee timeline, audit page). */
import type { AuditLog } from "@/data/types";
import { fmtDate, fmtMonth } from "./format";

export type ActivityKind = "employee" | "attendance" | "leave" | "payroll" | "document" | "performance" | "task" | "expense" | "asset" | "helpdesk" | "exit" | "security" | "settings";

export interface Activity {
  title: string;
  detail: string | null;
  kind: ActivityKind;
}

const ENTITY_LABEL: Record<string, string> = {
  employees: "Employee", employee_financials: "Bank & statutory details", salary_structures: "Salary structure", attendance: "Attendance",
  leave_requests: "Leave request", leave_balances: "Leave balance", payroll: "Payroll run", payslips: "Payslip", documents: "Document",
  performance: "Performance review", tasks: "Task", expenses: "Expense claim", assets: "Asset", helpdesk_tickets: "Helpdesk ticket",
  exit_requests: "Exit request", users: "User account", roles: "Role", permissions: "Permissions", companies: "Company settings",
  branches: "Branch", departments: "Department", designations: "Designation", shifts: "Shift", holidays: "Holiday", leave_types: "Leave type",
  salary_components: "Salary component", workflows: "Workflow", announcements: "Announcement", notifications: "Notification",
};

const KIND: Record<string, ActivityKind> = {
  employees: "employee", employee_financials: "employee", salary_structures: "payroll", attendance: "attendance", leave_requests: "leave",
  leave_balances: "leave", payroll: "payroll", payslips: "payroll", documents: "document", performance: "performance", tasks: "task",
  expenses: "expense", assets: "asset", helpdesk_tickets: "helpdesk", exit_requests: "exit", users: "security", roles: "security", permissions: "security",
};

export const entityLabel = (e: string) => ENTITY_LABEL[e] ?? e.replace(/_/g, " ");

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const human = (v: unknown) => s(v).replace(/_/g, " ");

/** Fields whose change we describe; everything else is "updated". */
export function describeAudit(l: AuditLog): Activity {
  const n = (l.new_data ?? {}) as Record<string, unknown>;
  const o = (l.old_data ?? {}) as Record<string, unknown>;
  const kind = KIND[l.entity] ?? "settings";
  const statusChanged = l.action === "update" && n.status !== undefined && o.status !== undefined && n.status !== o.status;

  if (l.action === "login") return { title: "Signed in", detail: l.summary, kind: "security" };
  if (l.action === "export") return { title: "Data exported", detail: l.summary, kind: "settings" };
  if (l.action === "import") return { title: "Data imported", detail: l.summary, kind: "employee" };
  if (l.summary && !["create", "update", "delete"].includes(l.action)) return { title: l.summary, detail: null, kind };

  switch (l.entity) {
    case "employees":
      if (l.action === "create") return { title: "Employee created", detail: [s(n.employee_code), s(n.full_name)].filter(Boolean).join(" · ") || null, kind };
      if (l.action === "delete") return { title: "Employee deleted", detail: s(o.full_name), kind };
      if (statusChanged) return { title: "Employee status changed", detail: `${human(o.status)} → ${human(n.status)}`, kind };
      if (n.user_id && !o.user_id) return { title: "Login account assigned", detail: null, kind: "security" };
      return { title: "Profile updated", detail: changedFields(o, n), kind };
    case "attendance":
      if (l.action === "create") return { title: "Attendance recorded", detail: `${fmtDate(s(n.date))} · ${human(n.status)}`, kind };
      if (n.check_out && !o.check_out) return { title: "Checked out", detail: fmtDate(s(n.date)), kind };
      if (n.is_locked && !o.is_locked) return { title: "Attendance locked for payroll", detail: fmtDate(s(n.date)), kind };
      return { title: "Attendance updated", detail: `${fmtDate(s(n.date))}${statusChanged ? ` · ${human(o.status)} → ${human(n.status)}` : ""}`, kind };
    case "leave_requests":
      if (l.action === "create") return { title: "Leave applied", detail: `${fmtDate(s(n.from_date))} – ${fmtDate(s(n.to_date))} (${s(n.days)} day/s)`, kind };
      if (statusChanged) {
        const map: Record<string, string> = { approved: "Leave approved", rejected: "Leave rejected", cancelled: "Leave cancelled", manager_approved: "Leave approved by manager" };
        return { title: map[s(n.status)] ?? "Leave updated", detail: s(n.hr_remarks || n.manager_remarks) || null, kind };
      }
      return { title: "Leave request updated", detail: null, kind };
    case "payslips":
      if (l.action === "create") return { title: "Salary processed", detail: n.month ? `${fmtMonth(s(n.month), true)} · Net ₹${Number(n.net_pay ?? 0).toLocaleString("en-IN")}` : null, kind };
      if (statusChanged) return { title: n.status === "paid" ? "Salary paid" : n.status === "approved" ? "Payslip published" : "Payslip updated", detail: n.month ? fmtMonth(s(n.month), true) : null, kind };
      return { title: "Payslip adjusted", detail: null, kind };
    case "salary_structures":
      return { title: l.action === "create" ? "Salary structure set" : "Salary structure updated", detail: n.effective_from ? `Effective ${fmtDate(s(n.effective_from))}` : null, kind };
    case "documents":
      if (l.action === "create") return { title: "Document uploaded", detail: s(n.title) || null, kind };
      if (l.action === "delete") return { title: "Document deleted", detail: s(o.title) || null, kind };
      if (n.verified && !o.verified) return { title: "Document verified", detail: s(n.title) || null, kind };
      return { title: "Document updated", detail: s(n.title) || null, kind };
    case "performance":
      if (statusChanged && n.status === "completed") return { title: "Performance review completed", detail: n.final_rating ? `Final rating ${s(n.final_rating)} / 5` : null, kind };
      if (l.action === "create") return { title: "Performance review started", detail: s(n.cycle) || null, kind };
      return { title: "Performance review updated", detail: statusChanged ? `${human(o.status)} → ${human(n.status)}` : null, kind };
    case "tasks":
      if (l.action === "create") return { title: "Task assigned", detail: s(n.title) || null, kind };
      if (statusChanged) return { title: n.status === "done" ? "Task completed" : "Task status changed", detail: `${s(n.title)}${statusChanged ? ` · ${human(n.status)}` : ""}`, kind };
      return { title: "Task updated", detail: s(n.title) || null, kind };
    case "expenses":
      if (l.action === "create") return { title: "Expense submitted", detail: `${s(n.title)} · ₹${Number(n.amount ?? 0).toLocaleString("en-IN")}`, kind };
      if (statusChanged) return { title: `Expense ${human(n.status)}`, detail: s(n.title) || null, kind };
      return { title: "Expense updated", detail: s(n.title) || null, kind };
    case "assets":
      if (n.employee_id && n.employee_id !== o.employee_id) return { title: "Asset assigned", detail: s(n.name) || null, kind };
      if (o.employee_id && !n.employee_id) return { title: "Asset returned", detail: s(n.name || o.name) || null, kind };
      return { title: l.action === "create" ? "Asset added" : "Asset updated", detail: s(n.name || o.name) || null, kind };
    case "helpdesk_tickets":
      if (l.action === "create") return { title: "HR ticket raised", detail: `${s(n.ticket_no)} · ${s(n.subject)}`, kind };
      if (statusChanged) return { title: `Ticket ${human(n.status)}`, detail: s(n.ticket_no) || null, kind };
      return { title: "Ticket updated", detail: s(n.ticket_no) || null, kind };
    case "exit_requests":
      if (l.action === "create") return { title: "Resignation submitted", detail: s(n.reason) || null, kind };
      if (statusChanged) return { title: n.status === "completed" ? "Exit completed – employee deactivated" : `Exit: ${human(n.status)}`, detail: null, kind };
      return { title: "Exit clearance updated", detail: null, kind };
    case "leave_balances":
      return { title: l.action === "create" ? "Leave balance allocated" : "Leave balance updated", detail: n.used !== undefined ? `Used ${s(n.used)} of ${s(n.allocated)}` : null, kind };
    case "employee_financials":
      return { title: "Bank & statutory details updated", detail: null, kind };
  }
  const verb = l.action === "create" ? "created" : l.action === "delete" ? "deleted" : "updated";
  const name = s(n.name || n.title || o.name || o.title || n.full_name || n.email);
  return { title: `${entityLabel(l.entity)} ${verb}`, detail: name || null, kind };
}

const IGNORE = new Set(["updated_at", "created_at", "id", "company_id"]);
function changedFields(o: Record<string, unknown>, n: Record<string, unknown>): string | null {
  const keys = Object.keys(n).filter((k) => !IGNORE.has(k) && JSON.stringify(o[k]) !== JSON.stringify(n[k]));
  if (!keys.length) return null;
  return keys.slice(0, 4).map((k) => k.replace(/_id$/, "").replace(/_/g, " ")).join(", ") + (keys.length > 4 ? ` +${keys.length - 4} more` : "");
}

export function diffKeys(o: Record<string, unknown> | null, n: Record<string, unknown> | null): string[] {
  const a = o ?? {};
  const b = n ?? {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !IGNORE.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}
