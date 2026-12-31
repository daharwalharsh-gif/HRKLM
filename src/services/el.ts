/**
 * EL REGISTER – the company's earned-leave sheet inside the HRMS.
 *
 * Monthly figures (WD / USED EL / USED CL) come from a stored leave_register row when one exists
 * (imported from the sheet or overridden by HR), otherwise from attendance and approved leave.
 * The year's opening EL is the EL leave balance's carried_forward (may be negative).
 * syncBalances() writes the register's results back to leave_balances so leave applications,
 * the employee's balance cards and the next year's carry-forward all agree with the register.
 */
import { db, f, DataError } from "@/data";
import type { Company, Employee, LeaveBalance, LeavePolicy, LeaveRegister, LeaveType } from "@/data/types";
import { weeklyOffsFor } from "@/lib/attendance";
import { ACTIVE_STATUSES, CL_CODE, EL_CODE, leavePolicy } from "@/lib/constants";
import { computeElRegister, encashment, fix, leaveDaysIn, mergeMonths, type ElRow, type ElTotals } from "@/lib/el";
import type { ElImportParse } from "@/lib/el-import";
import { sheetClAdjust } from "@/lib/el-import";
import { addDays, todayISO } from "@/lib/format";
import { formatEmployeeCode } from "@/lib/import-map";
import { logAudit } from "./audit";
import type { Actor } from "./common";

export interface RegisterFilters {
  departmentId?: string;
  employeeIds?: string[];
  /** Opening EL by employee id, used when the year has no stored balance (e.g. last year's register balance). */
  openings?: Record<string, number>;
}

export interface RegisterEntry {
  employee: Employee;
  opening: number;
  /** Where the opening EL came from. */
  openingFrom: "balance" | "previous_year" | "none";
  /** EL days already encashed this year (removed from the opening). */
  encashed: number;
  el: ElRow;
  elBalance: LeaveBalance | null;
  clBalance: LeaveBalance | null;
}

export interface LoadedRegister {
  year: number;
  asOf: string;
  policy: LeavePolicy;
  elType: LeaveType | null;
  clType: LeaveType | null;
  rows: RegisterEntry[];
  totals: ElTotals;
}

const isLeft = (e: Employee, asOf: string) => !(ACTIVE_STATUSES as readonly string[]).includes(e.status) || (!!e.date_of_exit && e.date_of_exit <= asOf);

/** The register date for a year: today for the current year, 31 Dec for past years. */
export function registerAsOf(year: number, today = todayISO()): string {
  const end = `${year}-12-31`;
  return end < today ? end : today;
}

async function leaveTypesByCode() {
  const { rows } = await db.list("leave_types");
  return { el: rows.find((t) => t.code === EL_CODE) ?? null, cl: rows.find((t) => t.code === CL_CODE) ?? null };
}

