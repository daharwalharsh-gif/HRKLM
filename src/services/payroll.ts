/**
 * WORKFLOW 4 – PAYROLL:
 * Attendance Lock → Fetch Employee Salary → Calculate Payable Days → Calculate Allowances
 * → Calculate Deductions → Payroll Approval → Generate Payslip.
 */
import { db, f, DataError } from "@/data";
import type { Employee, PayLine, Payroll, Payslip, SalaryStructure } from "@/data/types";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import { daysInMonth, fmtMonth, monthEnd, monthStart, todayISO } from "@/lib/format";
import { computePayslip } from "@/lib/payroll";
import { type Actor, notifyUsers, workflowSettings } from "./common";

export async function createRun(month: string): Promise<Payroll> {
  const m = monthStart(month);
  const { rows } = await db.list("payroll", { filters: [f.eq("month", m)] });
  if (rows.length) throw new DataError(`A payroll run for ${fmtMonth(m, true)} already exists.`);
  const [run] = await db.insert("payroll", [
    { month: m, status: "draft", attendance_locked: false, employee_count: 0, total_gross: 0, total_deductions: 0, total_net: 0, total_employer_cost: 0 },
  ]);
  return run;
}

export async function lockAttendance(run: Payroll) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Run is already approved.");
  const end = monthEnd(run.month);
  await db.updateWhere("attendance", [f.gte("date", run.month), f.lte("date", end), f.eq("is_locked", false)], { is_locked: true });
  return db.update("payroll", run.id, { attendance_locked: true, locked_at: new Date().toISOString() });
}

export async function unlockAttendance(run: Payroll) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be unlocked.");
  const updated = await db.update("payroll", run.id, { attendance_locked: false, locked_at: null });
  await db.updateWhere("attendance", [f.gte("date", run.month), f.lte("date", monthEnd(run.month)), f.eq("is_locked", true)], { is_locked: false });
  return updated;
}

const EXTRA_PREFIX = "X_";
const isExtra = (l: PayLine) => l.code.startsWith(EXTRA_PREFIX);

interface RunContext {
  run: Payroll;
  employees: Employee[];
  structures: Map<string, SalaryStructure>;
  attendance: Map<string, { date: string; status: Payslip["status"] | string; leave_request_id: string | null; late_minutes: number | null; work_minutes: number | null; overtime_minutes: number | null }[]>;
  holidays: Set<string>;
  paidLeave: Map<string, boolean>;
  shiftOffs: Map<string, number[]>;
  components: Awaited<ReturnType<typeof db.list<"salary_components">>>["rows"];
  reimbursements: Map<string, { total: number; ids: string[] }>;
}

async function loadContext(actor: Actor, run: Payroll, onlyEmployeeId?: string): Promise<RunContext> {
  const wf = await workflowSettings("payroll");
  const start = run.month;
  const end = monthEnd(run.month);
  const empFilters = onlyEmployeeId ? [f.eq("id", onlyEmployeeId)] : [];
  const [emps, structs, att, hol, leaves, types, shifts, comps, exps] = await Promise.all([
    db.list("employees", { filters: [...empFilters, f.lte("date_of_joining", end)] }),
    db.list("salary_structures", { filters: [f.eq("is_current", true), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }),
    db.list("attendance", { filters: [f.gte("date", start), f.lte("date", end), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }),
    db.list("holidays", { filters: [f.gte("date", start), f.lte("date", end)] }),
    db.list("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", start)] }),
    db.list("leave_types"),
    db.list("shifts"),
    db.list("salary_components", { filters: [f.eq("is_active", true)] }),
    wf.include_reimbursements !== false ? db.list("expenses", { filters: [f.eq("status", "approved"), f.isNull("payroll_id")] }) : Promise.resolve({ rows: [], count: 0 }),
  ]);
  const employees = emps.rows.filter((e) => !(e.date_of_exit && e.date_of_exit < start) && !["inactive"].includes(e.status));
  const structures = new Map(structs.rows.map((s) => [s.employee_id, s]));
  const attendance = new Map<string, RunContext["attendance"] extends Map<string, infer V> ? V : never>();
  for (const a of att.rows) {
    const list = attendance.get(a.employee_id) ?? [];
    list.push(a);
    attendance.set(a.employee_id, list);
  }
  const paidType = new Map(types.rows.map((t) => [t.id, t.is_paid]));
  const reimbursements = new Map<string, { total: number; ids: string[] }>();
  for (const x of exps.rows) {
    const r = reimbursements.get(x.employee_id) ?? { total: 0, ids: [] };
    r.total += Number(x.amount);
    r.ids.push(x.id);
    reimbursements.set(x.employee_id, r);
  }
  return {
    run,
    employees,
    structures,
    attendance,
    holidays: new Set(hol.rows.map((h) => h.date)),
    paidLeave: new Map(leaves.rows.map((l) => [l.id, paidType.get(l.leave_type_id) ?? true])),
    shiftOffs: new Map(shifts.rows.map((s) => [s.id, weeklyOffsFor(s, actor.company.settings)])),
    components: comps.rows,
    reimbursements,
  };
}

