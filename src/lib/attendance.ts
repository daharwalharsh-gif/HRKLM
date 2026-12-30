/** Pure attendance rules: working hours, late marks and monthly summaries (feeds payroll). */
import type { Attendance, AttendanceStatus, CompanySettings, Shift } from "@/data/types";
import { addDays, daysInMonth, eachDay, monthEnd, monthStart, weekday } from "./format";

export interface WorkResult {
  work_minutes: number;
  late_minutes: number;
  overtime_minutes: number;
  status: AttendanceStatus;
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Minutes after local midnight of a timestamp. */
const minutesOfDay = (ts: string) => {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
};

/** t (minutes of day) inside [from, to]; a window past midnight (from > to) wraps. */
const inWindow = (t: number, from?: string | null, to?: string | null) => {
  if (!from || !to) return false;
  const a = toMin(from);
  const b = toMin(to);
  return a <= b ? t >= a && t <= b : t >= a || t <= b;
};

export type HalfDayPunch = "in" | "out";
type HalfDayWindows = Pick<Shift, "half_day_in_from" | "half_day_in_to" | "half_day_out_from" | "half_day_out_to">;

/** The shift's half-day punch windows: a punch-in or a punch-out inside its window makes the day a half day. */
export function halfDayByPunch(shift: HalfDayWindows | null | undefined, checkIn: string | null, checkOut: string | null): HalfDayPunch | null {
  if (!shift) return null;
  if (checkIn && inWindow(minutesOfDay(checkIn), shift.half_day_in_from, shift.half_day_in_to)) return "in";
  if (checkOut && inWindow(minutesOfDay(checkOut), shift.half_day_out_from, shift.half_day_out_to)) return "out";
  return null;
}

const hm = (ts: string) => {
  const m = minutesOfDay(ts);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Remark stored on a day the punch-time rule turned into a half day. */
export const halfDayRemark = (kind: HalfDayPunch, ts: string) => `Half day (punch-${kind} ${hm(ts)})`;

/** "in 10:30–13:00 · out 13:00–16:00" for a shift with half-day windows, else null. */
export function halfDayWindowsLabel(shift: HalfDayWindows) {
  const parts: string[] = [];
  if (shift.half_day_in_from && shift.half_day_in_to) parts.push(`in ${shift.half_day_in_from.slice(0, 5)}–${shift.half_day_in_to.slice(0, 5)}`);
  if (shift.half_day_out_from && shift.half_day_out_to) parts.push(`out ${shift.half_day_out_from.slice(0, 5)}–${shift.half_day_out_to.slice(0, 5)}`);
  return parts.length ? parts.join(" · ") : null;
}

export function weeklyOffsFor(shift: Shift | null | undefined, settings: CompanySettings): number[] {
  return shift?.weekly_offs?.length ? shift.weekly_offs : settings.weekly_offs;
}

/**
 * Working-hours calculation for a check-in/out pair.
 * - late minutes are measured against shift start + grace
 * - status: present when hours >= full day, half_day when >= half day, else absent
 *   (only when `autoHalfDay`; otherwise any completed check-out is present)
 * - a punch inside one of the shift's half-day windows makes a present day a half day
 */
export function computeWork(
  checkIn: string,
  checkOut: string | null,
  shift: Shift | null | undefined,
  settings: CompanySettings,
  opts: { markLate?: boolean; autoHalfDay?: boolean } = {},
): WorkResult {
  const grace = shift?.grace_minutes ?? settings.attendance.grace_minutes;
  const fullH = shift?.full_day_hours ?? settings.attendance.full_day_hours;
  const halfH = shift?.half_day_hours ?? settings.attendance.half_day_hours;
  const breakMin = shift?.break_minutes ?? 0;

  let late = 0;
  if (shift?.start_time && opts.markLate !== false) {
    const diff = minutesOfDay(checkIn) - toMin(shift.start_time);
    if (diff > grace) late = diff;
  }
  if (!checkOut) return { work_minutes: 0, late_minutes: late, overtime_minutes: 0, status: halfDayByPunch(shift, checkIn, null) ? "half_day" : "present" };

  const gross = Math.max(0, Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 60000));
  const work = Math.max(0, gross - (gross > 5 * 60 ? breakMin : 0));
  const overtime = Math.max(0, work - fullH * 60);
  let status: AttendanceStatus = "present";
  if (opts.autoHalfDay !== false) {
    if (work >= fullH * 60) status = "present";
    else if (work >= halfH * 60) status = "half_day";
    else status = "absent";
  }
  if (status === "present" && halfDayByPunch(shift, checkIn, checkOut)) status = "half_day";
  return { work_minutes: work, late_minutes: late, overtime_minutes: overtime, status };
}

export interface MonthSummary {
  month: string;
  days_in_month: number;
  present: number;
  half_days: number;
  absent: number;
  paid_leave: number;
  unpaid_leave: number;
  holidays: number;
  week_offs: number;
  not_employed: number;
  upcoming: number;
  /** Late marks: present days that started after the shift's grace (a half day is not a late mark). */
  late_count: number;
  /** Days cut for late marks: ½ day for every `lateMarksPerHalfDay` marks (already out of payable days). */
  late_cut: number;
  work_minutes: number;
  overtime_minutes: number;
  payable_days: number;
  lop_days: number;
  /** Per-day resolved status (for registers/calendars). */
  days: Record<string, AttendanceStatus | "not_employed" | "upcoming">;
}

export interface SummaryInput {
  month: string; // any date within the month
  dateOfJoining: string | null;
  dateOfExit?: string | null;
  records: Pick<Attendance, "date" | "status" | "leave_request_id" | "late_minutes" | "work_minutes" | "overtime_minutes">[];
  holidays: Set<string>;
  weeklyOffs: number[];
  /** leave_request_id -> is the leave paid? Missing => paid. */
  paidLeave?: Map<string, boolean>;
  /** Days after this date are "upcoming" (default: today). */
  asOf: string;
  unmarkedAs?: "absent" | "present";
  /** settings.attendance.late_marks_per_half_day: every N late marks cut ½ day (0 or missing: no cut). */
  lateMarksPerHalfDay?: number;
}

/** Days cut for late marks: 4 marks → ½ day, 8 → 1, 12 → 1½ … (every `per` marks cut ½ day). */
export const lateCut = (marks: number, per: number | null | undefined) => (per && per > 0 ? Math.floor(marks / per) * 0.5 : 0);

export function summarizeMonth(input: SummaryInput): MonthSummary {
  const start = monthStart(input.month);
  const end = monthEnd(input.month);
  const byDate = new Map(input.records.map((r) => [r.date, r]));
  const s: MonthSummary = {
    month: start,
    days_in_month: daysInMonth(start),
    present: 0,
    half_days: 0,
    absent: 0,
    paid_leave: 0,
    unpaid_leave: 0,
    holidays: 0,
    week_offs: 0,
    not_employed: 0,
    upcoming: 0,
    late_count: 0,
    late_cut: 0,
    work_minutes: 0,
    overtime_minutes: 0,
    payable_days: 0,
    lop_days: 0,
    days: {},
  };

  for (const d of eachDay(start, end)) {
    if ((input.dateOfJoining && d < input.dateOfJoining) || (input.dateOfExit && d > input.dateOfExit)) {
      s.not_employed++;
      s.days[d] = "not_employed";
      continue;
    }
    const rec = byDate.get(d);
    let status: AttendanceStatus | "upcoming";
    if (rec) status = rec.status;
    else if (input.holidays.has(d)) status = "holiday";
    else if (input.weeklyOffs.includes(weekday(d))) status = "week_off";
    else if (d > input.asOf) status = "upcoming";
    else status = input.unmarkedAs === "present" ? "present" : "absent";

    s.days[d] = status;
    if (rec) {
      if ((rec.late_minutes ?? 0) > 0 && rec.status === "present") s.late_count++;
      s.work_minutes += rec.work_minutes ?? 0;
      s.overtime_minutes += rec.overtime_minutes ?? 0;
    }
    switch (status) {
      case "present":
        s.present++;
        break;
      case "half_day": {
        // Half-day on an approved paid half-day leave: worked half + paid half = full day.
        const paidHalf = rec?.leave_request_id ? input.paidLeave?.get(rec.leave_request_id) ?? true : false;
        if (paidHalf) {
          s.present += 0.5;
          s.paid_leave += 0.5;
        } else s.half_days++;
        break;
      }
      case "absent":
        s.absent++;
        break;
      case "on_leave": {
        const paid = rec?.leave_request_id ? input.paidLeave?.get(rec.leave_request_id) ?? true : true;
        if (paid) s.paid_leave++;
        else s.unpaid_leave++;
        break;
      }
      case "holiday":
        s.holidays++;
        break;
      case "week_off":
        s.week_offs++;
        break;
      case "upcoming":
        s.upcoming++;
        break;
    }
  }
  s.late_cut = Math.min(lateCut(s.late_count, input.lateMarksPerHalfDay), s.present);
  s.payable_days = s.present + s.half_days * 0.5 + s.paid_leave + s.holidays + s.week_offs - s.late_cut;
  s.lop_days = s.absent + s.half_days * 0.5 + s.unpaid_leave + s.late_cut;
  return s;
}

/** Number of leave days between two dates excluding weekly offs and holidays. */
export function countLeaveDays(from: string, to: string, weeklyOffs: number[], holidays: Set<string>, halfDay = false): number {
  if (to < from) return 0;
  if (halfDay) return 0.5;
  return eachDay(from, to).filter((d) => !weeklyOffs.includes(weekday(d)) && !holidays.has(d)).length;
}

/* ------------------------------------------------------------------ */
/* Daily / weekly attendance reports                                    */
/* ------------------------------------------------------------------ */

/** A day for one employee in reports: a recorded status, or why there is none. */
export type ReportCell = AttendanceStatus | "not_marked" | "upcoming" | "not_employed";

/** Monday of the week that contains `d`. */
export const weekStart = (d: string) => addDays(d, -((weekday(d) + 6) % 7));

/** What a day means for one employee (unrecorded working days are "not_marked", not absent). */
export function reportCell(e: { date_of_joining: string | null; date_of_exit: string | null }, d: string, rec: Pick<Attendance, "status"> | undefined, holidays: Set<string>, offs: number[], today: string): ReportCell {
  if ((e.date_of_joining && d < e.date_of_joining) || (e.date_of_exit && d > e.date_of_exit)) return "not_employed";
  if (rec) return rec.status;
  if (holidays.has(d)) return "holiday";
  if (offs.includes(weekday(d))) return "week_off";
  if (d > today) return "upcoming";
  return "not_marked";
}

export interface Tally {
  employees: number;
  working: number;
  present: number;
  half: number;
  absent: number;
  leave: number;
  late: number;
  notMarked: number;
  minutes: number;
}
export const emptyTally = (): Tally => ({ employees: 0, working: 0, present: 0, half: 0, absent: 0, leave: 0, late: 0, notMarked: 0, minutes: 0 });

/** Count one employee-day into a tally. */
export function tallyDay(t: Tally, c: ReportCell, rec?: Pick<Attendance, "late_minutes" | "work_minutes">) {
  if (c === "not_employed" || c === "upcoming") return;
  if (c !== "holiday" && c !== "week_off") t.working++;
  if (c === "present") t.present++;
  if (c === "half_day") t.half++;
  if (c === "absent") t.absent++;
  if (c === "on_leave") t.leave++;
  if (c === "not_marked") t.notMarked++;
  if ((rec?.late_minutes ?? 0) > 0) t.late++;
  t.minutes += rec?.work_minutes ?? 0;
}

/** Attended share of working days (half day = ½), leave excluded from the base; null when there is no base. */
export function attendanceRate(t: Pick<Tally, "working" | "leave" | "present" | "half">): number | null {
  const base = t.working - t.leave;
  return base > 0 ? Math.round(((t.present + t.half / 2) / base) * 1000) / 10 : null;
}

/**
 * A missed punch: a present / half-day record with only one of the two punches. "out" means the
 * employee punched in but never out (only flagged once the day is over: today they may still be
 * at work); "in" means an out-punch with no in-punch. Days marked without any times (OD, manual
 * entry) are not missed punches.
 */
export type MissedPunch = "in" | "out";
export function missedPunch(r: Pick<Attendance, "status" | "date" | "check_in" | "check_out">, today: string): MissedPunch | null {
  if (r.status !== "present" && r.status !== "half_day") return null;
  if (r.check_in && !r.check_out) return r.date < today ? "out" : null;
  if (!r.check_in && r.check_out) return "in";
  return null;
}
export const MISSED_PUNCH_LABEL: Record<MissedPunch, string> = { in: "In-punch missing", out: "Out-punch missing" };
