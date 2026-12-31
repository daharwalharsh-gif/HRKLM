/**
 * WORKFLOW 5 – EXIT:
 * Resignation → Manager Approval → HR Approval → Notice Period → Handover → Asset Clearance
 * → Finance Clearance → Full & Final Settlement → Employee Deactivation.
 */
import { db, f, DataError } from "@/data";
import type { Company, Employee, ExitRequest, ExitSettlement, PayLine, Payslip, SalaryStructure } from "@/data/types";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import { computeBonus } from "@/lib/bonus";
import { EXIT_CHECKLIST, leavePolicy, payrollMethod, sheetRules } from "@/lib/constants";
import { addDays, daysInMonth, diffDays, fmtDate, fmtMonth, monthEnd, todayISO, weekday, yearsBetween } from "@/lib/format";
import { type BonusWorking, type FnfWorkings, type GratuityWorking, type LeaveWorking, type SalaryMonthWorking, gratuityAmount, gratuityYears, leaveAmounts, ratesOf, salaryFromDays } from "@/lib/fnf";
import { divisorFor } from "@/lib/salary-sheet";
import { fyLabel, fyOf, loadBonusEntry } from "./bonus";
import { loadRegister } from "./el";
import { type Actor, notifyEmployee, notifyPermission, workflowSettings } from "./common";

/** An exit in one of these steps is still under way (it can be cancelled). */
export const EXIT_OPEN: ExitRequest["status"][] = ["submitted", "manager_approved", "hr_approved", "notice_period", "clearance", "settlement"];

export interface ResignInput {
  employee: Employee;
  exit_type: ExitRequest["exit_type"];
  resignation_date: string;
  requested_last_day: string | null;
  reason: string | null;
}

export async function submitExit(actor: Actor, i: ResignInput) {
  const wf = await workflowSettings("exit");
  const { rows } = await db.list("exit_requests", { filters: [f.eq("employee_id", i.employee.id), f.in("status", EXIT_OPEN)] });
  if (rows.length) throw new DataError("An exit request is already in progress for this employee.");
  const notice = Number(wf.default_notice_days ?? 30);
  const [req] = await db.insert("exit_requests", [
    {
      employee_id: i.employee.id,
      exit_type: i.exit_type,
      resignation_date: i.resignation_date,
      reason: i.reason,
      notice_period_days: notice,
      requested_last_day: i.requested_last_day,
      last_working_day: null,
      status: "submitted",
      checklist: EXIT_CHECKLIST.map((c) => ({ ...c, done: false, by: null, at: null, note: null })),
      settlement: null,
    },
  ]);
  const msg = { title: `${i.exit_type === "resignation" ? "Resignation" : "Exit request"}: ${i.employee.full_name}`, message: i.reason ?? undefined, type: "warning" as const, link: "/exit" };
  if (wf.require_manager_approval !== false && i.employee.reporting_manager_id) await notifyEmployee(i.employee.reporting_manager_id, msg);
  await notifyPermission("exit", "edit", msg, actor.user.id);
  return req;
}

export async function managerApproveExit(actor: Actor, req: ExitRequest) {
  if (req.status !== "submitted") throw new DataError("Not awaiting manager approval.");
  const updated = await db.update("exit_requests", req.id, { status: "manager_approved", manager_approved_by: actor.employee?.id ?? null, manager_approved_at: new Date().toISOString() });
  await notifyPermission("exit", "edit", { title: "Exit approved by manager – HR action needed", type: "warning", link: "/exit" }, actor.user.id);
  return updated;
}

export async function hrApproveExit(actor: Actor, req: ExitRequest, lastWorkingDay: string) {
  if (!["submitted", "manager_approved"].includes(req.status)) throw new DataError("Not awaiting HR approval.");
  const updated = await db.update("exit_requests", req.id, {
    status: "notice_period",
    hr_approved_by: actor.user.id,
    hr_approved_at: new Date().toISOString(),
    last_working_day: lastWorkingDay,
    ...(req.status === "submitted" ? { manager_approved_at: new Date().toISOString() } : {}),
  });
  await db.update("employees", req.employee_id, { status: "on_notice" });
  await notifyEmployee(req.employee_id, { title: "Exit approved – notice period started", message: `Last working day: ${fmtDate(lastWorkingDay)}`, type: "info", link: "/me/exit" });
  return updated;
}

