/**
 * OnTime (the biometric attendance software, on SQL Server) → HRMS attendance.
 *
 * OnTime keeps one row a day per employee in FinalDay_Attendance. Its work_status and the two
 * halves (I_Half, II_Half) are DAYSTATUS codes from emp_common_master; In_Time / Out_Time are the
 * punches (00:00 = no punch, In = Out = a single punch).
 *
 * The OnTime sync (tools/ontime-sync) turns each day into an HRMS mark with these rules, and only
 * writes days the HRMS has no record for, or records it wrote itself: attendance imported from
 * Excel, typed by HR, or made by leave is never overwritten.
 */
import type { AttendanceStatus } from "@/data/types";

export const ONTIME = {
  WEEK_OFF_1: 1001,
  WEEK_OFF_2: 1002,
  HOLIDAY: 1003,
  ABSENT: 1004,
  PRESENT: 1005,
  ON_DUTY: 1006,
  NOT_APPLICABLE: 1007,
} as const;

/** One FinalDay_Attendance row, as the sync reads it. */
export interface OnTimeDay {
  /** employees.employee_code */
  code: string;
  /** YYYY-MM-DD */
  date: string;
  /** work_status */
  status: number;
  /** I_Half / II_Half */
  firstHalf: number;
  secondHalf: number;
  /** HH:mm; null when there is no punch. A single punch comes as `in` only. */
  in: string | null;
  out: string | null;
}

export interface OnTimeMark {
  status: AttendanceStatus;
  check_in: string | null;
  check_out: string | null;
  remarks: string | null;
}

export const ON_DUTY_REMARK = "On duty (OD)";

/** A lone punch from this time on is taken as the out-punch (the in-punch was missed). */
export const SINGLE_PUNCH_OUT_FROM = "13:00";

/**
 * The HRMS mark for an OnTime day, or null when there is nothing to write: week offs and holidays
 * without punches (the HRMS calendar has them) and days OnTime calls not applicable.
 */
export function markFromOnTime(d: OnTimeDay): OnTimeMark | null {
  let check_in = d.in || null;
  let check_out = d.out || null;
  if (check_in && !check_out && check_in >= SINGLE_PUNCH_OUT_FROM) {
    check_out = check_in;
    check_in = null;
  }
  const punched = !!(check_in || check_out);
  const halves = [d.firstHalf, d.secondHalf];
  const halfDay = halves.includes(ONTIME.PRESENT) && halves.includes(ONTIME.ABSENT);
  const mark = (status: AttendanceStatus, remarks: string | null = null): OnTimeMark => ({ status, check_in, check_out, remarks });

  switch (d.status) {
    case ONTIME.PRESENT:
      return mark(halfDay ? "half_day" : "present");
    case ONTIME.ON_DUTY:
      return mark("present", ON_DUTY_REMARK);
    case ONTIME.ABSENT:
      return mark(halfDay ? "half_day" : "absent");
    case ONTIME.WEEK_OFF_1:
    case ONTIME.WEEK_OFF_2:
    case ONTIME.HOLIDAY:
      // Worked on an off day: present; otherwise the HRMS calendar decides.
      return punched ? mark(halfDay ? "half_day" : "present") : null;
    default:
      return null;
  }
}

/** What the HRMS holds for the day, with times as HH:mm (local). */
export interface HrmsDay {
  status: AttendanceStatus;
  source: string;
  check_in: string | null;
  check_out: string | null;
  remarks: string | null;
  is_locked: boolean;
}

export type SyncDecision = "new" | "update" | "unchanged" | "kept" | "locked";

/** The half-day punch rule's own remark (see services/attendance.ts): such a day was written as present. */
const RULE_REMARK = /^Half day \(punch-(in|out) \d\d:\d\d\)$/;

/**
 * Whether the sync writes this day. Only records the sync made itself ("biometric") are updated:
 * anything imported, typed by HR or made by leave is kept as it is.
 */
export function decide(mark: OnTimeMark, existing: HrmsDay | undefined): SyncDecision {
  if (!existing) return "new";
  if (existing.is_locked) return "locked";
  if (existing.source !== "biometric") return "kept";
  const ruleMade = existing.status === "half_day" && RULE_REMARK.test(existing.remarks ?? "");
  const status = ruleMade ? "present" : existing.status;
  const remarks = ruleMade ? null : existing.remarks ?? null;
  const same = status === mark.status && remarks === mark.remarks && (existing.check_in ?? null) === mark.check_in && (existing.check_out ?? null) === mark.check_out;
  return same ? "unchanged" : "update";
}

/**
 * The days to sync for a backup taken on `backupDate`: the whole current month, and the previous
 * month too during the first 10 days (late corrections in OnTime), never before `syncFrom`.
 */
export function syncWindow(backupDate: string, syncFrom: string | null): { from: string; to: string } {
  const [y, m, d] = backupDate.split("-").map(Number);
  const start = d <= 10 ? new Date(Date.UTC(y, m - 2, 1)) : new Date(Date.UTC(y, m - 1, 1));
  const from = start.toISOString().slice(0, 10);
  return { from: syncFrom && syncFrom > from ? syncFrom : from, to: backupDate };
}
