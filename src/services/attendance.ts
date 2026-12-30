/**
 * WORKFLOW 2 – ATTENDANCE:
 * Employee Login → Check In → Check Out → Working Hours Calculation → Attendance Record
 * → Monthly Attendance Summary → Payroll Integration (see services/payroll.ts).
 */
import { db, f, DataError } from "@/data";
import type { Attendance, AttendanceStatus, Company, Employee, Shift } from "@/data/types";
import { computeWork, halfDayByPunch, halfDayRemark } from "@/lib/attendance";
import { todayISO } from "@/lib/format";
import { workflowSettings } from "./common";

async function shiftOf(employee: Pick<Employee, "shift_id">): Promise<Shift | null> {
  return employee.shift_id ? db.get("shifts", employee.shift_id) : null;
}

export async function todayRecord(employeeId: string): Promise<Attendance | null> {
  const { rows } = await db.list("attendance", { filters: [f.eq("employee_id", employeeId), f.eq("date", todayISO())] });
  return rows[0] ?? null;
}

export async function checkIn(company: Company, employee: Employee): Promise<Attendance> {
  const wf = await workflowSettings("attendance");
  if (wf.allow_web_checkin === false || company.settings.attendance.allow_web_checkin === false) throw new DataError("Web check-in is disabled by HR.");
  const existing = await todayRecord(employee.id);
  if (existing?.check_in) throw new DataError("You have already checked in today.");
  if (existing?.status === "on_leave") throw new DataError("You are on approved leave today.");
  const shift = await shiftOf(employee);
  const now = new Date().toISOString();
  const work = computeWork(now, null, shift, company.settings, { markLate: wf.mark_late !== false });
  const row = {
    employee_id: employee.id,
    date: todayISO(),
    check_in: now,
    check_out: null,
    work_minutes: 0,
    late_minutes: work.late_minutes,
    overtime_minutes: 0,
    status: "present" as AttendanceStatus,
    source: "web" as const,
    is_locked: false,
    remarks: null,
  };
  if (existing) return db.update("attendance", existing.id, row);
  const [r] = await db.insert("attendance", [row]);
  return r;
}

export async function checkOut(company: Company, employee: Employee): Promise<Attendance> {
  const wf = await workflowSettings("attendance");
  const existing = await todayRecord(employee.id);
  if (!existing?.check_in) throw new DataError("Check in first.");
  if (existing.check_out) throw new DataError("You have already checked out today.");
  const shift = await shiftOf(employee);
  const now = new Date().toISOString();
  const work = computeWork(existing.check_in, now, shift, company.settings, { markLate: wf.mark_late !== false, autoHalfDay: wf.auto_half_day !== false });
  return db.update("attendance", existing.id, { check_out: now, ...work });
}

export interface MarkRow {
  employee_id: string;
  date: string;
  status: AttendanceStatus;
  check_in?: string | null; // HH:mm
  check_out?: string | null; // HH:mm
  remarks?: string | null;
}

const at = (date: string, hhmm: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return new Date(y, m - 1, d, h, mi).toISOString();
};

/** HR daily register / Excel import. Times (if given) drive hours, late marks and status. */
export async function markAttendance(company: Company, rows: MarkRow[], source: "manual" | "import" | "biometric" = "manual") {
  if (!rows.length) return 0;
  const { rows: shifts } = await db.list("shifts");
  const empIds = [...new Set(rows.map((r) => r.employee_id))];
  const { rows: emps } = await db.list("employees", { filters: [f.in("id", empIds)] });
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const empById = new Map(emps.map((e) => [e.id, e]));
  const payload = rows.map((r) => {
    const sh = shiftById.get(empById.get(r.employee_id)?.shift_id ?? "") ?? null;
    const ci = r.check_in ? at(r.date, r.check_in) : null;
    let co = r.check_out ? at(r.date, r.check_out) : null;
    if (ci && co && co < ci) co = new Date(new Date(co).getTime() + 86400000).toISOString(); // night shift
    const work = ci ? computeWork(ci, co, sh, company.settings) : null;
    let status: AttendanceStatus = r.status;
    let remarks = r.remarks ?? null;
    // The shift's half-day punch windows turn a present day into a half day (not an on-duty day).
    const hd = status === "present" && !/\(OD\)/.test(remarks ?? "") ? halfDayByPunch(sh, ci, co) : null;
    if (hd) {
      status = "half_day";
      remarks = remarks || halfDayRemark(hd, (hd === "in" ? ci : co)!);
    }
    return {
      employee_id: r.employee_id,
      date: r.date,
      check_in: ci,
      check_out: co,
      work_minutes: work?.work_minutes ?? null,
      late_minutes: work?.late_minutes ?? 0,
      overtime_minutes: work?.overtime_minutes ?? 0,
      status,
      source,
      remarks,
    };
  });
  for (let i = 0; i < payload.length; i += 200) await db.upsert("attendance", payload.slice(i, i + 200), "employee_id,date");
  return payload.length;
}

export async function deleteAttendance(id: string) {
  await db.remove("attendance", id);
}