export async function rejectExit(actor: Actor, req: ExitRequest, remarks: string) {
  const updated = await db.update("exit_requests", req.id, { status: "rejected", remarks });
  const emp = await db.get("employees", req.employee_id);
  if (emp?.status === "on_notice") await db.update("employees", emp.id, { status: "active" });
  await notifyEmployee(req.employee_id, { title: "Exit request rejected", message: remarks, type: "error", link: "/me/exit" });
  void actor;
  return updated;
}

export async function withdrawExit(req: ExitRequest) {
  if (req.status !== "submitted") throw new DataError("Only a request that is still awaiting approval can be withdrawn.");
  return db.update("exit_requests", req.id, { status: "withdrawn" });
}

/**
 * HR stops an exit at any step before it is completed. The employee goes back to Active
 * and a new exit can be started for them. Checklist ticks and any saved settlement stay
 * on the cancelled request for reference.
 */
export async function cancelExit(actor: Actor, req: ExitRequest, reason: string) {
  const cur = await db.get("exit_requests", req.id);
  if (!cur || !EXIT_OPEN.includes(cur.status)) throw new DataError("Only an exit that is still under way can be cancelled.");
  const updated = await db.update("exit_requests", req.id, { status: "cancelled", remarks: reason });
  const emp = await db.get("employees", req.employee_id);
  if (emp?.status === "on_notice") await db.update("employees", emp.id, { status: "active" });
  await notifyEmployee(req.employee_id, { title: "Exit cancelled", message: reason, type: "info", link: "/me/exit" });
  void actor;
  return updated;
}

/**
 * Delete a finished exit request (completed, cancelled, rejected or withdrawn). Deleting a
 * completed exit undoes it so the exit can be done again: the employee is Active again (exit
 * date cleared, login back on when completing turned it off) and payslips paid in its F&F go
 * back to approved, so a new F&F includes them again.
 */
export async function deleteExit(actor: Actor, req: ExitRequest): Promise<{ undone: boolean }> {
  const cur = await db.get("exit_requests", req.id);
  if (!cur) throw new DataError("This exit request no longer exists.");
  if (EXIT_OPEN.includes(cur.status)) throw new DataError("An exit under way can't be deleted — cancel it first.");
  let undone = false;
  if (cur.status === "completed") {
    const wf = await workflowSettings("exit");
    const emp = await db.get("employees", cur.employee_id);
    if (emp) {
      const relogin = wf.auto_deactivate_login !== false && !!emp.user_id;
      await db.update("employees", emp.id, { status: "active", date_of_exit: null, exit_reason: null, ...(relogin ? { login_enabled: true } : {}) });
      if (relogin) await db.admin.setActive(emp.user_id!, true).catch(() => undefined);
    }
    for (const id of cur.settlement?.salary_payslips ?? []) {
      const p = await db.get("payslips", id);
      if (p?.paid_in_fnf) await db.update("payslips", id, { status: "approved", paid_in_fnf: false });
    }
    undone = true;
  }
  await db.remove("exit_requests", cur.id);
  void actor;
  return { undone };
}

/** Return every asset held by the employee to inventory. */
export async function returnAllAssets(employeeId: string) {
  const { rows } = await db.list("assets", { filters: [f.eq("employee_id", employeeId)] });
  for (const a of rows) await db.update("assets", a.id, { employee_id: null, status: "available", assigned_date: null, notes: `Returned on exit ${new Date().toISOString().slice(0, 10)}` });
  return rows.length;
}

export async function toggleChecklist(actor: Actor, req: ExitRequest, key: string, done: boolean, note?: string | null) {
  if (key === "assets" && done) {
    const { rows } = await db.list("assets", { filters: [f.eq("employee_id", req.employee_id)] });
    if (rows.length) throw new DataError(`${rows.length} asset(s) are still assigned. Mark them returned first.`);
  }
  if (key === "finance" && done) {
    const { rows } = await db.list("expenses", { filters: [f.eq("employee_id", req.employee_id), f.in("status", ["pending"])] });
    if (rows.length) throw new DataError(`${rows.length} expense claim(s) are still pending.`);
  }
  const checklist = req.checklist.map((c) =>
    c.key === key ? { ...c, done, by: done ? actor.user.full_name : null, at: done ? new Date().toISOString() : null, note: note ?? c.note } : c,
  );
  const allDone = checklist.every((c) => c.done);
  const status: ExitRequest["status"] = ["notice_period", "clearance", "settlement"].includes(req.status) ? (allDone ? "settlement" : "clearance") : req.status;
  return db.update("exit_requests", req.id, { checklist, status });
}

