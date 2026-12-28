/**
 * KLM salary sheet rules, column for column as in the company's monthly sheet
 * (SALARY_NOVEMBER-26: "SALARY" table for monthly-paid employees, "WAGES" table for
 * piece-rate tailors). Pure functions; every result carries the steps that produced it
 * so the app can show "how it was calculated".
 *
 * Monthly-paid (SALARY):
 *   Other allowance rate = Salary rate − Basic+VDA rate − HRA rate
 *   Paid days  = Working days + EL + CL + Holidays   (more than the divisor → error, the sheet's "NA")
 *   Earned X   = R(rate × paid days ÷ divisor) for Basic+VDA, HRA and Other, R = round up
 *                (normal rounding for the departments listed in the rules, e.g. Staff)
 *   Due salary = Basic + HRA + Other earned
 *   PF salary  = 0 if UAN is "EXMP." or not 12 digits; else earned Basic+VDA capped at 25,000
 *   EPF        = round(PF salary × 12%)
 *   ESI        = 0 if ESIC is "EXMP." or earned Basic+VDA is above 21,000; else round up(earned Basic+VDA × 0.75%)
 *   Payable    = max(Due + Arrear − EPF − ESI − Advance, 0)
 *
 * Piece-rate (WAGES):
 *   Due salary = round(earned wages from production)
 *   Basic+VDA  = round up(gross rate ÷ divisor × paid days)
 *   Other      = Due − Basic+VDA
 *   PF / EPF / ESI as above, on that Basic+VDA
 *   Payable    = max(Basic + Other + Arrear − EPF − ESI − Advance, 0)
 */

import type { SalarySheetRules } from "@/data/types";

export type SheetRules = SalarySheetRules;

export const KLM_SHEET_RULES: SheetRules = {
  divisor: "working_days",
  nearest_rounding_departments: ["Staff"],
  pf_rate: 12,
  pf_wage_cap: 25000,
  pf_needs_uan: true,
  esi_rate: 0.75,
  esi_wage_limit: 21000,
  employer_pf_rate: 12,
  employer_esi_rate: 3.25,
};

export interface SheetInput {
  kind: "monthly" | "piece_rate";
  department: string | null;
  /** Monthly-paid: salary rate (gross) and its Basic+VDA and HRA parts. Piece-rate: `rate` is the gross salary rate. */
  rate: number;
  basic_rate: number;
  hra_rate: number;
  /** Piece-rate only: wages earned from production this month. */
  earn_wages?: number;
  working_days: number;
  el: number;
  cl: number;
  holidays: number;
  advance: number;
  arrear: number;
  uan: string | null;
  esic: string | null;
  divisor: number;
}

export interface Step {
  label: string;
  formula: string;
  value: number | string;
}

export interface SheetResult {
  kind: SheetInput["kind"];
  divisor: number;
  rounding: "up" | "nearest";
  other_rate: number;
  paid_days: number;
  /** Set when the inputs cannot be paid (the sheet shows "NA"). Amounts are 0 then. */
  error: string | null;
  basic: number;
  hra: number;
  other: number;
  due: number;
  pf_salary: number;
  epf: number;
  esi: number;
  payable: number;
  pf_reason: string;
  esi_reason: string;
  steps: Step[];
}

const EPS = 1e-9;
/** Excel ROUNDUP(x, 0): away from zero. */
export const roundUp = (x: number) => (x >= 0 ? Math.ceil(x - EPS) : -Math.ceil(-x - EPS));
/** Excel ROUND(x, 0): half away from zero. */
export const roundNearest = (x: number) => (x >= 0 ? Math.round(x + EPS) : -Math.round(-x + EPS));

const money = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

export const isExempt = (v: string | null | undefined) => /^\s*exmp/i.test(v ?? "") || /^\s*exempt/i.test(v ?? "");
export const validUan = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").length === 12;

/** Days in the month minus weekly offs (the sheet's divisor). */
export function workingDaysInMonth(month: string, weeklyOffs: number[]): number {
  const [y, m] = month.slice(0, 7).split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  let n = 0;
  for (let d = 1; d <= days; d++) if (!weeklyOffs.includes(new Date(y, m - 1, d).getDay())) n++;
  return n;
}

export function divisorFor(rules: SheetRules, month: string, weeklyOffs: number[]): number {
  return rules.divisor === "working_days" ? workingDaysInMonth(month, weeklyOffs) : Number(rules.divisor) || 25;
}

export function roundingFor(rules: SheetRules, department: string | null): "up" | "nearest" {
  const d = (department ?? "").trim().toLowerCase();
  return rules.nearest_rounding_departments.some((x) => x.trim().toLowerCase() === d && d !== "") ? "nearest" : "up";
}

function pfFor(rules: SheetRules, basic: number, uan: string | null): { pf_salary: number; reason: string } {
  if (isExempt(uan)) return { pf_salary: 0, reason: "UAN marked EXMP. – no PF" };
  if (basic > rules.pf_wage_cap) return { pf_salary: rules.pf_wage_cap, reason: `earned Basic+VDA above ${money(rules.pf_wage_cap)} – capped` };
  if (rules.pf_needs_uan && !validUan(uan)) return { pf_salary: 0, reason: "no 12-digit UAN – no PF" };
  return { pf_salary: basic, reason: "earned Basic+VDA" };
}

function esiFor(rules: SheetRules, basic: number, esic: string | null): { esi: number; reason: string } {
  if (isExempt(esic)) return { esi: 0, reason: "ESIC marked EXMP. – no ESI" };
  if (basic > rules.esi_wage_limit) return { esi: 0, reason: `earned Basic+VDA above ${money(rules.esi_wage_limit)} – no ESI` };
  return { esi: roundUp((basic * rules.esi_rate) / 100), reason: `round up(${money(basic)} × ${rules.esi_rate}%)` };
}