export async function loadRegister(company: Company, year: number, filters: RegisterFilters = {}): Promise<LoadedRegister> {
  const policy = leavePolicy(company.settings);
  const asOf = registerAsOf(year);
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const types = await leaveTypesByCode();

  const empFilters = [f.lte("date_of_joining", end)];
  if (filters.departmentId) empFilters.push(f.eq("department_id", filters.departmentId));
  if (filters.employeeIds?.length) empFilters.push(f.in("id", filters.employeeIds));
  const scoped = filters.employeeIds?.length ? [f.in("employee_id", filters.employeeIds)] : [];

  const [emps, register, balances, prevBalances, leaves, holidays, shifts, leaveTypes] = await Promise.all([
    db.list("employees", { filters: empFilters, order: [{ col: "employee_code" }] }),
    db.list("leave_register", { filters: [f.eq("year", year), ...scoped] }),
    db.list("leave_balances", { filters: [f.eq("year", year), ...scoped] }),
    db.list("leave_balances", { filters: [f.eq("year", year - 1), ...scoped, ...(types.el ? [f.eq("leave_type_id", types.el.id)] : [])] }),
    db.list("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", start), ...scoped] }),
    db.list("holidays", { filters: [f.gte("date", start), f.lte("date", end)] }),
    db.list("shifts"),
    db.list("leave_types"),
  ]);

  // People in the register: employed at some point in the year, or with stored months.
  const withRows = new Set(register.rows.map((r) => r.employee_id));
  const people = emps.rows.filter((e) => withRows.has(e.id) || !e.date_of_exit || e.date_of_exit >= start);
  const ids = new Set(people.map((e) => e.id));

  // Attendance is only needed for months some employee has no stored row for.
  const stored = new Map<string, Set<number>>();
  for (const r of register.rows) {
    if (!stored.has(r.employee_id)) stored.set(r.employee_id, new Set());
    stored.get(r.employee_id)!.add(r.month);
  }
  const needed: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const ms = `${year}-${String(m).padStart(2, "0")}-01`;
    if (ms > asOf) break;
    if (people.some((e) => !stored.get(e.id)?.has(m))) needed.push(m);
  }
  const attendance = needed.length
    ? (
        await db.list("attendance", {
          filters: [
            f.gte("date", `${year}-${String(needed[0]).padStart(2, "0")}-01`),
            f.lte("date", asOf),
            f.in("status", ["present", "half_day"]),
            ...scoped,
          ],
        })
      ).rows
    : [];

  const group = <T extends { employee_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) if (ids.has(r.employee_id)) (m.get(r.employee_id) ?? m.set(r.employee_id, []).get(r.employee_id)!).push(r);
    return m;
  };
  const regBy = group(register.rows);
  const attBy = group(attendance);
  const leaveBy = group(leaves.rows);
  const codeOf = new Map(leaveTypes.rows.map((t) => [t.id, t.code]));
  const holidaySet = new Set(holidays.rows.map((h) => h.date));
  const shiftById = new Map(shifts.rows.map((s) => [s.id, s]));
  const balBy = new Map(balances.rows.map((b) => [`${b.employee_id}|${b.leave_type_id}`, b]));
  const prevBy = new Map(prevBalances.rows.map((b) => [b.employee_id, b]));
  const unmarkedAsPresent = company.settings.attendance?.unmarked_as === "present";

  const inputs = people.map((e) => {
    const elBalance = types.el ? balBy.get(`${e.id}|${types.el.id}`) ?? null : null;
    const clBalance = types.cl ? balBy.get(`${e.id}|${types.cl.id}`) ?? null : null;
    const prev = prevBy.get(e.id);
    const given = filters.openings?.[e.id];
    const opening = elBalance ? Number(elBalance.carried_forward) || 0 : given != null ? fix(given) : prev ? fix(prev.allocated + prev.carried_forward - prev.used) : 0;
    const months = mergeMonths({
      year,
      asOf,
      register: (regBy.get(e.id) ?? []).map((r) => ({ ...r })),
      attendance: attBy.get(e.id) ?? [],
      leaves: (leaveBy.get(e.id) ?? []).map((l) => ({ from_date: l.from_date, to_date: l.to_date, half_day: l.half_day, code: codeOf.get(l.leave_type_id) ?? "" })),
      weeklyOffs: weeklyOffsFor(e.shift_id ? shiftById.get(e.shift_id) : null, company.settings),
      holidays: holidaySet,
      unmarkedAsPresent,
      dateOfJoining: e.date_of_joining,
      dateOfExit: e.date_of_exit,
    });
    return {
      employee: e,
      opening,
      openingFrom: (elBalance ? "balance" : given != null || prev ? "previous_year" : "none") as RegisterEntry["openingFrom"],
      encashed: Number(elBalance?.encashed ?? 0) || 0,
      elBalance,
      clBalance,
      months,
      date_of_joining: e.date_of_joining,
      left: isLeft(e, asOf),
      asOf,
      cl_adjust: clBalance ? Number(clBalance.carried_forward) || 0 : 0,
    };
  });
  const { rows, totals } = computeElRegister(inputs, policy);
  return {
    year,
    asOf,
    policy,
    elType: types.el,
    clType: types.cl,
    totals,
    rows: rows.map((r) => ({ employee: r.employee, opening: r.opening, openingFrom: r.openingFrom, encashed: r.encashed, el: r.el, elBalance: r.elBalance, clBalance: r.clBalance })),
  };
}