/**
 * Paid days of each month (YYYY-MM) from attendance up to the last working day (and today),
 * as on the salary sheet: worked days + paid leave + holidays on working days. Months with
 * no attendance at all are listed in noData.
 */
async function attendanceDays(company: Company, emp: Employee, yms: string[], lwd: string) {
  const days: Record<string, number> = {};
  const noData: string[] = [];
  const shift = emp.shift_id ? await db.get("shifts", emp.shift_id) : null;
  const offs = weeklyOffsFor(shift, company.settings);
  if (!yms.length) return { days, noData, offs };
  const from = `${yms[0]}-01`;
  const [att, hol, leaves, types] = await Promise.all([
    db.list("attendance", { filters: [f.eq("employee_id", emp.id), f.gte("date", from), f.lte("date", lwd)] }),
    db.list("holidays", { filters: [f.gte("date", from), f.lte("date", lwd)] }),
    db.list("leave_requests", { filters: [f.eq("employee_id", emp.id), f.eq("status", "approved"), f.lte("from_date", lwd), f.gte("to_date", from)] }),
    db.list("leave_types"),
  ]);
  const paidType = new Map(types.rows.map((t) => [t.id, t.is_paid]));
  const paidLeave = new Map(leaves.rows.map((l) => [l.id, paidType.get(l.leave_type_id) ?? true]));
  const holidays = new Set(hol.rows.map((h) => h.date));
  const today = todayISO();
  for (const ym of yms) {
    const records = att.rows.filter((a) => a.date.startsWith(ym));
    if (!records.length) {
      noData.push(ym);
      continue;
    }
    const end = monthEnd(`${ym}-01`);
    const s = summarizeMonth({
      month: `${ym}-01`,
      dateOfJoining: emp.date_of_joining,
      dateOfExit: lwd,
      records,
      holidays,
      weeklyOffs: offs,
      paidLeave,
      asOf: [lwd, end, today].sort()[0],
      unmarkedAs: company.settings.attendance.unmarked_as ?? "absent",
      lateMarksPerHalfDay: company.settings.attendance.late_marks_per_half_day,
    });
    const workdayHolidays = Object.entries(s.days).filter(([d, st]) => st === "holiday" && !offs.includes(weekday(d))).length;
    days[ym] = s.present + s.half_days * 0.5 - s.late_cut + s.paid_leave + workdayHolidays;
  }
  return { days, noData, offs };
}

const nextYm = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const rupees = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");

/**
 * Salary still due on exit, for each month after the last payslip paid through payroll (or
 * from the resignation month) up to the last working day. A month with a payslip not yet paid
 * (or paid in this F&F) adds that payslip's net pay as payroll worked it out, and the payslip is
 * paid through the F&F; a month without one is worked out like the F&F sheet from attendance:
 * ROUNDUP(rate ÷ working days × paid days) − P.F − E.S.I.
 */
