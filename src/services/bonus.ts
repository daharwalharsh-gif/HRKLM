/**
 * BONUS – the company's statutory bonus sheet ("Bonus Sheet 2026-27 Payable") inside the HRMS.
 *
 * One bonus_register row per employee and financial year keeps what HR typed or imported:
 * month paid days, advance due, amount already paid and any wage typed instead of the class rate.
 * A month without stored days takes the paid days of that month's payroll (salary sheet).
 * The employee's class (Skilled / Semi-skilled / Unskilled) is the employee's skill level.
 */
import { db, f, DataError } from "@/data";
import type { BonusClass, BonusRegister, BonusRules, Company, Employee, Payslip, SkillLevel } from "@/data/types";
import { type BonusImportParse } from "@/lib/bonus-import";
import { bonusClassOf, bonusDivisor, fyMonths } from "@/lib/bonus";
import { bonusRules } from "@/lib/constants";
import { workingDaysInMonth } from "@/lib/salary-sheet";
import { logAudit } from "./audit";
import type { Actor } from "./common";
import { matchCards } from "./el";

/** Where a month's paid days come from. */
export type BonusDaySource = "register" | "payroll" | "draft" | "none";

export interface BonusEntry {
  employee: Employee;
  reg: BonusRegister | null;
  cls: BonusClass | null;
  /** Paid days by "YYYY-MM" before any unsaved edit. */
  days: Record<string, number>;
  source: Record<string, BonusDaySource>;
  /** Paid days of that month's payroll (to show next to a stored value). */
  payroll: Record<string, number>;
}

export interface LoadedBonus {
  fy: number;
  months: string[];
  rules: BonusRules;
  weeklyOffs: number[];
  divisors: Record<string, number>;
  rows: BonusEntry[];
}

export const fyLabel = (fy: number) => `${fy}-${String(fy + 1).slice(2)}`;

/** The financial year (April start) a date falls in. */
export const fyOf = (iso: string) => Number(iso.slice(0, 4)) - (Number(iso.slice(5, 7)) < 4 ? 1 : 0);

export async function loadBonus(company: Company, fy: number): Promise<LoadedBonus> {
  const rules = bonusRules(company.settings);
  const weeklyOffs = company.settings.weekly_offs?.length ? company.settings.weekly_offs : [0];
  const months = fyMonths(fy);
  const start = `${months[0]}-01`;
  const end = `${fy + 1}-03-31`;
  const [emps, regs, slips] = await Promise.all([
    db.list("employees", { filters: [f.lte("date_of_joining", end)], order: [{ col: "employee_code" }] }),
    db.list("bonus_register", { filters: [f.eq("fy_start", fy)] }),
    db.list("payslips", { filters: [f.gte("month", start), f.lte("month", end)] }),
  ]);
  const regBy = new Map(regs.rows.map((r) => [r.employee_id, r]));
  const slipBy = slipDays(slips.rows);
  const people = emps.rows.filter((e) => regBy.has(e.id) || !e.date_of_exit || e.date_of_exit >= start);
  const rows: BonusEntry[] = people.map((e) => entryFor(e, regBy.get(e.id) ?? null, slipBy, months));
  const divisors = Object.fromEntries(months.map((ym) => [ym, bonusDivisor(rules, ym, weeklyOffs)]));
  return { fy, months, rules, weeklyOffs, divisors, rows };
}

/** One employee's row of the Bonus sheet (same sources as loadBonus). */
export async function loadBonusEntry(company: Company, fy: number, employee: Employee) {
  const rules = bonusRules(company.settings);
  const weeklyOffs = company.settings.weekly_offs?.length ? company.settings.weekly_offs : [0];
  const months = fyMonths(fy);
  const [regs, slips] = await Promise.all([
    db.list("bonus_register", { filters: [f.eq("fy_start", fy), f.eq("employee_id", employee.id)] }),
    db.list("payslips", { filters: [f.eq("employee_id", employee.id), f.gte("month", `${months[0]}-01`), f.lte("month", `${fy + 1}-03-31`)] }),
  ]);
  return { fy, months, rules, weeklyOffs, entry: entryFor(employee, regs.rows[0] ?? null, slipDays(slips.rows), months) };
}

