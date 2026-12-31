/**
 * WORKFLOW 4 – PAYROLL:
 * Attendance Lock → Fetch Employee Salary → Calculate Payable Days → Calculate Allowances
 * → Calculate Deductions → Payroll Approval → Generate Payslip.
 */
import { db, f, DataError } from "@/data";
import type { Employee, EmployeeFinancials, LeaveRegister, PayLine, Payroll, Payslip, PayslipCalc, SalaryStructure } from "@/data/types";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import { payrollMethod, sheetRules } from "@/lib/constants";
import { daysInMonth, fmtMonth, monthEnd, monthStart, todayISO, weekday } from "@/lib/format";
import { computePayslip } from "@/lib/payroll";
import { computeSheetPay, divisorFor, isExempt, roundNearest, roundUp } from "@/lib/salary-sheet";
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

/** An approved (or paid) payslip is published to the employee and never changes. */
const isFinal = (p: Pick<Payslip, "status">) => p.status === "approved" || p.status === "paid";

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
  /** Salary sheet method only. */
  register: Map<string, LeaveRegister>;
  financials: Map<string, EmployeeFinancials>;
  deptName: Map<string, string>;
  /** leave request id → leave type code (EL / CL / …). */
  leaveCode: Map<string, string>;
  /** Advance Pay to recover this month, by employee. */
  advances: Map<string, number>;
}