async function exitPendingSalary(company: Company, emp: Employee, lwd: string, resignedOn: string, st: SalaryStructure | undefined) {
  const rates = ratesOf(st);
  const lastYm = lwd.slice(0, 7);
  const { rows: slips } = await db.list("payslips", { filters: [f.eq("employee_id", emp.id), f.lte("month", `${lastYm}-01`)], order: [{ col: "month", asc: false }] });
  const paidByPayroll = (p: Payslip) => p.status === "paid" && !p.paid_in_fnf;
  const paid = slips.find(paidByPayroll);
  const paidTo = paid ? paid.month.slice(0, 7) : null;
  const fromResign = resignedOn.slice(0, 7) < lastYm ? resignedOn.slice(0, 7) : lastYm;
  let start = paidTo ? nextYm(paidTo) : fromResign;
  if (start < emp.date_of_joining.slice(0, 7)) start = emp.date_of_joining.slice(0, 7);
  const paidNote = paidTo ? ` Salary to ${fmtMonth(`${paidTo}-01`, true)} is already paid.` : "";
  if (start > lastYm) return { amount: 0, note: `Pending salary: nothing.${paidNote}`, payslips: [] as string[], months: [] as SalaryMonthWorking[] };
  const yms: string[] = [];
  for (let m = start; m <= lastYm; m = nextYm(m)) yms.push(m);
  const slipBy = new Map(slips.filter((p) => !paidByPayroll(p) && p.month.slice(0, 7) >= start).map((p) => [p.month.slice(0, 7), p]));
  const { days, noData, offs } = await attendanceDays(company, emp, yms.filter((ym) => !slipBy.has(ym)), lwd);
  const sheet = payrollMethod(company.settings) === "sheet";
  const divisorOf = (ym: string) => (sheet ? divisorFor(sheetRules(company.settings), `${ym}-01`, offs) : daysInMonth(`${ym}-01`));
  const months: SalaryMonthWorking[] = [];
  const parts: string[] = [];
  const ids: string[] = [];
  for (const ym of yms) {
    const mon = fmtMonth(`${ym}-01`, true);
    const p = slipBy.get(ym);
    if (p) {
      const line = (codes: string[], list: PayLine[]) => list.filter((l) => codes.includes(l.code)).reduce((a, l) => a + (Number(l.amount) || 0), 0);
      const basic = line(["BASIC"], p.earnings ?? []);
      const hra = line(["HRA"], p.earnings ?? []);
      const pf = line(["EPF", "PF"], p.deductions ?? []);
      const esi = line(["ESI"], p.deductions ?? []);
      const grossEarned = Number(p.gross_earnings) || 0;
      months.push({
        month: p.month,
        working_days: divisorOf(ym),
        payable_days: Number(p.payable_days) || 0,
        rate: rates,
        earned: { basic, hra, other: Math.max(0, grossEarned - basic - hra), gross: grossEarned },
        pf,
        esi,
        advance: Math.max(0, (Number(p.total_deductions) || 0) - pf - esi),
        net: Number(p.net_pay) || 0,
        source: "payslip",
      });
      ids.push(p.id);
      const label = p.paid_in_fnf ? "paid in F&F" : p.status;
      parts.push(`${mon} payslip (${label}): ${p.payable_days} paid day(s), gross ${rupees(p.gross_earnings)} − deductions ${rupees(p.total_deductions)} = net ${rupees(p.net_pay)}`);
      continue;
    }
    if (!(ym in days)) continue;
    const m = salaryFromDays(`${ym}-01`, rates, divisorOf(ym), days[ym], { pf: st?.pf_applicable !== false, esi: st?.esi_applicable !== false });
    months.push(m);
    parts.push(`${mon} from attendance: ${days[ym]} paid day(s) of ${m.working_days}, gross ${rupees(m.earned.gross)} − P.F ${rupees(m.pf)} − E.S.I ${rupees(m.esi)} = net ${rupees(m.net)}`);
  }
  const amount = months.reduce((a, m) => a + m.net, 0);
  let note = `Pending salary: ${parts.length ? parts.join("; ") + "." : "nothing yet."}${paidNote}`;
  if (ids.length) note += " The payslip is paid through this F&F: completing the exit marks it paid (Paid in F&F) and leaves it out of the bank transfer — don't pay it again with payroll.";
  if (noData.length) note += ` No attendance yet for ${noData.map((ym) => fmtMonth(`${ym}-01`, true)).join(", ")} (to the last working day, ${fmtDate(lwd)}) — click Recalculate once it is in.`;
  return { amount, note, payslips: ids, months };
}

/**
 * Bonus due on exit for the financial year of the last working day, worked out like the
 * Bonus sheet: each month's paid days from the bonus register, else that month's payroll.
 * Months up to the last working day that have neither use attendance (to the last working
 * day); months after it count 0. Advance bonus and bonus already paid are taken off.
 */
