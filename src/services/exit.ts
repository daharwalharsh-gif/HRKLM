/**
 * WORKFLOW 5 – EXIT:
 * Resignation → Manager Approval → HR Approval → Notice Period → Handover → Asset Clearance
 * → Finance Clearance → Full & Final Settlement → Employee Deactivation.
 */
import { db, f, DataError } from "@/data";
import type { Company, Employee, ExitRequest, ExitSettlement } from "@/data/types";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import { computeBonus } from "@/lib/bonus";
import { EXIT_CHECKLIST } from "@/lib/constants";
import { addDays, daysInMonth, diffDays, fmtDate, fmtMonth, monthEnd, monthStart, weekday, yearsBetween } from "@/lib/format";
import { gratuity } from "@/lib/payroll";
import { fyLabel, fyOf, loadBonusEntry } from "./bonus";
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
 * Bonus due on exit for the financial year of the last working day, worked out like the
 * Bonus sheet: each month's paid days from the bonus register, else that month's payroll.
 * Months up to the last working day that have neither use attendance (to the last working
 * day); months after it count 0. Advance bonus and bonus already paid are taken off.
 */
export async function exitBonus(company: Company, emp: Employee, lwd: string): Promise<{ amount: number; note: string }> {
  const fy = fyOf(lwd);
  const { months, rules, weeklyOffs, entry } = await loadBonusEntry(company, fy, emp);
  const lastYm = lwd.slice(0, 7);
  const days = { ...entry.days };
  for (const ym of months) if (ym > lastYm) days[ym] = 0;
  const fill = months.filter((ym) => ym <= lastYm && entry.source[ym] === "none" && `${ym}-31` >= emp.date_of_joining);
  const fromAttendance: string[] = [];
  const noData: string[] = [];
  if (fill.length) {
    const from = `${fill[0]}-01`;
    const [att, hol, leaves, types, shift] = await Promise.all([
      db.list("attendance", { filters: [f.eq("employee_id", emp.id), f.gte("date", from), f.lte("date", lwd)] }),
      db.list("holidays", { filters: [f.gte("date", from), f.lte("date", lwd)] }),
      db.list("leave_requests", { filters: [f.eq("employee_id", emp.id), f.eq("status", "approved"), f.lte("from_date", lwd), f.gte("to_date", from)] }),
      db.list("leave_types"),
      emp.shift_id ? db.get("shifts", emp.shift_id) : Promise.resolve(null),
    ]);
    const offs = weeklyOffsFor(shift, company.settings);
    const paidType = new Map(types.rows.map((t) => [t.id, t.is_paid]));
    const paidLeave = new Map(leaves.rows.map((l) => [l.id, paidType.get(l.leave_type_id) ?? true]));
    const holidays = new Set(hol.rows.map((h) => h.date));
    for (const ym of fill) {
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
        asOf: lwd < end ? lwd : end,
        unmarkedAs: company.settings.attendance.unmarked_as ?? "absent",
        lateMarksPerHalfDay: company.settings.attendance.late_marks_per_half_day,
      });
      // Paid days as on the salary sheet: worked days + paid leave + holidays on working days.
      const workdayHolidays = Object.entries(s.days).filter(([d, st]) => st === "holiday" && !offs.includes(weekday(d))).length;
      days[ym] = s.present + s.half_days * 0.5 - s.late_cut + s.paid_leave + workdayHolidays;
      fromAttendance.push(ym);
    }
  }
  const reg = entry.reg;
  const r = computeBonus(fy, { cls: entry.cls, days, advance_due: reg?.advance_due ?? 0, paid: reg?.paid ?? 0, first_rate: reg?.first_rate ?? null, revised_rate: reg?.revised_rate ?? null }, rules, weeklyOffs);
  const label = `Bonus FY ${fyLabel(fy)}`;
  if (r.error) return { amount: 0, note: `${label}: ${r.error}` };
  const rs = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
  const parts = [`${label}: ${r.total_days} paid days to ${fmtMonth(lastYm + "-01")}, ${rules.percent}% bonus ${rs(r.bonus)}`];
  if (reg?.advance_due) parts.push(`− advance ${rs(reg.advance_due)}`);
  if (reg?.paid) parts.push(`− already paid ${rs(reg.paid)}`);
  let note = parts.join(" ") + (parts.length > 1 ? ` = ${rs(Math.max(0, r.payable))}.` : ".");
  if (fromAttendance.length) note += ` Days for ${fromAttendance.map((ym) => fmtMonth(ym + "-01")).join(", ")} from attendance.`;
  if (noData.length) note += ` No days for ${noData.map((ym) => fmtMonth(ym + "-01")).join(", ")} (enter them in the Bonus sheet).`;
  return { amount: Math.max(0, r.payable), note };
}