/** Paid days of each payslip by "employee|YYYY-MM". */
function slipDays(slips: Payslip[]) {
  const by = new Map<string, { days: number; final: boolean }>();
  for (const s of slips) {
    const final = s.status === "approved" || s.status === "paid";
    const days = s.calc ? (s.calc.error ? 0 : Number(s.calc.paid_days) || 0) : Number(s.payable_days) || 0;
    by.set(`${s.employee_id}|${s.month.slice(0, 7)}`, { days, final });
  }
  return by;
}

/** A month's days: typed or imported in the register first, else that month's payroll. */
function entryFor(e: Employee, reg: BonusRegister | null, slipBy: Map<string, { days: number; final: boolean }>, months: string[]): BonusEntry {
  const days: Record<string, number> = {};
  const source: Record<string, BonusDaySource> = {};
  const payroll: Record<string, number> = {};
  for (const ym of months) {
    const slip = slipBy.get(`${e.id}|${ym}`);
    if (slip) payroll[ym] = slip.days;
    if (reg && reg.days && ym in reg.days) {
      days[ym] = Number(reg.days[ym]) || 0;
      source[ym] = "register";
    } else if (slip) {
      days[ym] = slip.days;
      source[ym] = slip.final ? "payroll" : "draft";
    } else {
      days[ym] = 0;
      source[ym] = "none";
    }
  }
  return { employee: e, reg, cls: bonusClassOf(e.skill_level), days, source, payroll };
}

/* ------------------------------------------------------------------ */
/* Saving what HR typed                                                */
/* ------------------------------------------------------------------ */

export interface BonusPatch {
  /** A number stores the month; null returns it to the payroll's paid days. */
  days?: Record<string, number | null>;
  advance_due?: number;
  paid?: number;
  first_rate?: number | null;
  revised_rate?: number | null;
  remarks?: string | null;
}

function checkPatch(p: BonusPatch) {
  for (const [ym, d] of Object.entries(p.days ?? {})) {
    if (d == null) continue;
    if (!Number.isFinite(d) || d < 0 || d > 31) throw new DataError(`Paid days for ${ym} must be between 0 and 31.`);
  }
  for (const [k, v] of [["Advance due", p.advance_due], ["Paid", p.paid], ["1st wages", p.first_rate], ["2nd wages", p.revised_rate]] as const) {
    if (v != null && (!Number.isFinite(v) || v < 0)) throw new DataError(`${k} cannot be negative.`);
  }
}

const rowFrom = (employee_id: string, fy: number, reg: BonusRegister | null, p: BonusPatch): Partial<BonusRegister> => {
  const days: Record<string, number> = { ...(reg?.days ?? {}) };
  for (const [ym, d] of Object.entries(p.days ?? {})) {
    if (d == null) delete days[ym];
    else days[ym] = d;
  }
  return {
    employee_id,
    fy_start: fy,
    days,
    advance_due: p.advance_due ?? reg?.advance_due ?? 0,
    paid: p.paid ?? reg?.paid ?? 0,
    first_rate: p.first_rate !== undefined ? p.first_rate || null : reg?.first_rate ?? null,
    revised_rate: p.revised_rate !== undefined ? p.revised_rate || null : reg?.revised_rate ?? null,
    remarks: p.remarks !== undefined ? p.remarks?.trim() || null : reg?.remarks ?? null,
  };
};

export async function saveBonus(fy: number, changes: { employee_id: string; patch: BonusPatch }[]) {
  if (!changes.length) return 0;
  changes.forEach((c) => checkPatch(c.patch));
  const { rows: existing } = await db.list("bonus_register", { filters: [f.eq("fy_start", fy), f.in("employee_id", changes.map((c) => c.employee_id))] });
  const regBy = new Map(existing.map((r) => [r.employee_id, r]));
  const rows = changes.map((c) => rowFrom(c.employee_id, fy, regBy.get(c.employee_id) ?? null, c.patch));
  for (let i = 0; i < rows.length; i += 200) await db.upsert("bonus_register", rows.slice(i, i + 200), "employee_id,fy_start");
  await logAudit("update", "bonus_register", null, null, `Bonus ${fyLabel(fy)}: ${rows.length} employee(s) updated`);
  return rows.length;
}