export async function exitBonus(company: Company, emp: Employee, lwd: string): Promise<{ amount: number; note: string; working: BonusWorking | null }> {
  const fy = fyOf(lwd);
  const { months, rules, weeklyOffs, entry } = await loadBonusEntry(company, fy, emp);
  const lastYm = lwd.slice(0, 7);
  const days = { ...entry.days };
  for (const ym of months) if (ym > lastYm) days[ym] = 0;
  const fill = months.filter((ym) => ym <= lastYm && entry.source[ym] === "none" && `${ym}-31` >= emp.date_of_joining);
  const att = await attendanceDays(company, emp, fill, lwd);
  const fromAttendance = Object.keys(att.days);
  const noData = att.noData;
  Object.assign(days, att.days);
  const reg = entry.reg;
  const r = computeBonus(fy, { cls: entry.cls, days, advance_due: reg?.advance_due ?? 0, paid: reg?.paid ?? 0, first_rate: reg?.first_rate ?? null, revised_rate: reg?.revised_rate ?? null }, rules, weeklyOffs);
  const label = `Bonus FY ${fyLabel(fy)}`;
  const working: BonusWorking = {
    fy: fyLabel(fy),
    percent: rules.percent,
    days: r.total_days,
    salary: r.total_bonus_salary,
    bonus: r.bonus,
    advance: reg?.advance_due ?? 0,
    paid: reg?.paid ?? 0,
    payable: Math.max(0, r.payable),
    error: r.error,
  };
  if (r.error) return { amount: 0, note: `${label}: ${r.error}`, working };
  const parts = [`${label}: ${r.total_days} paid days to ${fmtMonth(lastYm + "-01")}, ${rules.percent}% bonus ${rupees(r.bonus)}`];
  if (reg?.advance_due) parts.push(`− advance ${rupees(reg.advance_due)}`);
  if (reg?.paid) parts.push(`− already paid ${rupees(reg.paid)}`);
  let note = parts.join(" ") + (parts.length > 1 ? ` = ${rupees(Math.max(0, r.payable))}.` : ".");
  if (fromAttendance.length) note += ` Days for ${fromAttendance.map((ym) => fmtMonth(ym + "-01")).join(", ")} from attendance.`;
  if (noData.length) note += ` No days for ${noData.map((ym) => fmtMonth(ym + "-01")).join(", ")} (enter them in the Bonus sheet).`;
  return { amount: Math.max(0, r.payable), note, working };
}

/**
 * EL balance on the last working day as the EL register shows it (opening + earned − enjoyed),
 * paid out like the F&F sheet: ROUND(gross ÷ 26 × days) for each. When the LWD's year has no
 * stored opening yet (e.g. LWD early next year), last year's register balance is carried in.
 */
async function exitLeave(company: Company, emp: Employee, lwd: string, gross: number): Promise<{ amount: number; note: string | null; working: LeaveWorking | null }> {
  const policy = leavePolicy(company.settings);
  const year = Number(lwd.slice(0, 4));
  const ids = [emp.id];
  try {
    let row = (await loadRegister(company, year, { employeeIds: ids })).rows[0];
    let prev: typeof row | undefined;
    if (!row || row.openingFrom !== "balance") {
      prev = (await loadRegister(company, year - 1, { employeeIds: ids })).rows[0];
      if (prev) row = (await loadRegister(company, year, { employeeIds: ids, openings: { [emp.id]: prev.el.balance } })).rows[0] ?? row;
    }
    if (!row) return { amount: 0, note: "Leave encashment: not on the EL register.", working: null };
    // Nothing earned or used yet in the LWD's year: show last year's register, whose balance is carried in.
    const show = prev && row.el.earned === 0 && row.el.enjoyed === 0 ? prev : row;
    const shownYear = show === prev ? year - 1 : year;
    const amounts = leaveAmounts(gross, policy.el_encash_divisor, show.opening, show.el.earned, show.el.enjoyed);
    const working: LeaveWorking = {
      year: shownYear,
      opening: show.opening,
      earned: show.el.earned,
      enjoyed: show.el.enjoyed,
      balance: show.el.balance,
      rate: gross,
      divisor: policy.el_encash_divisor,
      amounts,
      carried_into: shownYear !== year ? year : null,
    };
    const from = working.carried_into ? ` (${shownYear} balance carried into ${year})` : ` (${year})`;
    const neg = show.el.balance < 0 ? ` The register shows ${show.el.balance} (negative), so nothing is paid.` : "";
    return {
      amount: amounts.total,
      note: `Leave encashment: EL register${from} opening ${show.opening} + earned ${show.el.earned} − enjoyed ${show.el.enjoyed} = ${show.el.balance} day(s) × gross ${rupees(gross)} ÷ ${policy.el_encash_divisor} = ${rupees(amounts.total)}.${neg}`,
      working,
    };
  } catch (e) {
    return { amount: 0, note: `Leave encashment: EL register could not be read (${(e as Error).message}).`, working: null };
  }
}