export function computeSheetPay(i: SheetInput, rules: SheetRules = KLM_SHEET_RULES): SheetResult {
  const divisor = i.divisor > 0 ? i.divisor : 25;
  const rounding = i.kind === "piece_rate" ? "up" : roundingFor(rules, i.department);
  const R = rounding === "up" ? roundUp : roundNearest;
  const Rname = rounding === "up" ? "round up" : "round";
  const paid = (i.working_days || 0) + (i.el || 0) + (i.cl || 0) + (i.holidays || 0);
  const other_rate = i.kind === "monthly" ? i.rate - i.basic_rate - i.hra_rate : 0;
  const steps: Step[] = [];
  const base: SheetResult = {
    kind: i.kind,
    divisor,
    rounding,
    other_rate,
    paid_days: paid,
    error: null,
    basic: 0,
    hra: 0,
    other: 0,
    due: 0,
    pf_salary: 0,
    epf: 0,
    esi: 0,
    payable: 0,
    pf_reason: "",
    esi_reason: "",
    steps,
  };

  steps.push({ label: "Paid days", formula: `Working days ${num(i.working_days)} + EL ${num(i.el)} + CL ${num(i.cl)} + Holidays ${num(i.holidays)}`, value: num(paid) });
  if (paid > divisor) {
    base.error = `Paid days ${num(paid)} are more than the ${divisor} days of the month`;
    steps.push({ label: "Error", formula: `Paid days must not exceed ${divisor} (the sheet shows "NA")`, value: "NA" });
    return base;
  }

  let basic: number, hra: number, other: number, due: number;
  if (i.kind === "monthly") {
    steps.push({ label: "Other allowance rate", formula: `Salary rate ${money(i.rate)} − Basic+VDA ${money(i.basic_rate)} − HRA ${money(i.hra_rate)}`, value: money(other_rate) });
    basic = R((i.basic_rate * paid) / divisor);
    hra = R((i.hra_rate * paid) / divisor);
    other = R((other_rate * paid) / divisor);
    steps.push({ label: "Basic + VDA earned", formula: `${Rname}(${money(i.basic_rate)} × ${num(paid)} ÷ ${divisor})`, value: money(basic) });
    steps.push({ label: "HRA earned", formula: `${Rname}(${money(i.hra_rate)} × ${num(paid)} ÷ ${divisor})`, value: money(hra) });
    steps.push({ label: "Other allowance earned", formula: `${Rname}(${money(other_rate)} × ${num(paid)} ÷ ${divisor})`, value: money(other) });
    due = basic + hra + other;
    steps.push({ label: "Due salary", formula: `${money(basic)} + ${money(hra)} + ${money(other)}`, value: money(due) });
  } else {
    due = roundNearest(i.earn_wages ?? 0);
    steps.push({ label: "Due salary (production)", formula: `round(earned wages ${money(i.earn_wages ?? 0)})`, value: money(due) });
    basic = roundUp((i.rate / divisor) * paid);
    steps.push({ label: "Basic + VDA", formula: `round up(gross ${money(i.rate)} ÷ ${divisor} × ${num(paid)})`, value: money(basic) });
    hra = 0;
    other = roundUp(due - basic);
    steps.push({ label: "Other allowance", formula: `${money(due)} − ${money(basic)}`, value: money(other) });
  }

  const pf = pfFor(rules, basic, i.uan);
  const epf = roundNearest((pf.pf_salary * rules.pf_rate) / 100);
  const es = esiFor(rules, basic, i.esic);
  steps.push({ label: "PF salary", formula: pf.reason, value: money(pf.pf_salary) });
  steps.push({ label: "EPF (employee)", formula: `round(${money(pf.pf_salary)} × ${rules.pf_rate}%)`, value: money(epf) });
  steps.push({ label: "ESI (employee)", formula: es.reason, value: money(es.esi) });
  const gross = i.kind === "monthly" ? due : basic + other;
  const payable = Math.max(gross + (i.arrear || 0) - epf - es.esi - (i.advance || 0), 0);
  steps.push({
    label: "Salary payable",
    formula: `max(${money(gross)} + arrear ${money(i.arrear || 0)} − EPF ${money(epf)} − ESI ${money(es.esi)} − advance ${money(i.advance || 0)}, 0)`,
    value: money(payable),
  });
  return { ...base, basic, hra, other, due, pf_salary: pf.pf_salary, epf, esi: es.esi, payable, pf_reason: pf.reason, esi_reason: es.reason };
}

/** Monthly figures for a full month (used for the salary structure preview and CTC). */
export function structurePreview(
  s: { rate: number; basic_rate: number; hra_rate: number; uan: string | null; esic: string | null; department: string | null },
  rules: SheetRules = KLM_SHEET_RULES,
) {
  const r = computeSheetPay({ kind: "monthly", department: s.department, rate: s.rate, basic_rate: s.basic_rate, hra_rate: s.hra_rate, working_days: 25, el: 0, cl: 0, holidays: 0, advance: 0, arrear: 0, uan: s.uan, esic: s.esic, divisor: 25 }, rules);
  const employerPf = r.pf_salary ? roundNearest((r.pf_salary * rules.employer_pf_rate) / 100) : 0;
  const employerEsi = !isExempt(s.esic) && s.basic_rate <= rules.esi_wage_limit ? roundUp((s.basic_rate * rules.employer_esi_rate) / 100) : 0;
  return { gross: r.due, epf: r.epf, esi: r.esi, net: r.payable, employer_pf: employerPf, employer_esi: employerEsi, ctc_annual: (r.due + employerPf + employerEsi) * 12, pf_reason: r.pf_reason, esi_reason: r.esi_reason };
}
