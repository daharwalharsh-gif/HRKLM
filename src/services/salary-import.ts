/**
 * Import the company's monthly salary sheet into a payroll run:
 *   1. match each row to an employee by Card No,
 *   2. bring the employee's record in line with the sheet (salary rate / Basic + VDA / HRA,
 *      UAN / ESIC no., class, monthly or piece-rate),
 *   3. process the run and type the sheet's month inputs (days, production, advance, arrear,
 *      EPF / ESI typed by hand) onto the salary sheet,
 *   4. compare every payable with the sheet's.
 */
import { db, f, DataError } from "@/data";
import type { Employee, EmployeeFinancials, Payroll, SalaryStructure } from "@/data/types";
import { weeklyOffsFor } from "@/lib/attendance";
import { sheetRules } from "@/lib/constants";
import { fmtMonth } from "@/lib/format";
import { computeSheetPay, divisorFor, isExempt } from "@/lib/salary-sheet";
import type { SalaryImportParse, SalaryImportRow } from "@/lib/salary-sheet-import";
import { logAudit } from "./audit";
import type { Actor } from "./common";
import { matchCards } from "./el";
import { reviseSalary } from "./employees";
import { lockAttendance, processRun, saveSheetInputs, type SheetInputs } from "./payroll";

export interface SalaryImportOptions {
  /** New salary structure where rate / Basic + VDA / HRA differ (effective the run's month). */
  structures: boolean;
  /** UAN / ESIC no. where the sheet has a different one. */
  statutory: boolean;
  /** Skill level from CLASS. */
  classes: boolean;
  /** Monthly or piece-rate from the tab the employee is on. */
  payType: boolean;
}

export interface SalaryImportPlan {
  matched: { row: SalaryImportRow; employee: Employee }[];
  unmatched: string[];
  structures: string[];
  statutory: string[];
  classes: string[];
  payType: string[];
}

const same = (a: number | null | undefined, b: number) => Math.round((Number(a) || 0) * 100) === Math.round(b * 100);
const clean = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, "").toUpperCase();

function needsStructure(r: SalaryImportRow, st: SalaryStructure | undefined) {
  if (!st) return true;
  if (r.kind === "piece_rate") return !same(st.gross_monthly, r.rate);
  return !same(st.gross_monthly, r.rate) || !same(st.basic, r.basic_rate) || !same(st.hra, r.hra_rate);
}

/** What the import would change, before anything is written. */
export async function planSalaryImport(actor: Actor, parsed: SalaryImportParse): Promise<SalaryImportPlan> {
  const [{ rows: emps }, { rows: structs }, { rows: fins }] = await Promise.all([
    db.list("employees"),
    db.list("salary_structures", { filters: [f.eq("is_current", true)] }),
    db.list("employee_financials"),
  ]);
  const match = matchCards(parsed, actor.company, emps);
  const empBy = new Map(emps.map((e) => [e.id, e]));
  const stBy = new Map(structs.map((s) => [s.employee_id, s]));
  const finBy = new Map(fins.map((x) => [x.employee_id, x]));
  const plan: SalaryImportPlan = { matched: [], unmatched: match.unmatched, structures: [], statutory: [], classes: [], payType: [] };
  for (const m of match.matched) {
    const row = parsed.rows[m.index];
    const e = empBy.get(m.employee_id)!;
    plan.matched.push({ row, employee: e });
    if (needsStructure(row, stBy.get(e.id))) plan.structures.push(e.id);
    const fin = finBy.get(e.id);
    if ((row.uan && clean(row.uan) !== clean(fin?.uan_number)) || (row.esic && clean(row.esic) !== clean(fin?.esic_number))) plan.statutory.push(e.id);
    if (row.skill && row.skill !== e.skill_level) plan.classes.push(e.id);
    if ((row.kind === "piece_rate") !== (e.salary_type === "piece_rate")) plan.payType.push(e.id);
  }
  return plan;
}