/** Suggested full & final settlement with the workings behind each figure. */
export async function computeFnf(req: ExitRequest, company: Company): Promise<{ settlement: ExitSettlement; workings: FnfWorkings }> {
  const emp = await db.get("employees", req.employee_id);
  const lwd = req.last_working_day ?? req.requested_last_day ?? new Date().toISOString().slice(0, 10);
  const { rows: sts } = await db.list("salary_structures", { filters: [f.eq("employee_id", req.employee_id), f.eq("is_current", true)] });
  const st = sts[0];
  const rates = ratesOf(st);
  const [bonus, leave, pending] = emp
    ? await Promise.all([exitBonus(company, emp, lwd), exitLeave(company, emp, lwd, rates.gross), exitPendingSalary(company, emp, lwd, req.resignation_date, st)])
    : [
        { amount: 0, note: null, working: null },
        { amount: 0, note: null, working: null },
        { amount: 0, note: null, payslips: [] as string[], months: [] as SalaryMonthWorking[] },
      ];
  const exactYears = emp ? yearsBetween(emp.date_of_joining, lwd) : 0;
  const years = emp ? gratuityYears(emp.date_of_joining, lwd) : 0;
  const eligible = !!emp && (!!emp.gratuity_eligible || exactYears >= 5);
  const grat: GratuityWorking = { basic: rates.basic, years, amount: eligible ? gratuityAmount(rates.basic, years) : 0, eligible };
  const shortfall = Math.max(0, req.notice_period_days - diffDays(req.resignation_date, lwd));
  const r: ExitSettlement = {
    pending_salary: pending.amount,
    leave_encashment: leave.amount,
    gratuity: grat.amount,
    bonus: bonus.amount,
    other_earnings: 0,
    notice_recovery: req.exit_type === "resignation" ? Math.round((rates.gross / daysInMonth(lwd)) * shortfall) : 0,
    other_deductions: 0,
    net_payable: 0,
    bonus_note: bonus.note,
    leave_note: leave.note,
    salary_note: pending.note,
    salary_payslips: pending.payslips,
  };
  r.net_payable = r.pending_salary + r.leave_encashment + r.gratuity + r.bonus + r.other_earnings - r.notice_recovery - r.other_deductions;
  return { settlement: r, workings: { salary: pending.months, leave: leave.working, bonus: bonus.working, gratuity: grat, notice: { rate: rates.gross, shortfall } } };
}

/** Suggested full & final settlement. */
export async function suggestSettlement(req: ExitRequest, company: Company): Promise<ExitSettlement> {
  return (await computeFnf(req, company)).settlement;
}

export async function saveSettlement(req: ExitRequest, s: ExitSettlement, exitInterview: string | null) {
  const net = s.pending_salary + s.leave_encashment + s.gratuity + s.bonus + s.other_earnings - s.notice_recovery - s.other_deductions;
  return db.update("exit_requests", req.id, { settlement: { ...s, net_payable: Math.round(net) }, exit_interview: exitInterview });
}

export async function completeExit(actor: Actor, req: ExitRequest) {
  const wf = await workflowSettings("exit");
  if (!req.checklist.every((c) => c.done)) throw new DataError("Complete every clearance item first.");
  if (!req.settlement) throw new DataError("Save the full & final settlement first.");
  const emp = await db.get("employees", req.employee_id);
  if (!emp) throw new DataError("Employee not found");
  const lwd = req.last_working_day ?? addDays(req.resignation_date, req.notice_period_days);
  const finalStatus: Employee["status"] = req.exit_type === "termination" ? "terminated" : req.exit_type === "absconding" ? "absconding" : "resigned";
  // Payslips whose net pay is in the pending salary are paid through the F&F.
  if (Number(req.settlement.pending_salary) > 0)
    for (const id of req.settlement.salary_payslips ?? []) {
      const p = await db.get("payslips", id);
      if (p && p.status !== "paid") await db.update("payslips", id, { status: "paid", paid_in_fnf: true });
    }
  const updated = await db.update("exit_requests", req.id, { status: "completed", completed_at: new Date().toISOString(), last_working_day: lwd });
  await db.update("employees", emp.id, { status: finalStatus, date_of_exit: lwd, exit_reason: req.reason, login_enabled: wf.auto_deactivate_login !== false ? false : emp.login_enabled });
  if (wf.auto_deactivate_login !== false && emp.user_id) await db.admin.setActive(emp.user_id, false).catch(() => undefined);
  await notifyPermission("employees", "edit", { title: "Employee deactivated", message: `${emp.full_name} (${emp.employee_code}) exit completed – F&F ₹${req.settlement.net_payable.toLocaleString("en-IN")}`, type: "info", link: `/employees/${emp.id}` }, actor.user.id);
  return updated;
}
