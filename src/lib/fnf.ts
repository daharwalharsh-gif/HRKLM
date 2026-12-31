/**
 * Full & final settlement workings, as on the company's F&F statement sheet:
 *
 *   Earned (Basic / HRA / Other)  = ROUNDUP(rate ÷ month working days × payable days)
 *   P.F                           = ROUND(earned Basic × 12%)      when Basic rate ≤ 25,000
 *   E.S.I                         = ROUNDUP(earned Basic × 0.75%)  when Basic rate ≤ 21,000
 *   Salary of the month           = gross earned − (P.F + E.S.I + advance)
 *   Leave encashment              = ROUND(gross ÷ 26 × days) for opening, earned and enjoyed EL
 *   Gratuity working years        = completed years + 1 when the remaining months are ≥ 6
 *   Gratuity                      = ROUND(Basic × working years × 15 ÷ 26)
 */

export interface SalaryRates {
  basic: number;
  hra: number;
  other: number;
  gross: number;
}

/** One month of salary in the F&F (from its payslip, else from attendance). */
export interface SalaryMonthWorking {
  /** YYYY-MM-01 */
  month: string;
  /** Month working days (the salary sheet's divisor). */
  working_days: number;
  payable_days: number;
  rate: SalaryRates;
  earned: SalaryRates;
  pf: number;
  esi: number;
  advance: number;
  net: number;
  source: "payslip" | "attendance";
}

export interface LeaveWorking {
  /** Register year the figures are from. */
  year: number;
  opening: number;
  earned: number;
  enjoyed: number;
  balance: number;
  /** Monthly gross used as the rate. */
  rate: number;
  divisor: number;
  amounts: { opening: number; earned: number; enjoyed: number; total: number };
  /** The balance was carried into this year (LWD in a year the register has not started). */
  carried_into: number | null;
}

export interface BonusWorking {
  /** "2026-27" */
  fy: string;
  percent: number;
  days: number;
  salary: number;
  bonus: number;
  advance: number;
  paid: number;
  payable: number;
  error: string | null;
}

export interface GratuityWorking {
  basic: number;
  years: number;
  amount: number;
  eligible: boolean;
}

export interface FnfWorkings {
  salary: SalaryMonthWorking[];
  leave: LeaveWorking | null;
  bonus: BonusWorking | null;
  gratuity: GratuityWorking;
  notice: { rate: number; shortfall: number };
}

const roundUp = (n: number) => Math.ceil(n - 1e-9);
const round = (n: number) => Math.round(n + 1e-9);

/** Salary of a month worked out like the sheet from the rates and payable days. */
export function salaryFromDays(month: string, rate: SalaryRates, workingDays: number, payableDays: number, opts: { pf?: boolean; esi?: boolean; advance?: number } = {}): SalaryMonthWorking {
  const earn = (r: number) => (workingDays > 0 ? roundUp((r / workingDays) * payableDays) : 0);
  const basic = earn(rate.basic);
  const hra = earn(rate.hra);
  const other = earn(rate.other);
  const gross = basic + hra + other;
  const pf = opts.pf !== false && rate.basic <= 25000 ? round(basic * 0.12) : 0;
  const esi = opts.esi !== false && rate.basic <= 21000 ? roundUp(basic * 0.0075) : 0;
  const advance = opts.advance ?? 0;
  return {
    month,
    working_days: workingDays,
    payable_days: payableDays,
    rate,
    earned: { basic, hra, other, gross },
    pf,
    esi,
    advance,
    net: Math.max(0, round(gross - (pf + esi + advance))),
    source: "attendance",
  };
}

/** Rates from a salary structure: Basic, HRA and everything else as Other allowance. */
export function ratesOf(st: { basic: number; hra: number; gross_monthly: number } | null | undefined): SalaryRates {
  const basic = Number(st?.basic) || 0;
  const hra = Number(st?.hra) || 0;
  const gross = Number(st?.gross_monthly) || 0;
  return { basic, hra, other: Math.max(0, gross - basic - hra), gross };
}

/** DATEDIF(join, leaving, "Y") + 1 when DATEDIF(…, "YM") ≥ 6. */
export function gratuityYears(joined: string, leaving: string): number {
  const [y1, m1, d1] = joined.split("-").map(Number);
  const [y2, m2, d2] = leaving.split("-").map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  if (months < 0) months = 0;
  return Math.floor(months / 12) + (months % 12 >= 6 ? 1 : 0);
}

export function gratuityAmount(basic: number, years: number): number {
  return round((basic * years * 15) / 26);
}

/** Leave encashment rows of the sheet: each ROUND(rate ÷ divisor × days); total never below 0. */
export function leaveAmounts(rate: number, divisor: number, opening: number, earned: number, enjoyed: number) {
  const a = (d: number) => (divisor > 0 ? round((rate / divisor) * d) : 0);
  const o = a(opening);
  const e = a(earned);
  const j = a(enjoyed);
  return { opening: o, earned: e, enjoyed: j, total: Math.max(0, o + e - j) };
}

/** "Dec'26" */
export function sheetMonth(month: string): string {
  const d = new Date(`${month.slice(0, 7)}-01T00:00:00`);
  return `${d.toLocaleString("en-US", { month: "short" })}'${String(d.getFullYear()).slice(2)}`;
}