async function loadContext(actor: Actor, run: Payroll, onlyEmployeeId?: string): Promise<RunContext> {
  const wf = await workflowSettings("payroll");
  const start = run.month;
  const end = monthEnd(run.month);
  const empFilters = onlyEmployeeId ? [f.eq("id", onlyEmployeeId)] : [];
  const sheet = payrollMethod(actor.company.settings) === "sheet";
  const ym = start.slice(0, 7).split("-").map(Number);
  const [emps, structs, att, hol, leaves, types, shifts, comps, exps, reg, fins, depts, advs] = await Promise.all([
    db.list("employees", { filters: [...empFilters, f.lte("date_of_joining", end)] }),
    db.list("salary_structures", { filters: [f.eq("is_current", true), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }),
    db.list("attendance", { filters: [f.gte("date", start), f.lte("date", end), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }),
    db.list("holidays", { filters: [f.gte("date", start), f.lte("date", end)] }),
    db.list("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", start)] }),
    db.list("leave_types"),
    db.list("shifts"),
    db.list("salary_components", { filters: [f.eq("is_active", true)] }),
    wf.include_reimbursements !== false ? db.list("expenses", { filters: [f.eq("status", "approved"), f.isNull("payroll_id")] }) : Promise.resolve({ rows: [], count: 0 }),
    sheet ? db.list("leave_register", { filters: [f.eq("year", ym[0]), f.eq("month", ym[1]), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }) : Promise.resolve({ rows: [] as LeaveRegister[], count: 0 }),
    sheet ? db.list("employee_financials", { filters: onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [] }) : Promise.resolve({ rows: [] as EmployeeFinancials[], count: 0 }),
    db.list("departments"),
    db.list("salary_advances", { filters: [f.eq("deduct_month", start), ...(onlyEmployeeId ? [f.eq("employee_id", onlyEmployeeId)] : [])] }),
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
  const typeCode = new Map(types.rows.map((t) => [t.id, (t.code || "").toUpperCase()]));
  const reimbursements = new Map<string, { total: number; ids: string[] }>();
  for (const x of exps.rows) {
    const r = reimbursements.get(x.employee_id) ?? { total: 0, ids: [] };
    r.total += Number(x.amount);
    r.ids.push(x.id);
    reimbursements.set(x.employee_id, r);
  }
  const advances = new Map<string, number>();
  for (const a of advs.rows) advances.set(a.employee_id, (advances.get(a.employee_id) ?? 0) + (Number(a.amount) || 0));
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
    register: new Map(reg.rows.map((r) => [r.employee_id, r])),
    financials: new Map(fins.rows.map((x) => [x.employee_id, x])),
    deptName: new Map(depts.rows.map((d) => [d.id, d.name])),
    leaveCode: new Map(leaves.rows.map((l) => [l.id, typeCode.get(l.leave_type_id) ?? ""])),
    advances,
  };
}

/* ------------------------------------------------------------------ */
/* Salary sheet method (the company's monthly salary sheet)            */
/* ------------------------------------------------------------------ */

/** What HR can type on the salary sheet for one employee and month. */
export type SheetInputs = Pick<PayslipCalc, "working_days" | "el" | "cl" | "holidays" | "advance" | "arrear" | "earn_wages" | "days_source" | "epf_override" | "esi_override">;

/** Working days, EL and CL: the EL register month when there is one, else attendance and approved leave. */
function autoDays(actor: Actor, ctx: RunContext, e: Employee, offs: number[]): { working_days: number; el: number; cl: number; source: "el_register" | "attendance"; late_marks: number; late_cut: number } {
  const reg = ctx.register.get(e.id);
  // A month imported empty (the sheet's month not filled in yet) gives way to attendance when there is some.
  const emptyImport =
    reg?.source === "import" && !Number(reg.worked_days) && !Number(reg.used_el) && !Number(reg.used_cl) && !Number(reg.paid_days) && (ctx.attendance.get(e.id)?.length ?? 0) > 0;
  if (reg && !emptyImport) return { working_days: Number(reg.worked_days) || 0, el: Number(reg.used_el) || 0, cl: Number(reg.used_cl) || 0, source: "el_register", late_marks: 0, late_cut: 0 };
  const end = monthEnd(ctx.run.month);
  const summary = summarizeMonth({
    month: ctx.run.month,
    dateOfJoining: e.date_of_joining,
    dateOfExit: e.date_of_exit,
    records: (ctx.attendance.get(e.id) ?? []) as never,
    holidays: ctx.holidays,
    weeklyOffs: offs,
    paidLeave: ctx.paidLeave,
    asOf: todayISO() < end ? todayISO() : end,
    unmarkedAs: actor.company.settings.attendance.unmarked_as ?? "absent",
    lateMarksPerHalfDay: actor.company.settings.attendance.late_marks_per_half_day,
  });
  let el = 0;
  let cl = 0;
  for (const a of ctx.attendance.get(e.id) ?? []) {
    if (!a.leave_request_id || !(a.status === "on_leave" || a.status === "half_day")) continue;
    if (ctx.paidLeave.get(a.leave_request_id) === false) continue;
    const d = a.status === "half_day" ? 0.5 : 1;
    if (ctx.leaveCode.get(a.leave_request_id) === "EL") el += d;
    else cl += d; // CL and any other paid leave
  }
  // Late marks cut ½ day for every N (settings.attendance.late_marks_per_half_day).
  return { working_days: summary.present + summary.half_days * 0.5 - summary.late_cut, el, cl, source: "attendance", late_marks: summary.late_count, late_cut: summary.late_cut };
}

/** Paid holidays in the month that fall on a working day while the employee was employed. */
function holidayDays(ctx: RunContext, e: Employee, offs: number[]): number {
  let n = 0;
  for (const d of ctx.holidays) {
    if (d < e.date_of_joining || (e.date_of_exit && d > e.date_of_exit)) continue;
    if (offs.includes(weekday(d))) continue;
    n++;
  }
  return n;
}

function computeSheetSlip(actor: Actor, ctx: RunContext, e: Employee, prev: PayslipCalc | null | undefined, patch: Partial<SheetInputs> = {}): Partial<Payslip> | null {
  const st = ctx.structures.get(e.id);
  if (!st) return null;
  const rules = sheetRules(actor.company.settings);
  const offs = (e.shift_id && ctx.shiftOffs.get(e.shift_id)) || actor.company.settings.weekly_offs;
  const divisor = divisorFor(rules, ctx.run.month, offs);
  const auto = autoDays(actor, ctx, e, offs);
  const manual = (patch.days_source ?? prev?.days_source) === "manual";
  const pick = <K extends keyof SheetInputs>(k: K, fallback: SheetInputs[K]): SheetInputs[K] => (k in patch ? (patch[k] as SheetInputs[K]) : prev && k in prev ? (prev[k] as SheetInputs[K]) : fallback);
  const inputs: SheetInputs = {
    working_days: manual ? Number(pick("working_days", auto.working_days)) : auto.working_days,
    el: manual ? Number(pick("el", auto.el)) : auto.el,
    cl: manual ? Number(pick("cl", auto.cl)) : auto.cl,
    holidays: manual ? Number(pick("holidays", holidayDays(ctx, e, offs))) : holidayDays(ctx, e, offs),
    advance: Number(pick("advance", 0)) || 0,
    arrear: Number(pick("arrear", 0)) || 0,
    earn_wages: pick("earn_wages", null),
    days_source: manual ? "manual" : auto.source,
    epf_override: pick("epf_override", null),
    esi_override: pick("esi_override", null),
  };
  // Advance Pay recorded for this month comes on top of an advance typed or imported on the sheet.
  const advancePaid = ctx.advances.get(e.id) ?? 0;
  const advance = inputs.advance + advancePaid;
  const late = manual ? { late_marks: 0, late_cut: 0 } : { late_marks: auto.late_marks, late_cut: auto.late_cut };
  const fin = ctx.financials.get(e.id);
  const kind = e.salary_type === "piece_rate" ? "piece_rate" : "monthly";
  const department = e.department_id ? ctx.deptName.get(e.department_id) ?? null : null;
  const rate = Number(st.gross_monthly) || 0;
  const r = computeSheetPay(
    {
      kind,
      department,
      rate,
      basic_rate: Number(st.basic) || 0,
      hra_rate: Number(st.hra) || 0,
      earn_wages: inputs.earn_wages ?? 0,
      working_days: inputs.working_days,
      el: inputs.el,
      cl: inputs.cl,
      holidays: inputs.holidays,
      advance,
      arrear: inputs.arrear,
      uan: fin?.uan_number ?? null,
      esic: fin?.esic_number ?? null,
      divisor,
    },
    rules,
  );
  const epf = inputs.epf_override ?? r.epf;
  const esi = inputs.esi_override ?? r.esi;
  const gross = kind === "monthly" ? r.due : r.basic + r.other;
  const payable = r.error ? 0 : Math.max(gross + inputs.arrear - epf - esi - advance, 0);
  const employerPf = roundNearest((r.pf_salary * rules.employer_pf_rate) / 100);
  const esiApplies = !r.error && !isExempt(fin?.esic_number) && r.basic <= rules.esi_wage_limit && r.basic > 0;
  const employerEsi = esiApplies ? roundUp((r.basic * rules.employer_esi_rate) / 100) : 0;
  const reimb = ctx.reimbursements.get(e.id)?.total ?? 0;

  const earnings: PayLine[] = [];
  const deductions: PayLine[] = [];
  const add = (list: PayLine[], code: string, name: string, amount: number) => {
    if (amount) list.push({ code, name, amount });
  };
  add(earnings, "BASIC", "Basic + VDA", r.basic);
  add(earnings, "HRA", "HRA", r.hra);
  add(earnings, "OTHER", kind === "piece_rate" ? "Other allowance (production)" : "Other allowance", r.other);
  add(earnings, "ARREAR", "Arrear", inputs.arrear);
  add(earnings, "REIMB", "Expense reimbursement", reimb);
  add(deductions, "EPF", "EPF (employee)", epf);
  add(deductions, "ESI", "ESI (employee)", esi);
  add(deductions, "ADVANCE", "Advance", advance);

  const calc: PayslipCalc = {
    method: "sheet",
    kind,
    department,
    rate,
    basic_rate: Number(st.basic) || 0,
    hra_rate: Number(st.hra) || 0,
    ...inputs,
    advance_paid: advancePaid,
    ...late,
    uan: fin?.uan_number ?? null,
    esic: fin?.esic_number ?? null,
    divisor,
    paid_days: r.paid_days,
    rounding: r.rounding,
    error: r.error,
    basic: r.basic,
    hra: r.hra,
    other: r.other,
    due: r.due,
    pf_salary: r.pf_salary,
    epf,
    esi,
    payable,
  };
  return {
    employee_id: e.id,
    payroll_id: ctx.run.id,
    month: ctx.run.month,
    days_in_month: divisor,
    payable_days: r.paid_days,
    present_days: inputs.working_days,
    paid_leave_days: inputs.el + inputs.cl,
    lop_days: Math.max(0, divisor - r.paid_days),
    earnings,
    deductions,
    gross_earnings: gross + inputs.arrear + reimb,
    total_deductions: epf + esi + advance,
    net_pay: payable + reimb,
    employer_pf: employerPf,
    employer_esi: employerEsi,
    status: "processed",
    remarks: r.error,
    calc,
  };
}

function computeOne(actor: Actor, ctx: RunContext, e: Employee, extras: PayLine[], prevCalc?: PayslipCalc | null): Partial<Payslip> | null {
  if (payrollMethod(actor.company.settings) === "sheet") return computeSheetSlip(actor, ctx, e, prevCalc);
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
    lateMarksPerHalfDay: actor.company.settings.attendance.late_marks_per_half_day,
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
    extraDeductions: [
      ...extras.filter((l) => l.amount > 0 && l.code.startsWith(EXTRA_PREFIX + "D")),
      ...((ctx.advances.get(e.id) ?? 0) > 0 ? [{ code: "ADVANCE", name: "Advance", amount: ctx.advances.get(e.id)! }] : []),
    ],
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
  /** Employees processed on their own earlier: their payslips were left as they are. */
  kept: string[];
}

export async function processRun(actor: Actor, run: Payroll): Promise<ProcessResult> {
  const wf = await workflowSettings("payroll");
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be re-processed.");
  if (wf.require_attendance_lock !== false && !run.attendance_locked) throw new DataError("Lock attendance for the month before processing payroll.");

  const ctx = await loadContext(actor, run);
  const { rows: all } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  // Payslips processed on their own (single employee) are left exactly as they are.
  const alone = all.filter((p) => p.processed_alone || isFinal(p));
  const aloneIds = new Set(alone.map((p) => p.employee_id));
  const existing = all.filter((p) => !p.processed_alone && !isFinal(p));
  const extrasBy = new Map(existing.map((p) => [p.employee_id, [...p.earnings.filter(isExtra), ...p.deductions.filter(isExtra)]]));
  // Salary sheet inputs typed on this run (advance, arrear, production, manual days) survive re-processing.
  const calcBy = new Map(existing.map((p) => [p.employee_id, p.calc ?? null]));

  const skipped: ProcessResult["skipped"] = [];
  const slips: Partial<Payslip>[] = [];
  for (const e of ctx.employees) {
    if (aloneIds.has(e.id)) continue;
    const s = computeOne(actor, ctx, e, extrasBy.get(e.id) ?? [], calcBy.get(e.id));
    if (!s) skipped.push({ name: `${e.full_name} (${e.employee_code})`, reason: "No salary structure" });
    else slips.push({ ...s, processed_alone: false });
  }
  const oldIds = existing.map((p) => p.id);
  for (let i = 0; i < oldIds.length; i += 200) await db.removeWhere("payslips", [f.eq("payroll_id", run.id), f.in("id", oldIds.slice(i, i + 200))]);
  for (let i = 0; i < slips.length; i += 100) await db.insert("payslips", slips.slice(i, i + 100), { returning: false });
  const empBy = new Map(ctx.employees.map((e) => [e.id, e]));
  const kept = alone.map((p) => {
    const e = empBy.get(p.employee_id);
    return e ? `${e.full_name} (${e.employee_code})` : "1 employee";
  });

  // Link reimbursed expenses to this run
  for (const [empId, r] of ctx.reimbursements) if (slips.some((s) => s.employee_id === empId)) for (const id of r.ids) await db.update("expenses", id, { payroll_id: run.id });

  await db.update("payroll", run.id, { status: "processed", processed_at: new Date().toISOString() });
  const updated = await refreshTotals(run);
  return { run: updated, processed: slips.length, skipped, kept };
}

export interface ProcessOneResult {
  run: Payroll;
  slip: Payslip;
  employee: Employee;
}

/**
 * Process the payroll of one employee in a month's run, without locking the whole month:
 * their payslip is calculated (or recalculated) from current attendance and salary and the
 * other payslips are left as they are. The run keeps its status, so approving the month still
 * needs the full Lock → Process. The paid days reach that month of the bonus sheet.
 * With `alone` (HR ran payroll for this one employee) the payslip is marked so that processing
 * all employees later leaves it as it is; without it the mark stays as it was.
 */
export async function processEmployee(actor: Actor, run: Payroll, employeeId: string, opts: { alone?: boolean } = {}): Promise<ProcessOneResult> {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be re-processed.");
  const ctx = await loadContext(actor, run, employeeId);
  const e = ctx.employees[0];
  if (!e) {
    const emp = await db.get("employees", employeeId);
    if (!emp) throw new DataError("Employee not found.");
    throw new DataError(`${emp.full_name} (${emp.employee_code}) was not employed in ${fmtMonth(run.month, true)} or is inactive.`);
  }
  const { rows: existing } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id), f.eq("employee_id", e.id)] });
  const prev = existing[0] ?? null;
  if (prev && isFinal(prev)) throw new DataError(`${e.full_name} (${e.employee_code})'s payslip for ${fmtMonth(run.month, true)} is already approved and can't be recalculated.`);
  const extras = prev ? [...prev.earnings.filter(isExtra), ...prev.deductions.filter(isExtra)] : [];
  const s = computeOne(actor, ctx, e, extras, prev?.calc ?? null);
  if (!s) throw new DataError(`${e.full_name} (${e.employee_code}) has no salary structure. Set one in Payroll → Salary structures first.`);
  const processed_alone = opts.alone ? true : !!prev?.processed_alone;
  const slip = prev ? await db.update("payslips", prev.id, { ...s, status: prev.status, processed_alone }) : (await db.insert("payslips", [{ ...s, processed_alone }]))[0];
  const r = ctx.reimbursements.get(e.id);
  if (r) for (const id of r.ids) await db.update("expenses", id, { payroll_id: run.id });
  const updated = await refreshTotals(run);
  return { run: updated, slip, employee: e };
}