/** Suggested full & final settlement. */
export async function suggestSettlement(req: ExitRequest, company: Company): Promise<ExitSettlement> {
  const emp = await db.get("employees", req.employee_id);
  const lwd = req.last_working_day ?? req.requested_last_day ?? new Date().toISOString().slice(0, 10);
  const bonus = emp ? await exitBonus(company, emp, lwd) : { amount: 0, note: null };
  const [{ rows: st }, { rows: bal }, { rows: types }] = await Promise.all([
    db.list("salary_structures", { filters: [f.eq("employee_id", req.employee_id), f.eq("is_current", true)] }),
    db.list("leave_balances", { filters: [f.eq("employee_id", req.employee_id), f.eq("year", Number(lwd.slice(0, 4)))] }),
    db.list("leave_types"),
  ]);
  const s = st[0];
  const gross = s?.gross_monthly ?? 0;
  const basic = s?.basic ?? 0;
  const dailyGross = gross / daysInMonth(lwd);
  const workedDays = diffDays(monthStart(lwd), lwd) + 1;
  const el = types.find((t) => t.code === "EL");
  const elBal = el ? bal.find((b) => b.leave_type_id === el.id) : null;
  const elDays = elBal ? Math.max(0, elBal.allocated + elBal.carried_forward - elBal.used) : 0;
  const years = emp ? yearsBetween(emp.date_of_joining, lwd) : 0;
  const servedNotice = diffDays(req.resignation_date, lwd);
  const shortfall = Math.max(0, req.notice_period_days - servedNotice);
  const r = {
    pending_salary: Math.round(dailyGross * workedDays),
    leave_encashment: Math.round((basic / 26) * elDays),
    gratuity: emp?.gratuity_eligible || years >= 5 ? gratuity(basic, years) : 0,
    bonus: bonus.amount,
    other_earnings: 0,
    notice_recovery: req.exit_type === "resignation" ? Math.round(dailyGross * shortfall) : 0,
    other_deductions: 0,
    net_payable: 0,
    bonus_note: bonus.note,
  };
  r.net_payable = r.pending_salary + r.leave_encashment + r.gratuity + r.bonus + r.other_earnings - r.notice_recovery - r.other_deductions;
  return r;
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
  const updated = await db.update("exit_requests", req.id, { status: "completed", completed_at: new Date().toISOString(), last_working_day: lwd });
  await db.update("employees", emp.id, { status: finalStatus, date_of_exit: lwd, exit_reason: req.reason, login_enabled: wf.auto_deactivate_login !== false ? false : emp.login_enabled });
  if (wf.auto_deactivate_login !== false && emp.user_id) await db.admin.setActive(emp.user_id, false).catch(() => undefined);
  await notifyPermission("employees", "edit", { title: "Employee deactivated", message: `${emp.full_name} (${emp.employee_code}) exit completed – F&F ₹${req.settlement.net_payable.toLocaleString("en-IN")}`, type: "info", link: `/employees/${emp.id}` }, actor.user.id);
  return updated;
}