function computeOne(actor: Actor, ctx: RunContext, e: Employee, extras: PayLine[]): Partial<Payslip> | null {
  const st = ctx.structures.get(e.id);
  if (!st) return null;
  const end = monthEnd(ctx.run.month);
  const asOf = todayISO() < end ? todayISO() : end;
  const summary = summarizeMonth({
    month: ctx.run.month,
    dateOfJoining: e.date_of_joining,
    dateOfExit: e.date_of_exit,
    records: (ctx.attendance.get(e.id) ?? []) as never,
    holidays: ctx.holidays,
    weeklyOffs: (e.shift_id && ctx.shiftOffs.get(e.shift_id)) || actor.company.settings.weekly_offs,
    paidLeave: ctx.paidLeave,
    asOf,
    unmarkedAs: actor.company.settings.attendance.unmarked_as ?? "absent",
  });
  // Days in the future (run processed mid-month) are treated as payable.
  const payable = summary.payable_days + summary.upcoming;
  const reimb = ctx.reimbursements.get(e.id)?.total ?? 0;
  const calc = computePayslip({
    structure: st,
    summary: { payable_days: payable, days_in_month: summary.days_in_month },
    settings: actor.company.settings.payroll,
    components: ctx.components,
    reimbursements: reimb,
    extraEarnings: extras.filter((l) => l.amount > 0 && l.code.startsWith(EXTRA_PREFIX + "E")),
    extraDeductions: extras.filter((l) => l.amount > 0 && l.code.startsWith(EXTRA_PREFIX + "D")),
  });
  return {
    employee_id: e.id,
    payroll_id: ctx.run.id,
    month: ctx.run.month,
    days_in_month: daysInMonth(ctx.run.month),
    payable_days: payable,
    present_days: summary.present + summary.half_days * 0.5,
    paid_leave_days: summary.paid_leave,
    lop_days: summary.lop_days,
    earnings: calc.earnings,
    deductions: calc.deductions,
    gross_earnings: calc.gross_earnings,
    total_deductions: calc.total_deductions,
    net_pay: calc.net_pay,
    employer_pf: calc.employer_pf,
    employer_esi: calc.employer_esi,
    status: "processed",
    remarks: null,
  };
}

async function refreshTotals(run: Payroll) {
  const { rows } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const sum = (k: "gross_earnings" | "total_deductions" | "net_pay" | "employer_pf" | "employer_esi") => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
  return db.update("payroll", run.id, {
    employee_count: rows.length,
    total_gross: sum("gross_earnings"),
    total_deductions: sum("total_deductions"),
    total_net: sum("net_pay"),
    total_employer_cost: sum("gross_earnings") + sum("employer_pf") + sum("employer_esi"),
  });
}

export interface ProcessResult {
  run: Payroll;
  processed: number;
  skipped: { name: string; reason: string }[];
}