/** Manual adjustments on one payslip (incentive, piece-rate production, advance recovery…). */
export async function adjustPayslip(actor: Actor, run: Payroll, slip: Payslip, earnings: PayLine[], deductions: PayLine[], remarks: string | null) {
  if (run.status === "approved" || run.status === "paid" || isFinal(slip)) throw new DataError("Approved payslips cannot be changed.");
  const emp = await db.get("employees", slip.employee_id);
  if (!emp) throw new DataError("Employee not found");
  const ctx = await loadContext(actor, run, emp.id);
  const extras: PayLine[] = [
    ...earnings.filter((l) => l.name && l.amount > 0).map((l, i) => ({ code: `${EXTRA_PREFIX}E${i + 1}`, name: l.name, amount: Number(l.amount) })),
    ...deductions.filter((l) => l.name && l.amount > 0).map((l, i) => ({ code: `${EXTRA_PREFIX}D${i + 1}`, name: l.name, amount: Number(l.amount) })),
  ];
  const s = computeOne(actor, ctx, emp, extras, slip.calc);
  if (!s) throw new DataError("Employee has no salary structure");
  await db.update("payslips", slip.id, { ...s, remarks, status: slip.status });
  return refreshTotals(run);
}

/** Save what HR typed on the salary sheet and recalculate those payslips. */
export async function saveSheetInputs(actor: Actor, run: Payroll, changes: { employee_id: string; patch: Partial<SheetInputs> }[]) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be changed.");
  if (!changes.length) return run;
  const ctx = await loadContext(actor, run);
  const { rows: slips } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const slipBy = new Map(slips.map((p) => [p.employee_id, p]));
  for (const c of changes) {
    const e = ctx.employees.find((x) => x.id === c.employee_id);
    const slip = slipBy.get(c.employee_id);
    if (!e || !slip || isFinal(slip)) continue;
    const next = computeSheetSlip(actor, ctx, e, slip.calc, c.patch);
    if (next) await db.update("payslips", slip.id, { ...next, status: slip.status });
  }
  return refreshTotals(run);
}

