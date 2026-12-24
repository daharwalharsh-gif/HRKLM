/**
 * Earned-leave (EL) register maths. Mirrors the company's leave sheet column for column:
 *
 *   Paid Day            = WD + USED EL + USED CL                 (per month)
 *   TWD                 = Σ WD
 *   EL EARN             = TWD < 20 ? 0 : ROUND(TWD / 20, 0)      (Excel ROUND = half away from zero)
 *   ENJOYED EL          = Σ USED EL
 *   EL Bal from opening = Opening EL − ENJOYED EL                (opening may be negative)
 *   BAL EL              = EL Bal from opening + EL EARN
 *   Comp 240 days       = DOJ + 239
 *   BAL CL              = CL quota − Σ USED CL                   ("Left" for people who have left)
 *                         The sheet types BAL CL in by hand (Jan–Apr have no USED CL column), so an
 *                         imported register keeps the difference as a CL adjustment (cl_adjust).
 *
 * EL encashment (the sheet's second tab): Excess = Opening EL − HOLD (30); Amount = Gross × Excess / 26.
 * The 20 / 20 / 30 / 26 / 7 constants come from the company's leave policy (settings.leave_policy).
 *
 * Everything here is pure so the register, the employee card and the tests share one implementation.
 */
import type { AttendanceStatus, LeavePolicy } from "@/data/types";
import { countLeaveDays } from "./attendance";
import { addDays, monthEnd, weekday } from "./format";

export type ElSource = "import" | "manual" | "computed";

export interface ElMonth {
  /** 1-12 */
  month: number;
  worked_days: number;
  used_el: number;
  used_cl: number;
  /** Paid days as recorded in an imported sheet when it differs from WD + EL + CL; otherwise null. */
  paid_days: number | null;
  /** computed = from attendance + approved leave; import/manual = a stored leave_register row. */
  source: ElSource;
  /** The leave_register row behind a stored month. */
  register_id: string | null;
  /** The month has not started yet (as of the register date). */
  future: boolean;
}

export interface ElRowInput {
  opening: number;
  months: ElMonth[];
  date_of_joining: string | null;
  /** Employee has left: the sheet shows "Left" instead of a CL balance. */
  left?: boolean;
  /** Register date (normally today) for the 240-day eligibility flag. */
  asOf: string;
  /** Added to the CL quota: CL used outside the monthly columns (stored as the CL balance's carried_forward). */
  cl_adjust?: number;
}

export interface ElRow {
  opening: number;
  months: ElMonth[];
  /** Total worked days. */
  twd: number;
  /** EL used in the year. */
  enjoyed: number;
  cl_used: number;
  paid_total: number;
  bal_from_opening: number;
  earned: number;
  balance: number;
  /** DOJ + 239 days. */
  completes_240: string | null;
  /** The 240-day date has been reached by asOf. */
  eligible_240: boolean;
  /** null when the employee has left. */
  cl_balance: number | null;
  cl_adjust: number;
  left: boolean;
}

export const MONTH_LABELS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

/** Keep sums of half days free of floating-point dust. */
export const fix = (n: number) => Math.round(n * 100) / 100;

/** Excel ROUND(x, 0): halves round away from zero (Math.round rounds −2.5 to −2). */
export function roundHalfAwayFromZero(x: number): number {
  const r = Math.round(Math.abs(x) + 1e-9);
  return x < 0 ? -r : r;
}

/** EL earned for a year's total worked days. */
export function earnedEl(twd: number, p: LeavePolicy): number {
  if (twd < p.el_min_days) return 0;
  return roundHalfAwayFromZero(twd / p.el_days_per_earned);
}

/** Paid days for one month: as recorded, else WD + USED EL + USED CL. */
export function paidDays(m: Pick<ElMonth, "worked_days" | "used_el" | "used_cl" | "paid_days">): number {
  return m.paid_days ?? fix(m.worked_days + m.used_el + m.used_cl);
}

/** "Completes 240 days" = date of joining + 239 days (the joining day counts as day 1). */
export function completes240(doj: string | null | undefined): string | null {
  return doj ? addDays(doj, 239) : null;
}

export function emptyMonth(month: number, future = false): ElMonth {
  return { month, worked_days: 0, used_el: 0, used_cl: 0, paid_days: null, source: "computed", register_id: null, future };
}

export function computeElRow(input: ElRowInput, p: LeavePolicy): ElRow {
  const months = input.months;
  const twd = fix(months.reduce((a, m) => a + m.worked_days, 0));
  const enjoyed = fix(months.reduce((a, m) => a + m.used_el, 0));
  const cl_used = fix(months.reduce((a, m) => a + m.used_cl, 0));
  const paid_total = fix(months.reduce((a, m) => a + paidDays(m), 0));
  const opening = fix(input.opening || 0);
  const bal_from_opening = fix(opening - enjoyed);
  const earned = earnedEl(twd, p);
  const c240 = completes240(input.date_of_joining);
  const left = !!input.left;
  const cl_adjust = fix(input.cl_adjust || 0);
  return {
    opening,
    months,
    twd,
    enjoyed,
    cl_used,
    paid_total,
    bal_from_opening,
    earned,
    balance: fix(bal_from_opening + earned),
    completes_240: c240,
    eligible_240: !!c240 && c240 <= input.asOf,
    cl_balance: left ? null : fix(p.cl_per_year + cl_adjust - cl_used),
    cl_adjust,
    left,
  };
}

export interface ElTotals {
  opening: number;
  twd: number;
  enjoyed: number;
  earned: number;
  balance: number;
  cl_used: number;
  negative: number;
}