export async function processRun(actor: Actor, run: Payroll): Promise<ProcessResult> {
  const wf = await workflowSettings("payroll");
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be re-processed.");
  if (wf.require_attendance_lock !== false && !run.attendance_locked) throw new DataError("Lock attendance for the month before processing payroll.");

  const ctx = await loadContext(actor, run);
  const { rows: existing } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const extrasBy = new Map(existing.map((p) => [p.employee_id, [...p.earnings.filter(isExtra), ...p.deductions.filter(isExtra)]]));

  const skipped: ProcessResult["skipped"] = [];
  const slips: Partial<Payslip>[] = [];
  for (const e of ctx.employees) {
    const s = computeOne(actor, ctx, e, extrasBy.get(e.id) ?? []);
    if (!s) skipped.push({ name: `${e.full_name} (${e.employee_code})`, reason: "No salary structure" });
    else slips.push(s);
  }
  if (existing.length) await db.removeWhere("payslips", [f.eq("payroll_id", run.id)]);
  for (let i = 0; i < slips.length; i += 100) await db.insert("payslips", slips.slice(i, i + 100), { returning: false });

  // Link reimbursed expenses to this run
  for (const [empId, r] of ctx.reimbursements) if (slips.some((s) => s.employee_id === empId)) for (const id of r.ids) await db.update("expenses", id, { payroll_id: run.id });

  await db.update("payroll", run.id, { status: "processed", processed_at: new Date().toISOString() });
  const updated = await refreshTotals(run);
  return { run: updated, processed: slips.length, skipped };
}

/** Manual adjustments on one payslip (incentive, piece-rate production, advance recovery…). */
export async function adjustPayslip(actor: Actor, run: Payroll, slip: Payslip, earnings: PayLine[], deductions: PayLine[], remarks: string | null) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payslips cannot be changed.");
  const emp = await db.get("employees", slip.employee_id);
  if (!emp) throw new DataError("Employee not found");
  const ctx = await loadContext(actor, run, emp.id);
  const extras: PayLine[] = [
    ...earnings.filter((l) => l.name && l.amount > 0).map((l, i) => ({ code: `${EXTRA_PREFIX}E${i + 1}`, name: l.name, amount: Number(l.amount) })),
    ...deductions.filter((l) => l.name && l.amount > 0).map((l, i) => ({ code: `${EXTRA_PREFIX}D${i + 1}`, name: l.name, amount: Number(l.amount) })),
  ];
  const s = computeOne(actor, ctx, emp, extras);
  if (!s) throw new DataError("Employee has no salary structure");
  await db.update("payslips", slip.id, { ...s, remarks, status: slip.status });
  return refreshTotals(run);
}

export async function approveRun(actor: Actor, run: Payroll) {
  if (run.status !== "processed") throw new DataError("Process the payroll before approving it.");
  const wf = await workflowSettings("payroll");
  await db.updateWhere("payslips", [f.eq("payroll_id", run.id)], { status: "approved" });
  const updated = await db.update("payroll", run.id, { status: "approved", approved_by: actor.user.id, approved_at: new Date().toISOString() });
  if (wf.notify_employees !== false) {
    const [{ rows: slips }, dir] = await Promise.all([db.list("payslips", { filters: [f.eq("payroll_id", run.id)] }), db.rpc<{ id: string; user_id: string | null }[]>("employee_directory")]);
    const users = new Map(dir.map((d) => [d.id, d.user_id]));
    await notifyUsers(
      slips.map((s) => users.get(s.employee_id)),
      { title: `Payslip for ${fmtMonth(run.month, true)} is ready`, message: "Download it from My Payslips.", type: "success", link: "/me/payslips" },
    );
  }
  return updated;
}

export async function markPaid(run: Payroll) {
  if (run.status !== "approved") throw new DataError("Only approved payroll can be marked as paid.");
  await db.updateWhere("payslips", [f.eq("payroll_id", run.id)], { status: "paid" });
  await db.updateWhere("expenses", [f.eq("payroll_id", run.id), f.eq("status", "approved")], { status: "reimbursed", reimbursed_at: new Date().toISOString() });
  return db.update("payroll", run.id, { status: "paid", paid_at: new Date().toISOString() });
}

export async function deleteRun(run: Payroll) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be deleted.");
  if (run.attendance_locked) await unlockAttendance(run);
  await db.updateWhere("expenses", [f.eq("payroll_id", run.id)], { payroll_id: null });
  await db.remove("payroll", run.id);
}