export async function approveRun(actor: Actor, run: Payroll) {
  if (run.status !== "processed") throw new DataError("Process the payroll before approving it.");
  const { rows: errs } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const bad = errs.filter((p) => p.calc?.error).length;
  if (bad) throw new DataError(`${bad} payslip(s) have errors on the salary sheet (paid days more than the month). Fix them before approving.`);
  const wf = await workflowSettings("payroll");
  // Payslips approved earlier on their own were announced then.
  const fresh = errs.filter((p) => !isFinal(p));
  // A payslip already paid (in an employee's F&F) stays paid.
  await db.updateWhere("payslips", [f.eq("payroll_id", run.id), f.in("status", ["draft", "processed"])], { status: "approved" });
  const updated = await db.update("payroll", run.id, { status: "approved", approved_by: actor.user.id, approved_at: new Date().toISOString() });
  if (wf.notify_employees !== false) await notifySlips(run, fresh.map((s) => s.employee_id));
  return updated;
}

async function notifySlips(run: Payroll, employeeIds: string[]) {
  if (!employeeIds.length) return;
  const dir = await db.rpc<{ id: string; user_id: string | null }[]>("employee_directory");
  const users = new Map(dir.map((d) => [d.id, d.user_id]));
  await notifyUsers(
    employeeIds.map((id) => users.get(id)),
    { title: `Payslip for ${fmtMonth(run.month, true)} is ready`, message: "Download it from My Payslips.", type: "success", link: "/me/payslips" },
  );
}

