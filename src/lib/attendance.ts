/** Pure attendance rules: working hours, late marks and monthly summaries (feeds payroll). */
import type { Attendance, AttendanceStatus, CompanySettings, Shift } from "@/data/types";
import { daysInMonth, eachDay, monthEnd, monthStart, weekday } from "./format";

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

export function weeklyOffsFor(shift: Shift | null | undefined, settings: CompanySettings): number[] {
  return shift?.weekly_offs?.length ? shift.weekly_offs : settings.weekly_offs;
}

/**
 * Working-hours calculation for a check-in/out pair.
 * - late minutes are measured against shift start + grace
 * - status: present when hours >= full day, half_day when >= half day, else absent
 *   (only when `autoHalfDay`; otherwise any completed check-out is present)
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
  if (!checkOut) return { work_minutes: 0, late_minutes: late, overtime_minutes: 0, status: "present" };

  const gross = Math.max(0, Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 60000));
  const work = Math.max(0, gross - (gross > 5 * 60 ? breakMin : 0));
  const overtime = Math.max(0, work - fullH * 60);
  let status: AttendanceStatus = "present";
  if (opts.autoHalfDay !== false) {
    if (work >= fullH * 60) status = "present";
    else if (work >= halfH * 60) status = "half_day";
    else status = "absent";
  }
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
  late_count: number;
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
}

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
      if ((rec.late_minutes ?? 0) > 0) s.late_count++;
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
  s.payable_days = s.present + s.half_days * 0.5 + s.paid_leave + s.holidays + s.week_offs;
  s.lop_days = s.absent + s.half_days * 0.5 + s.unpaid_leave;
  return s;
}

/** Number of leave days between two dates excluding weekly offs and holidays. */
export function countLeaveDays(from: string, to: string, weeklyOffs: number[], holidays: Set<string>, halfDay = false): number {
  if (to < from) return 0;
  if (halfDay) return 0.5;
  return eachDay(from, to).filter((d) => !weeklyOffs.includes(weekday(d)) && !holidays.has(d)).length;
}
