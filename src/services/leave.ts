/**
 * WORKFLOW 3 – LEAVE:
 * Employee → Apply Leave → Manager Approval → HR Notification → Leave Balance Update → Attendance Calendar Update.
 */
import { db, f, DataError } from "@/data";
import type { Company, Employee, LeaveRequest } from "@/data/types";
import { countLeaveDays, weeklyOffsFor } from "@/lib/attendance";
import { EL_CODE } from "@/lib/constants";
import { eachDay, fmtDate, todayISO, weekday } from "@/lib/format";
import { type Actor, notifyEmployee, notifyPermission, safeFileName, workflowSettings } from "./common";

async function context(company: Company, employee: Pick<Employee, "shift_id">) {
  const [hol, shift] = await Promise.all([db.list("holidays"), employee.shift_id ? db.get("shifts", employee.shift_id) : Promise.resolve(null)]);
  return { holidays: new Set(hol.rows.map((h) => h.date)), weeklyOffs: weeklyOffsFor(shift, company.settings) };
}

export async function availableBalance(employeeId: string, leaveTypeId: string, year: number) {
  const { rows } = await db.list("leave_balances", { filters: [f.eq("employee_id", employeeId), f.eq("leave_type_id", leaveTypeId), f.eq("year", year)] });
  const b = rows[0];
  return b ? b.allocated + b.carried_forward - b.used : null;
}

export interface ApplyInput {
  employee: Employee;
  leave_type_id: string;
  from_date: string;
  to_date: string;
  half_day: boolean;
  reason: string | null;
  attachment?: File | null;
}

export async function applyLeave(actor: Actor, i: ApplyInput): Promise<LeaveRequest> {
  const wf = await workflowSettings("leave");
  if (i.to_date < i.from_date) throw new DataError("'To' date must be on or after 'From' date.");
  if (i.half_day && i.from_date !== i.to_date) throw new DataError("Half-day leave must be a single date.");
  const lt = await db.get("leave_types", i.leave_type_id);
  if (!lt) throw new DataError("Select a leave type.");
  if (lt.applicable_gender !== "all" && lt.applicable_gender !== i.employee.gender) throw new DataError(`${lt.name} is not applicable.`);

  const { holidays, weeklyOffs } = await context(actor.company, i.employee);
  const days = countLeaveDays(i.from_date, i.to_date, weeklyOffs, holidays, i.half_day);
  if (days <= 0) throw new DataError("The selected dates are all holidays / weekly offs.");

  // Overlap check
  const { rows: mine } = await db.list("leave_requests", { filters: [f.eq("employee_id", i.employee.id), f.in("status", ["pending", "manager_approved", "approved"])] });
  const clash = mine.find((l) => l.from_date <= i.to_date && l.to_date >= i.from_date);
  if (clash) throw new DataError(`Overlaps an existing request (${fmtDate(clash.from_date)} – ${fmtDate(clash.to_date)}).`);

  if (lt.is_paid && lt.annual_quota > 0) {
    const bal = await availableBalance(i.employee.id, lt.id, Number(i.from_date.slice(0, 4)));
    if (bal !== null && bal < days) throw new DataError(`Insufficient ${lt.code} balance: ${bal} day(s) available, ${days} requested.`);
  }

  let attachment_path: string | null = null;
  if (i.attachment) {
    attachment_path = `${actor.company.id}/${i.employee.id}/leave/${crypto.randomUUID()}-${safeFileName(i.attachment.name)}`;
    await db.storage.upload("documents", attachment_path, i.attachment);
  } else if (lt.requires_document) throw new DataError(`${lt.name} requires a supporting document.`);

  const needsManager = wf.require_manager_approval !== false && !!i.employee.reporting_manager_id;
  const [req] = await db.insert("leave_requests", [
    {
      employee_id: i.employee.id,
      leave_type_id: lt.id,
      from_date: i.from_date,
      to_date: i.to_date,
      half_day: i.half_day,
      days,
      reason: i.reason,
      status: needsManager ? "pending" : "manager_approved",
      manager_id: i.employee.reporting_manager_id,
      attachment_path,
    },
  ]);

  const summary = `${i.employee.full_name}: ${days} day(s) ${lt.name}, ${fmtDate(i.from_date)}${i.to_date !== i.from_date ? " – " + fmtDate(i.to_date) : ""}`;
  if (needsManager) await notifyEmployee(i.employee.reporting_manager_id, { title: "Leave request awaiting your approval", message: summary, type: "warning", link: "/leave" });
  if (wf.notify_hr !== false || !needsManager)
    await notifyPermission("leave", "approve", { title: needsManager ? "New leave application" : "Leave awaiting HR approval", message: summary, type: "info", link: "/leave" }, actor.user.id);
  return req;
}