/**
 * Approve the payslips of employees run on their own (single employee), before the rest of
 * the month: they are published to those employees and can no longer change. The run stays
 * open for everyone else; approving the whole month later keeps them as they are.
 */
export async function approveSingles(run: Payroll): Promise<{ run: Payroll; approved: number }> {
  if (run.status === "approved" || run.status === "paid") throw new DataError("This payroll is already approved.");
  const { rows } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const todo = rows.filter((p) => p.processed_alone && !isFinal(p));
  if (!todo.length) throw new DataError("No single-employee payslip is waiting for approval.");
  if (todo.some((p) => p.calc?.error)) throw new DataError("The payslip has errors on the salary sheet (paid days more than the month). Fix them before approving.");
  for (const p of todo) await db.update("payslips", p.id, { status: "approved" });
  const wf = await workflowSettings("payroll");
  if (wf.notify_employees !== false) await notifySlips(run, todo.map((p) => p.employee_id));
  return { run: await refreshTotals(run), approved: todo.length };
}

export async function markPaid(run: Payroll) {
  if (run.status !== "approved") throw new DataError("Only approved payroll can be marked as paid.");
  await db.updateWhere("payslips", [f.eq("payroll_id", run.id)], { status: "paid" });
  await db.updateWhere("expenses", [f.eq("payroll_id", run.id), f.eq("status", "approved")], { status: "reimbursed", reimbursed_at: new Date().toISOString() });
  return db.update("payroll", run.id, { status: "paid", paid_at: new Date().toISOString() });
}

export async function deleteRun(run: Payroll) {
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be deleted.");
  const { rows: final } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id), f.in("status", ["approved", "paid"])] });
  if (final.length) throw new DataError(`${final.length} payslip(s) of this run are already approved and published, so the run can't be deleted.`);
  if (run.attendance_locked) await unlockAttendance(run);
  await db.updateWhere("expenses", [f.eq("payroll_id", run.id)], { payroll_id: null });
  await db.remove("payroll", run.id);
}