/* ------------------------------------------------------------------ */
/* Month overrides                                                     */
/* ------------------------------------------------------------------ */

export interface MonthInput {
  worked_days: number;
  used_el: number;
  used_cl: number;
  paid_days?: number | null;
  remarks?: string | null;
}

function checkDays(v: MonthInput) {
  for (const [k, n] of [["Worked days", v.worked_days], ["Used EL", v.used_el], ["Used CL", v.used_cl]] as const) {
    if (!Number.isFinite(n) || n < 0 || n > 31) throw new DataError(`${k} must be between 0 and 31.`);
    if (Math.round(n * 2) !== n * 2) throw new DataError(`${k} must be in steps of 0.5.`);
  }
  if (v.worked_days + v.used_el + v.used_cl > 31) throw new DataError("Worked days + EL + CL cannot exceed 31 in a month.");
}

/** Store (or replace) one month of an employee's register as a manual override. */
export async function saveMonth(employeeId: string, year: number, month: number, v: MonthInput): Promise<LeaveRegister> {
  if (month < 1 || month > 12) throw new DataError("Month must be 1-12.");
  checkDays(v);
  const [row] = await db.upsert(
    "leave_register",
    [{ employee_id: employeeId, year, month, worked_days: v.worked_days, used_el: v.used_el, used_cl: v.used_cl, paid_days: v.paid_days ?? null, remarks: v.remarks?.trim() || null, source: "manual" }],
    "employee_id,year,month",
  );
  return row;
}

/** Remove a stored month: the register falls back to attendance and approved leave. */
export async function revertMonth(registerId: string) {
  await db.remove("leave_register", registerId);
}

/* ------------------------------------------------------------------ */
/* Balances                                                            */
/* ------------------------------------------------------------------ */

/**
 * Write the register's results into leave_balances for the year:
 *   EL: carried_forward = opening, allocated = EL earned, used = EL enjoyed (+ approved EL still ahead)
 *   CL: allocated = CL quota, used = CL used (+ approved CL still ahead); carried_forward keeps the CL adjustment.
 */
export async function syncBalances(company: Company, year: number, filters: RegisterFilters = {}) {
  const reg = await loadRegister(company, year, filters);
  if (!reg.elType && !reg.clType) throw new DataError(`Leave types "${EL_CODE}" / "${CL_CODE}" are missing. Add them under Settings → Leave types.`);
  const end = `${year}-12-31`;
  const after = addDays(reg.asOf, 1);
  // Approved leave after the register date still has to stay booked against the balance.
  const ahead = new Map<string, { el: number; cl: number }>();
  if (after <= end) {
    const ids = new Set(reg.rows.map((r) => r.employee.id));
    const [{ rows: future }, { rows: holidays }, { rows: shifts }] = await Promise.all([
      db.list("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", after)] }),
      db.list("holidays", { filters: [f.gte("date", after), f.lte("date", end)] }),
      db.list("shifts"),
    ]);
    const hs = new Set(holidays.map((h) => h.date));
    const sm = new Map(shifts.map((s) => [s.id, s]));
    for (const l of future) {
      if (!ids.has(l.employee_id)) continue;
      const code = l.leave_type_id === reg.elType?.id ? "el" : l.leave_type_id === reg.clType?.id ? "cl" : null;
      if (!code) continue;
      const e = reg.rows.find((r) => r.employee.id === l.employee_id)!.employee;
      const n = leaveDaysIn(l, after, end, weeklyOffsFor(e.shift_id ? sm.get(e.shift_id) : null, company.settings), hs);
      const a = ahead.get(l.employee_id) ?? { el: 0, cl: 0 };
      a[code] += n;
      ahead.set(l.employee_id, a);
    }
  }

  const rows: Partial<LeaveBalance>[] = [];
  for (const r of reg.rows) {
    const a = ahead.get(r.employee.id) ?? { el: 0, cl: 0 };
    const applies = (t: LeaveType) => t.applicable_gender === "all" || t.applicable_gender === r.employee.gender;
    if (reg.elType && applies(reg.elType))
      rows.push({ employee_id: r.employee.id, leave_type_id: reg.elType.id, year, carried_forward: r.opening, allocated: r.el.earned, used: fix(r.el.enjoyed + a.el) });
    if (reg.clType && applies(reg.clType))
      rows.push({ employee_id: r.employee.id, leave_type_id: reg.clType.id, year, carried_forward: r.el.cl_adjust, allocated: reg.policy.cl_per_year, used: fix(r.el.cl_used + a.cl) });
  }
  for (let i = 0; i < rows.length; i += 200) await db.upsert("leave_balances", rows.slice(i, i + 200), "employee_id,leave_type_id,year");
  await logAudit("sync", "leave_balances", null, null, `EL register ${year}: balances recalculated for ${reg.rows.length} employee(s)`);
  return { employees: reg.rows.length, balances: rows.length };
}