/** Compute every row of a register plus its column totals. */
export function computeElRegister<T extends ElRowInput>(inputs: T[], p: LeavePolicy): { rows: (T & { el: ElRow })[]; totals: ElTotals } {
  const rows = inputs.map((i) => ({ ...i, el: computeElRow(i, p) }));
  const sum = (k: keyof Omit<ElTotals, "negative">) => fix(rows.reduce((a, r) => a + (r.el[k] as number), 0));
  return {
    rows,
    totals: { opening: sum("opening"), twd: sum("twd"), enjoyed: sum("enjoyed"), earned: sum("earned"), balance: sum("balance"), cl_used: sum("cl_used"), negative: rows.filter((r) => r.el.balance < 0).length },
  };
}

/* ------------------------------------------------------------------ */
/* Encashment                                                          */
/* ------------------------------------------------------------------ */

export interface Encashment {
  opening: number;
  hold: number;
  excess: number;
  /** null when the salary is not visible / not known. */
  amount: number | null;
}

/** Excess = Opening EL − hold limit (only when positive); Amount = gross × excess / divisor. */
export function encashment(opening: number, monthlyGross: number | null | undefined, p: LeavePolicy): Encashment {
  const excess = Math.max(0, fix(opening - p.el_hold_limit));
  const amount = monthlyGross == null ? null : Math.round(((monthlyGross * excess) / p.el_encash_divisor) * 100) / 100;
  return { opening: fix(opening), hold: p.el_hold_limit, excess, amount };
}

/* ------------------------------------------------------------------ */
/* Monthly figures from attendance + approved leave                    */
/* ------------------------------------------------------------------ */

export interface StoredMonth {
  id: string;
  month: number;
  worked_days: number;
  used_el: number;
  used_cl: number;
  paid_days: number | null;
  source: "import" | "manual";
}

export interface MergeInput {
  year: number;
  /** Count nothing after this date (today). */
  asOf: string;
  /** leave_register rows of this employee and year: they win over computed figures. */
  register: StoredMonth[];
  attendance: { date: string; status: AttendanceStatus }[];
  /** Approved leave of this employee; `code` is the leave type code. */
  leaves: { from_date: string; to_date: string; half_day: boolean; code: string }[];
  weeklyOffs: number[];
  holidays: Set<string>;
  /** settings.attendance.unmarked_as === "present": past unmarked working days count as worked. */
  unmarkedAsPresent?: boolean;
  dateOfJoining?: string | null;
  dateOfExit?: string | null;
  elCode?: string;
  clCode?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Leave days of [from,to] that fall inside [start,end] (working days only; half day = 0.5). */
export function leaveDaysIn(l: Pick<MergeInput["leaves"][number], "from_date" | "to_date" | "half_day">, start: string, end: string, weeklyOffs: number[], holidays: Set<string>): number {
  const a = l.from_date > start ? l.from_date : start;
  const b = l.to_date < end ? l.to_date : end;
  if (b < a) return 0;
  if (l.half_day) return l.from_date >= start && l.from_date <= end ? 0.5 : 0;
  return countLeaveDays(a, b, weeklyOffs, holidays);
}

/**
 * The twelve months of one employee's register. A month with a stored leave_register row uses
 * those figures; any other month is computed: WD from attendance (present = 1, half day = 0.5),
 * USED EL / USED CL from approved leave on working days. Nothing after `asOf` is counted.
 */
export function mergeMonths(i: MergeInput): ElMonth[] {
  const el = i.elCode ?? "EL";
  const cl = i.clCode ?? "CL";
  const byMonth = new Map(i.register.map((r) => [r.month, r]));
  const out: ElMonth[] = [];
  for (let m = 1; m <= 12; m++) {
    const start = `${i.year}-${pad(m)}-01`;
    const stored = byMonth.get(m);
    if (stored) {
      out.push({
        month: m,
        worked_days: Number(stored.worked_days) || 0,
        used_el: Number(stored.used_el) || 0,
        used_cl: Number(stored.used_cl) || 0,
        paid_days: stored.paid_days == null ? null : Number(stored.paid_days),
        source: stored.source,
        register_id: stored.id,
        future: start > i.asOf,
      });
      continue;
    }
    if (start > i.asOf) {
      out.push(emptyMonth(m, true));
      continue;
    }
    const mEnd = monthEnd(start);
    const end = mEnd < i.asOf ? mEnd : i.asOf;
    let wd = 0;
    const marked = new Set<string>();
    for (const a of i.attendance) {
      if (a.date < start || a.date > end) continue;
      marked.add(a.date);
      if (a.status === "present") wd += 1;
      else if (a.status === "half_day") wd += 0.5;
    }
    if (i.unmarkedAsPresent) {
      const from = i.dateOfJoining && i.dateOfJoining > start ? i.dateOfJoining : start;
      const to = i.dateOfExit && i.dateOfExit < end ? i.dateOfExit : end;
      // Unmarked past working days count as worked unless an approved leave covers them.
      const onLeave = new Set<string>();
      for (const l of i.leaves) for (let d = l.from_date; d <= l.to_date; d = addDays(d, 1)) onLeave.add(d);
      if (from <= to) {
        for (let d = from; d <= to && d < i.asOf; d = addDays(d, 1)) {
          if (marked.has(d) || onLeave.has(d) || i.holidays.has(d)) continue;
          if (i.weeklyOffs.includes(weekday(d))) continue;
          wd += 1;
        }
      }
    }
    let usedEl = 0;
    let usedCl = 0;
    for (const l of i.leaves) {
      if (l.code !== el && l.code !== cl) continue;
      const n = leaveDaysIn(l, start, end, i.weeklyOffs, i.holidays);
      if (l.code === el) usedEl += n;
      else usedCl += n;
    }
    out.push({ month: m, worked_days: fix(wd), used_el: fix(usedEl), used_cl: fix(usedCl), paid_days: null, source: "computed", register_id: null, future: false });
  }
  return out;
}