/** Final approval: balance deduction + attendance calendar. */
async function finalize(actor: Actor, req: LeaveRequest, patch: Partial<LeaveRequest>) {
  const wf = await workflowSettings("leave");
  const lt = await db.get("leave_types", req.leave_type_id);
  const emp = await db.get("employees", req.employee_id);
  if (!lt || !emp) throw new DataError("Leave type or employee not found.");

  const updated = await db.update("leave_requests", req.id, { ...patch, status: "approved" });

  // Leave balance update
  if (lt.annual_quota > 0) {
    const year = Number(req.from_date.slice(0, 4));
    const { rows } = await db.list("leave_balances", { filters: [f.eq("employee_id", req.employee_id), f.eq("leave_type_id", lt.id), f.eq("year", year)] });
    if (rows[0]) await db.update("leave_balances", rows[0].id, { used: rows[0].used + req.days });
    else await db.insert("leave_balances", [{ employee_id: req.employee_id, leave_type_id: lt.id, year, allocated: 0, used: req.days, carried_forward: 0 }]);
  }

  // Attendance calendar update
  if (wf.update_attendance !== false) {
    const { holidays, weeklyOffs } = await context(actor.company, emp);
    const days = eachDay(req.from_date, req.to_date).filter((d) => !weeklyOffs.includes(weekday(d)) && !holidays.has(d));
    const rows = days.map((date) => ({
      employee_id: req.employee_id,
      date,
      status: (req.half_day ? "half_day" : "on_leave") as "half_day" | "on_leave",
      source: "leave" as const,
      leave_request_id: req.id,
      check_in: null,
      check_out: null,
      work_minutes: null,
      remarks: `${lt.code} approved`,
    }));
    if (rows.length) await db.upsert("attendance", rows, "employee_id,date");
  }

  await notifyEmployee(req.employee_id, { title: "Leave approved ✔", message: `${lt.name} for ${req.days} day(s) from ${fmtDate(req.from_date)} is approved.`, type: "success", link: "/me/leave" });
  return updated;
}

export async function managerApprove(actor: Actor, req: LeaveRequest, remarks: string | null) {
  if (req.status !== "pending") throw new DataError("This request is no longer awaiting manager approval.");
  const wf = await workflowSettings("leave");
  const patch: Partial<LeaveRequest> = { manager_action_at: new Date().toISOString(), manager_remarks: remarks };
  if (wf.require_hr_approval === false) return finalize(actor, req, { ...patch, hr_action_by: actor.user.id, hr_action_at: new Date().toISOString() });
  const updated = await db.update("leave_requests", req.id, { ...patch, status: "manager_approved" });
  await notifyPermission("leave", "approve", { title: "Leave approved by manager – HR action needed", message: `Request ${fmtDate(req.from_date)} (${req.days} day/s)`, type: "warning", link: "/leave" }, actor.user.id);
  await notifyEmployee(req.employee_id, { title: "Leave approved by your manager", message: "Waiting for HR confirmation.", type: "info", link: "/me/leave" });
  return updated;
}

export async function hrApprove(actor: Actor, req: LeaveRequest, remarks: string | null) {
  if (!["pending", "manager_approved"].includes(req.status)) throw new DataError("This request is not pending.");
  return finalize(actor, req, {
    hr_action_by: actor.user.id,
    hr_action_at: new Date().toISOString(),
    hr_remarks: remarks,
    ...(req.status === "pending" ? { manager_action_at: new Date().toISOString(), manager_remarks: "Approved directly by HR" } : {}),
  });
}