/* ------------------------------------------------------------------ */
/* Encashment                                                          */
/* ------------------------------------------------------------------ */

/**
 * Pay out EL above the hold limit: the excess moves from carried_forward to encashed, so the
 * opening EL is held at the limit (Sheet2: Excess = Opening EL − 30, Amount = Gross × Excess / 26).
 */
export async function encash(actor: Actor, employeeIds: string[], year: number) {
  const policy = leavePolicy(actor.company.settings);
  const { el } = await leaveTypesByCode();
  if (!el) throw new DataError(`Leave type "${EL_CODE}" is missing.`);
  if (!employeeIds.length) throw new DataError("Select at least one employee.");
  // The register knows each opening, including one still carried from last year's balance.
  const reg = await loadRegister(actor.company, year, { employeeIds });
  let people = 0;
  let days = 0;
  for (const r of reg.rows) {
    const { excess } = encashment(r.opening, null, policy);
    if (excess <= 0) continue;
    const encashed = fix(r.encashed + excess);
    const b = r.elBalance;
    const row = b
      ? await db.update("leave_balances", b.id, { carried_forward: policy.el_hold_limit, encashed })
      : (await db.insert("leave_balances", [{ employee_id: r.employee.id, leave_type_id: el.id, year, allocated: 0, used: 0, carried_forward: policy.el_hold_limit, encashed }]))[0];
    await logAudit("encash", "leave_balances", row.id, r.employee.id, `EL ${year}: ${excess} day(s) encashed, opening EL held at ${policy.el_hold_limit}`);
    people++;
    days = fix(days + excess);
  }
  if (!people) throw new DataError(`Nobody selected has more than ${policy.el_hold_limit} days of opening EL for ${year}.`);
  return { people, days };
}

/* ------------------------------------------------------------------ */
/* Import from the leave sheet                                         */
/* ------------------------------------------------------------------ */

export interface ImportMatch {
  matched: { card: string; employee_id: string; index: number }[];
  unmatched: string[];
}

/** Card No → employee via the company's code format (e.g. 12 → KLM-0012). */
export function matchCards(parsed: { rows: { card: string }[] }, company: Pick<Company, "employee_code_prefix" | "employee_code_padding">, employees: { id: string; employee_code: string }[]): ImportMatch {
  const byCode = new Map(employees.map((e) => [e.employee_code.toUpperCase(), e.id]));
  const out: ImportMatch = { matched: [], unmatched: [] };
  parsed.rows.forEach((r, index) => {
    const code = formatEmployeeCode(r.card, company.employee_code_prefix, company.employee_code_padding).toUpperCase();
    const id = byCode.get(code) ?? byCode.get(r.card.toUpperCase());
    if (id) out.matched.push({ card: r.card, employee_id: id, index });
    else out.unmatched.push(r.card);
  });
  return out;
}