export interface SalaryImportResult {
  matched: number;
  unmatched: string[];
  structures: number;
  statutory: number;
  classes: number;
  payType: number;
  inputs: number;
  /** Payables equal to the sheet's. */
  same: number;
  compared: number;
  differences: { card: string; app: number; sheet: number }[];
  skipped: { name: string; reason: string }[];
}

export async function importSalarySheet(actor: Actor, run: Payroll, parsed: SalaryImportParse, opts: SalaryImportOptions, onProgress?: (step: string) => void): Promise<SalaryImportResult> {
  if (parsed.errors.length) throw new DataError(parsed.errors[0]);
  if (run.status === "approved" || run.status === "paid") throw new DataError("Approved payroll cannot be changed.");
  if (parsed.month && parsed.month !== run.month) throw new DataError(`This sheet is for ${fmtMonth(parsed.month, true)}, but the payroll run is for ${fmtMonth(run.month, true)}.`);
  const plan = await planSalaryImport(actor, parsed);
  if (!plan.matched.length) throw new DataError("No row of the sheet matches an employee's Card No.");
  const [{ rows: structs }, { rows: fins }, { rows: depts }] = await Promise.all([
    db.list("salary_structures", { filters: [f.eq("is_current", true)] }),
    db.list("employee_financials"),
    db.list("departments"),
  ]);
  const stBy = new Map(structs.map((s) => [s.employee_id, s]));
  const finBy = new Map(fins.map((x) => [x.employee_id, x]));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const rowBy = new Map(plan.matched.map((m) => [m.employee.id, m.row]));
  const label = `Salary sheet ${fmtMonth(run.month, true)}`;

  // 1. The employee's record.
  if (opts.statutory && plan.statutory.length) {
    onProgress?.("UAN / ESIC numbers");
    for (const id of plan.statutory) {
      const r = rowBy.get(id)!;
      const fin = finBy.get(id);
      const patch: Partial<EmployeeFinancials> = {};
      if (r.uan && clean(r.uan) !== clean(fin?.uan_number)) patch.uan_number = r.uan.trim();
      if (r.esic && clean(r.esic) !== clean(fin?.esic_number)) patch.esic_number = r.esic.trim();
      const saved = fin ? await db.update("employee_financials", fin.id, patch) : (await db.insert("employee_financials", [{ employee_id: id, payment_mode: "bank_transfer", ...patch }]))[0];
      finBy.set(id, saved);
    }
  }
  if (opts.classes && plan.classes.length) {
    onProgress?.("Classes");
    for (const id of plan.classes) await db.update("employees", id, { skill_level: rowBy.get(id)!.skill });
  }
  if (opts.payType && plan.payType.length) {
    onProgress?.("Monthly / piece-rate");
    for (const id of plan.payType) await db.update("employees", id, { salary_type: rowBy.get(id)!.kind === "piece_rate" ? "piece_rate" : "monthly" });
  }
  if (opts.structures && plan.structures.length) {
    onProgress?.("Salary structures");
    for (const id of plan.structures) {
      const r = rowBy.get(id)!;
      const st = stBy.get(id);
      const fin = finBy.get(id);
      const e = plan.matched.find((m) => m.employee.id === id)!.employee;
      const basic = r.kind === "piece_rate" ? r.rate : r.basic_rate;
      const hra = r.kind === "piece_rate" ? 0 : r.hra_rate;
      await reviseSalary(actor, id, {
        basic,
        hra,
        conveyance: 0,
        special_allowance: 0,
        other_allowances: Math.max(0, r.rate - basic - hra),
        tds: Number(st?.tds) || 0,
        pf_applicable: !isExempt(fin?.uan_number ?? r.uan),
        esi_applicable: !isExempt(fin?.esic_number ?? r.esic),
        pt_applicable: false,
        effective_from: run.month,
        remarks: label,
        uan: fin?.uan_number ?? r.uan,
        esic: fin?.esic_number ?? r.esic,
        department: e.department_id ? deptName.get(e.department_id) ?? null : null,
      });
    }
  }

  // 2. Process the run with the new records, then type the month's inputs.
  onProgress?.("Processing payroll");
  let current = (await db.get("payroll", run.id)) ?? run;
  if (!current.attendance_locked) current = await lockAttendance(current);
  const processed = await processRun(actor, current);
  current = processed.run;

  onProgress?.("Month inputs");
  const rules = sheetRules(actor.company.settings);
  const { rows: emps } = await db.list("employees", { filters: [f.in("id", plan.matched.map((m) => m.employee.id))] });
  const empNow = new Map(emps.map((e) => [e.id, e]));
  const { rows: shifts } = await db.list("shifts");
  const changes: { employee_id: string; patch: Partial<SheetInputs> }[] = [];
  for (const { row: r, employee } of plan.matched) {
    const e = empNow.get(employee.id) ?? employee;
    // EPF / ESI typed in the sheet are kept only where they differ from the formula.
    const fin = finBy.get(e.id);
    const offs = weeklyOffsFor(e.shift_id ? shifts.find((x) => x.id === e.shift_id) : null, actor.company.settings);
    const st = stBy.get(e.id);
    const formula = computeSheetPay(
      {
        kind: r.kind,
        department: e.department_id ? deptName.get(e.department_id) ?? null : null,
        rate: r.rate,
        basic_rate: r.kind === "monthly" ? r.basic_rate : Number(st?.basic) || 0,
        hra_rate: r.hra_rate,
        earn_wages: r.earn_wages ?? 0,
        working_days: r.working_days,
        el: r.el,
        cl: r.cl,
        holidays: r.holidays,
        advance: r.advance,
        arrear: r.arrear,
        uan: fin?.uan_number ?? r.uan,
        esic: fin?.esic_number ?? r.esic,
        divisor: divisorFor(rules, run.month, offs),
      },
      rules,
    );
    changes.push({
      employee_id: e.id,
      patch: {
        working_days: r.working_days,
        el: r.el,
        cl: r.cl,
        holidays: r.holidays,
        days_source: "manual",
        advance: r.advance,
        arrear: r.arrear,
        earn_wages: r.kind === "piece_rate" ? r.earn_wages ?? 0 : null,
        epf_override: r.epf_typed != null && r.epf_typed !== formula.epf ? r.epf_typed : null,
        esi_override: r.esi_typed != null && r.esi_typed !== formula.esi ? r.esi_typed : null,
      },
    });
  }
  await saveSheetInputs(actor, current, changes);

  // 3. Compare with the sheet.
  const { rows: slips } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id)] });
  const slipBy = new Map(slips.map((s) => [s.employee_id, s]));
  const differences: SalaryImportResult["differences"] = [];
  let compared = 0;
  for (const { row: r, employee } of plan.matched) {
    if (r.payable == null) continue;
    const s = slipBy.get(employee.id);
    if (!s?.calc) continue;
    compared++;
    if (s.calc.payable !== r.payable) differences.push({ card: r.card, app: s.calc.payable, sheet: r.payable });
  }
  const result: SalaryImportResult = {
    matched: plan.matched.length,
    unmatched: plan.unmatched,
    structures: opts.structures ? plan.structures.length : 0,
    statutory: opts.statutory ? plan.statutory.length : 0,
    classes: opts.classes ? plan.classes.length : 0,
    payType: opts.payType ? plan.payType.length : 0,
    inputs: changes.length,
    same: compared - differences.length,
    compared,
    differences,
    skipped: processed.skipped,
  };
  await logAudit(
    "import",
    "payslips",
    null,
    null,
    `${label} imported: ${result.matched} employee(s), ${result.structures} salary revision(s), ${result.statutory} UAN/ESIC update(s), ${result.classes} class(es), ${result.payType} pay type(s); ${result.same}/${result.compared} payable(s) equal to the sheet; ${result.unmatched.length} card(s) not matched`,
  );
  return result;
}