/** The employee's class for bonus = skill level (a highly-skilled employee stays highly skilled when set to Skilled). */
export async function setBonusClass(employee: Employee, cls: BonusClass) {
  if (bonusClassOf(employee.skill_level) === cls) return employee;
  const skill: SkillLevel = cls;
  const row = await db.update("employees", employee.id, { skill_level: skill });
  await logAudit("update", "employees", employee.id, employee.id, `Bonus class set to ${cls.replace("_", "-")}`);
  return row;
}

/* ------------------------------------------------------------------ */
/* Import from the bonus sheet                                         */
/* ------------------------------------------------------------------ */

export interface BonusImportOptions {
  /** Months whose paid days are stored ("YYYY-MM"). */
  months: string[];
  /** Advance due, already paid, typed wages and remarks. */
  amounts: boolean;
  /** Set each employee's skill level from EMP TYPE where the class differs. */
  classes: boolean;
  /** Keep the sheet's month day counts where they differ from the calendar. */
  divisors: boolean;
}

/** Months where the sheet divides by a different number of days than the calendar (days − weekly offs). */
export function divisorDifferences(parsed: BonusImportParse, weeklyOffs: number[] = [0]) {
  return Object.entries(parsed.divisors)
    .map(([ym, sheet]) => ({ ym, sheet, calendar: workingDaysInMonth(`${ym}-01`, weeklyOffs) }))
    .filter((d) => d.sheet !== d.calendar);
}

export async function importBonus(actor: Actor, parsed: BonusImportParse, opts: BonusImportOptions, onProgress?: (done: number, total: number) => void) {
  if (parsed.errors.length) throw new DataError(parsed.errors[0]);
  if (parsed.fy_start == null) throw new DataError("The sheet's financial year could not be detected.");
  const fy = parsed.fy_start;
  const { rows: emps } = await db.list("employees");
  const match = matchCards(parsed, actor.company, emps);
  const empBy = new Map(emps.map((e) => [e.id, e]));
  const { rows: existing } = await db.list("bonus_register", { filters: [f.eq("fy_start", fy)] });
  const regBy = new Map(existing.map((r) => [r.employee_id, r]));
  const months = new Set(opts.months);

  const rows: Partial<BonusRegister>[] = [];
  const classChanges: { employee: Employee; cls: BonusClass }[] = [];
  for (const m of match.matched) {
    const r = parsed.rows[m.index];
    const days: Record<string, number> = {};
    for (const [ym, d] of Object.entries(r.days)) if (months.has(ym)) days[ym] = d;
    const patch: BonusPatch = { days };
    if (opts.amounts) Object.assign(patch, { advance_due: r.advance_due, paid: r.paid, first_rate: r.first_rate, revised_rate: r.revised_rate, remarks: r.remarks });
    rows.push(rowFrom(m.employee_id, fy, regBy.get(m.employee_id) ?? null, patch));
    const e = empBy.get(m.employee_id)!;
    if (opts.classes && r.cls && bonusClassOf(e.skill_level) !== r.cls) classChanges.push({ employee: e, cls: r.cls });
  }
  const total = rows.length + classChanges.length;
  let done = 0;
  for (let i = 0; i < rows.length; i += 200) {
    await db.upsert("bonus_register", rows.slice(i, i + 200), "employee_id,fy_start");
    done += Math.min(200, rows.length - i);
    onProgress?.(done, total);
  }
  for (const c of classChanges) {
    await db.update("employees", c.employee.id, { skill_level: c.cls });
    onProgress?.(++done, total);
  }
  let divisors = 0;
  if (opts.divisors) {
    const diff = divisorDifferences(parsed, actor.company.settings.weekly_offs);
    if (diff.length) {
      const s = actor.company.settings;
      const current = bonusRules(s);
      const next = { ...current.divisors };
      for (const d of diff) next[d.ym] = d.sheet;
      await db.update("companies", actor.company.id, { settings: { ...s, bonus: { ...(s.bonus ?? {}), divisors: next } } });
      divisors = diff.length;
    }
  }
  await logAudit(
    "import",
    "bonus_register",
    null,
    null,
    `Bonus ${fyLabel(fy)} imported: ${match.matched.length} employee(s), ${opts.months.length} month(s)${opts.amounts ? ", advance / paid / wages" : ""}; ${classChanges.length} class change(s); ${match.unmatched.length} card(s) not matched`,
  );
  return { fy, matched: match.matched.length, unmatched: match.unmatched, classChanges: classChanges.length, divisors };
}