export async function rejectLeave(actor: Actor, req: LeaveRequest, remarks: string, asManager: boolean) {
  const patch: Partial<LeaveRequest> = asManager
    ? { status: "rejected", manager_action_at: new Date().toISOString(), manager_remarks: remarks }
    : { status: "rejected", hr_action_by: actor.user.id, hr_action_at: new Date().toISOString(), hr_remarks: remarks };
  const updated = await db.update("leave_requests", req.id, patch);
  await notifyEmployee(req.employee_id, { title: "Leave request rejected", message: remarks, type: "error", link: "/me/leave" });
  return updated;
}

/** Pending → cancelled by employee; approved → cancelled by HR reverts balance & attendance. */
export async function cancelLeave(actor: Actor, req: LeaveRequest) {
  if (req.status === "approved") {
    if (req.from_date <= todayISO() && actor.employee?.id === req.employee_id) throw new DataError("Leave that has started can only be cancelled by HR.");
    const lt = await db.get("leave_types", req.leave_type_id);
    if (lt && lt.annual_quota > 0) {
      const { rows } = await db.list("leave_balances", { filters: [f.eq("employee_id", req.employee_id), f.eq("leave_type_id", lt.id), f.eq("year", Number(req.from_date.slice(0, 4)))] });
      if (rows[0]) await db.update("leave_balances", rows[0].id, { used: Math.max(0, rows[0].used - req.days) });
    }
    await db.removeWhere("attendance", [f.eq("leave_request_id", req.id)]);
  } else if (!["pending", "manager_approved"].includes(req.status)) throw new DataError("Only pending or approved leave can be cancelled.");
  const updated = await db.update("leave_requests", req.id, { status: "cancelled" });
  if (actor.employee?.id !== req.employee_id) await notifyEmployee(req.employee_id, { title: "Leave cancelled", message: `${fmtDate(req.from_date)} – ${fmtDate(req.to_date)}`, type: "warning", link: "/me/leave" });
  return updated;
}

/**
 * Allocate a year's leave for all active employees, carrying forward unused balance
 * for carry-forward leave types (capped at max_carry_forward).
 *
 * Earned leave (code EL) follows the EL register instead: nothing is granted up front (it is
 * earned from days worked, see services/el.ts syncBalances) and the whole closing balance,
 * negative included, becomes next year's opening EL. The hold limit is applied by encashment.
 */
export async function allocateYear(year: number) {
  const [emps, types, prev, existing] = await Promise.all([
    db.list("employees", { filters: [f.in("status", ["active", "probation", "on_notice"])] }),
    db.list("leave_types", { filters: [f.eq("is_active", true)] }),
    db.list("leave_balances", { filters: [f.eq("year", year - 1)] }),
    db.list("leave_balances", { filters: [f.eq("year", year)] }),
  ]);
  const have = new Set(existing.rows.map((b) => `${b.employee_id}|${b.leave_type_id}`));
  const rows = [];
  for (const e of emps.rows) {
    if (Number(e.date_of_joining.slice(0, 4)) > year) continue;
    const startMonth = Number(e.date_of_joining.slice(0, 4)) === year ? Number(e.date_of_joining.slice(5, 7)) : 1;
    for (const t of types.rows) {
      if (t.annual_quota <= 0 || (t.applicable_gender !== "all" && t.applicable_gender !== e.gender)) continue;
      if (have.has(`${e.id}|${t.id}`)) continue;
      const p = prev.rows.find((b) => b.employee_id === e.id && b.leave_type_id === t.id);
      const left = p ? p.allocated + p.carried_forward - p.used : 0;
      const isEl = t.code === EL_CODE;
      const cf = isEl ? Math.round(left * 100) / 100 : t.carry_forward ? Math.max(0, Math.min(left, t.max_carry_forward ?? left)) : 0;
      const allocated = isEl ? 0 : Math.round(((t.annual_quota * (13 - startMonth)) / 12) * 2) / 2;
      rows.push({ employee_id: e.id, leave_type_id: t.id, year, allocated, used: 0, carried_forward: cf, encashed: 0 });
    }
  }
  for (let i = 0; i < rows.length; i += 200) await db.insert("leave_balances", rows.slice(i, i + 200));
  return rows.length;
}