export interface ImportOptions {
  /** Write the sheet's opening EL as the year's EL carried_forward. */
  opening: boolean;
  /** Months to store as leave_register rows (source = import). */
  months: number[];
  /** Keep the sheet's typed BAL CL as a CL adjustment. */
  clBalance: boolean;
  /** Recalculate EL / CL balances afterwards. */
  sync: boolean;
}

export async function importRegister(actor: Actor, parsed: ElImportParse, opts: ImportOptions, onProgress?: (done: number, total: number) => void) {
  if (parsed.errors.length) throw new DataError(parsed.errors[0]);
  if (!parsed.year) throw new DataError("The sheet's year could not be detected.");
  const year = parsed.year;
  const policy = leavePolicy(actor.company.settings);
  const { el, cl } = await leaveTypesByCode();
  if ((opts.opening && !el) || (opts.clBalance && !cl)) throw new DataError(`Leave types "${EL_CODE}" and "${CL_CODE}" must exist before importing.`);
  const { rows: emps } = await db.list("employees");
  const match = matchCards(parsed, actor.company, emps);
  const ids = match.matched.map((m) => m.employee_id);

  const balances = ids.length ? (await db.list("leave_balances", { filters: [f.eq("year", year)] })).rows : [];
  const balOf = (eid: string, tid: string) => balances.find((b) => b.employee_id === eid && b.leave_type_id === tid);

  const regRows: Partial<LeaveRegister>[] = [];
  const balRows: Partial<LeaveBalance>[] = [];
  const months = new Set(opts.months);
  for (const m of match.matched) {
    const r = parsed.rows[m.index];
    for (const mm of r.months) {
      if (!months.has(mm.month)) continue;
      regRows.push({ employee_id: m.employee_id, year, month: mm.month, worked_days: mm.worked_days, used_el: mm.used_el, used_cl: mm.used_cl, paid_days: mm.paid_days, source: "import", remarks: null });
    }
    if (opts.opening && el && r.opening !== null) {
      // Days already encashed this year were taken off the opening: keep them off.
      const enc = Number(balOf(m.employee_id, el.id)?.encashed ?? 0) || 0;
      balRows.push({ employee_id: m.employee_id, leave_type_id: el.id, year, carried_forward: fix(r.opening - enc) });
    }
    if (opts.clBalance && cl && !r.left && r.sheet.cl_balance !== null) {
      balRows.push({ employee_id: m.employee_id, leave_type_id: cl.id, year, carried_forward: sheetClAdjust(r, policy.cl_per_year) });
    }
  }
  const total = regRows.length + balRows.length;
  let done = 0;
  for (let i = 0; i < regRows.length; i += 200) {
    await db.upsert("leave_register", regRows.slice(i, i + 200), "employee_id,year,month");
    done += Math.min(200, regRows.length - i);
    onProgress?.(done, total);
  }
  for (let i = 0; i < balRows.length; i += 200) {
    await db.upsert("leave_balances", balRows.slice(i, i + 200), "employee_id,leave_type_id,year");
    done += Math.min(200, balRows.length - i);
    onProgress?.(done, total);
  }
  await logAudit(
    "import",
    "leave_register",
    null,
    null,
    `EL register ${year} imported: ${match.matched.length} employee(s), ${opts.months.length} month(s), ${regRows.length} month row(s)${opts.opening ? ", opening EL" : ""}${opts.clBalance ? ", CL balance" : ""}; ${match.unmatched.length} card(s) not matched`,
  );
  const synced = opts.sync ? await syncBalances(actor.company, year) : null;
  return { year, matched: match.matched.length, unmatched: match.unmatched, monthRows: regRows.length, balanceRows: balRows.length, synced };
}

/** Current monthly gross per employee (only for users who may see salaries). */
export async function currentGross(employeeIds: string[]): Promise<Map<string, number>> {
  if (!employeeIds.length) return new Map();
  const { rows } = await db.list("salary_structures", { filters: [f.eq("is_current", true), f.in("employee_id", employeeIds)] });
  return new Map(rows.map((s) => [s.employee_id, Number(s.gross_monthly) || 0]));
}
