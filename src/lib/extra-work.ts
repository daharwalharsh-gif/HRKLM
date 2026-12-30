/**
 * Extra working: time worked after the shift ends.
 *   Shift 09:00–17:30, punch out 18:00 → 30 minutes extra that day.
 * Only full (present) days count. The amount is at the employee's own pay:
 *   monthly gross ÷ the salary sheet's days in the month ÷ the shift's working minutes per day × extra minutes.
 */
import type { Attendance, Shift } from "@/data/types";
import { addDays } from "./format";

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

type ShiftTimes = Pick<Shift, "start_time" | "end_time" | "break_minutes">;

/** A shift that ends at or before it starts runs past midnight. */
const crossesMidnight = (s: ShiftTimes) => toMin(s.end_time) <= toMin(s.start_time);

/** Working minutes of one shift day (span less the break). 09:00–17:30 with a 30 min break = 480. */
export function shiftWorkMinutes(s: ShiftTimes): number {
  let span = toMin(s.end_time) - toMin(s.start_time);
  if (span <= 0) span += 24 * 60;
  return Math.max(1, span - (Number(s.break_minutes) || 0));
}

/** When the shift of that date ends (local time). */
export function shiftEndAt(date: string, s: ShiftTimes): Date {
  return new Date(`${crossesMidnight(s) ? addDays(date, 1) : date}T${s.end_time.slice(0, 5)}:00`);
}

/** Minutes punched out after the shift's end on a present day (0 when none). */
export function extraMinutes(rec: Pick<Attendance, "date" | "check_out" | "status">, s: ShiftTimes | null | undefined): number {
  if (!s?.start_time || !s.end_time || !rec.check_out || rec.status !== "present") return 0;
  const out = new Date(rec.check_out).getTime();
  if (isNaN(out)) return 0;
  const m = Math.floor((out - shiftEndAt(rec.date, s).getTime()) / 60000);
  return m > 0 ? m : 0;
}

/** Pay for extra minutes at the employee's own rate (whole rupees; 0 without a monthly salary). */
export function extraPay(minutes: number, gross: number, divisorDays: number, shiftMinutes: number): number {
  if (!(minutes > 0) || !(gross > 0) || !(divisorDays > 0) || !(shiftMinutes > 0)) return 0;
  return Math.round((minutes * gross) / divisorDays / shiftMinutes);
}

/** Rate for one hour of extra work. */
export const hourlyRate = (gross: number, divisorDays: number, shiftMinutes: number) =>
  gross > 0 && divisorDays > 0 && shiftMinutes > 0 ? (gross / divisorDays / shiftMinutes) * 60 : 0;

/** 90 → "1:30". */
export const hhmm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
