/** Pure payroll maths: salary structure breakup, statutory deductions and payslip computation. */
import type { CompanySettings, PayLine, SalaryComponent, SalaryStructure } from "@/data/types";
import type { MonthSummary } from "./attendance";

type PayrollSettings = CompanySettings["payroll"];

const r0 = (n: number) => Math.round(n);

export interface StructureInput {
  basic: number;
  hra: number;
  conveyance: number;
  special_allowance: number;
  other_allowances: number;
  tds: number;
  pf_applicable: boolean;
  esi_applicable: boolean;
  pt_applicable: boolean;
}

export interface StructureResult {
  gross_monthly: number;
  pf_employee: number;
  employer_pf: number;
  esi_employee: number;
  employer_esi: number;
  professional_tax: number;
  net_monthly: number;
  ctc_annual: number;
  esi_eligible: boolean;
}

export function pfOn(basic: number, s: PayrollSettings, rate: number): number {
  if (!s.pf_enabled) return 0;
  const wage = s.pf_wage_ceiling > 0 ? Math.min(basic, s.pf_wage_ceiling) : basic;
  return r0((wage * rate) / 100);
}

export function esiOn(gross: number, structureGross: number, s: PayrollSettings, rate: number): number {
  if (!s.esi_enabled || structureGross > s.esi_wage_ceiling || gross <= 0) return 0;
  return Math.ceil((gross * rate) / 100);
}

/** Derive gross, statutory deductions, net and CTC from monthly components. */
export function computeStructure(i: StructureInput, s: PayrollSettings): StructureResult {
  const gross = r0(i.basic + i.hra + i.conveyance + i.special_allowance + i.other_allowances);
  const pf = i.pf_applicable ? pfOn(i.basic, s, s.pf_employee_rate) : 0;
  const epf = i.pf_applicable ? pfOn(i.basic, s, s.pf_employer_rate) : 0;
  const esiEligible = s.esi_enabled && gross <= s.esi_wage_ceiling;
  const esi = i.esi_applicable ? esiOn(gross, gross, s, s.esi_employee_rate) : 0;
  const eesi = i.esi_applicable ? esiOn(gross, gross, s, s.esi_employer_rate) : 0;
  const pt = s.pt_enabled && i.pt_applicable && gross > s.pt_threshold ? s.pt_amount : 0;
  const net = gross - pf - esi - pt - (i.tds || 0);
  return {
    gross_monthly: gross,
    pf_employee: pf,
    employer_pf: epf,
    esi_employee: esi,
    employer_esi: eesi,
    professional_tax: pt,
    net_monthly: r0(net),
    ctc_annual: r0((gross + epf + eesi) * 12),
    esi_eligible: esiEligible,
  };
}

/**
 * Split an annual CTC into a standard breakup:
 * Basic 50% of gross, HRA 40% of basic, Conveyance ₹1,600, Special = balance.
 */
export function splitCtc(ctcAnnual: number, s: PayrollSettings, flags: { pf: boolean; esi: boolean }) {
  const monthly = ctcAnnual / 12;
  let gross = monthly;
  for (let i = 0; i < 8; i++) {
    const basic = gross * 0.5;
    const epf = flags.pf ? pfOn(basic, s, s.pf_employer_rate) : 0;
    const eesi = flags.esi && gross <= s.esi_wage_ceiling && s.esi_enabled ? (gross * s.esi_employer_rate) / 100 : 0;
    gross = monthly - epf - eesi;
  }
  const basic = r0(gross * 0.5);
  const hra = r0(basic * 0.4);
  const conveyance = Math.min(1600, Math.max(0, r0(gross - basic - hra)));
  const special = Math.max(0, r0(gross) - basic - hra - conveyance);
  return { basic, hra, conveyance, special_allowance: special, other_allowances: 0 };
}

/** Pay factor for a month given the company's proration rule. */
export function payFactor(summary: Pick<MonthSummary, "payable_days" | "days_in_month">, proration: PayrollSettings["proration"]): number {
  const { payable_days, days_in_month } = summary;
  if (days_in_month <= 0) return 0;
  if (proration === "calendar_days") return Math.max(0, Math.min(1, payable_days / days_in_month));
  const base = proration === "fixed_26" ? 26 : 30;
  const unpaid = days_in_month - payable_days;
  return Math.max(0, Math.min(1, 1 - unpaid / base));
}

export interface PayslipInput {
  structure: Pick<
    SalaryStructure,
    "basic" | "hra" | "conveyance" | "special_allowance" | "other_allowances" | "gross_monthly" | "tds" | "pf_applicable" | "esi_applicable" | "pt_applicable"
  >;
  summary: Pick<MonthSummary, "payable_days" | "days_in_month">;
  settings: PayrollSettings;
  /** Active, non-system salary components applied to everyone. */
  components?: Pick<SalaryComponent, "code" | "name" | "type" | "calculation" | "value" | "is_system" | "is_active">[];
  reimbursements?: number;
  /** Manual adjustments (incentive, piece-rate production, advance recovery…). */
  extraEarnings?: PayLine[];
  extraDeductions?: PayLine[];
}

export interface PayslipResult {
  factor: number;
  earnings: PayLine[];
  deductions: PayLine[];
  wages: number;
  gross_earnings: number;
  total_deductions: number;
  net_pay: number;
  employer_pf: number;
  employer_esi: number;
}

export function computePayslip(i: PayslipInput): PayslipResult {
  const st = i.structure;
  const s = i.settings;
  const factor = payFactor(i.summary, s.proration);

  const earnings: PayLine[] = [];
  const add = (list: PayLine[], code: string, name: string, amount: number) => {
    const a = r0(amount);
    if (a !== 0) list.push({ code, name, amount: a });
  };
  const basicEarned = r0(st.basic * factor);
  add(earnings, "BASIC", "Basic + VDA", basicEarned);
  add(earnings, "HRA", "House Rent Allowance", st.hra * factor);
  add(earnings, "CONV", "Conveyance Allowance", st.conveyance * factor);
  add(earnings, "SPECIAL", "Special Allowance", st.special_allowance * factor);
  add(earnings, "OTHER", "Other Allowances", st.other_allowances * factor);

  const standardWages = earnings.reduce((a, l) => a + l.amount, 0);
  const custom = (i.components ?? []).filter((c) => c.is_active && !c.is_system);
  const compute = (c: (typeof custom)[number]) =>
    c.calculation === "fixed" ? (c.type === "earning" ? c.value * factor : c.value) : c.calculation === "percent_of_basic" ? (basicEarned * c.value) / 100 : (standardWages * c.value) / 100;

  for (const c of custom.filter((c) => c.type === "earning")) add(earnings, c.code, c.name, compute(c));
  for (const l of i.extraEarnings ?? []) add(earnings, l.code, l.name, l.amount);

  const wages = earnings.reduce((a, l) => a + l.amount, 0);
  if (i.reimbursements) add(earnings, "REIMB", "Expense Reimbursement", i.reimbursements);
  const gross = earnings.reduce((a, l) => a + l.amount, 0);

  const deductions: PayLine[] = [];
  const pf = st.pf_applicable ? pfOn(basicEarned, s, s.pf_employee_rate) : 0;
  const epf = st.pf_applicable ? pfOn(basicEarned, s, s.pf_employer_rate) : 0;
  const esi = st.esi_applicable ? esiOn(wages, st.gross_monthly, s, s.esi_employee_rate) : 0;
  const eesi = st.esi_applicable ? esiOn(wages, st.gross_monthly, s, s.esi_employer_rate) : 0;
  const pt = s.pt_enabled && st.pt_applicable && wages > s.pt_threshold ? s.pt_amount : 0;
  add(deductions, "PF", "Provident Fund", pf);
  add(deductions, "ESI", "ESI", esi);
  add(deductions, "PT", "Professional Tax", pt);
  add(deductions, "TDS", "Income Tax (TDS)", st.tds || 0);
  for (const c of custom.filter((c) => c.type === "deduction")) add(deductions, c.code, c.name, compute(c));
  for (const l of i.extraDeductions ?? []) add(deductions, l.code, l.name, l.amount);

  const totalDed = deductions.reduce((a, l) => a + l.amount, 0);
  return {
    factor,
    earnings,
    deductions,
    wages,
    gross_earnings: gross,
    total_deductions: totalDed,
    net_pay: Math.max(0, gross - totalDed),
    employer_pf: epf,
    employer_esi: eesi,
  };
}

/** Gratuity (Payment of Gratuity Act): 15/26 × last basic × completed years (≥ 5 years). */
export function gratuity(basicMonthly: number, yearsOfService: number): number {
  const years = Math.floor(yearsOfService + (yearsOfService % 1 >= 0.5 ? 1 : 0));
  if (yearsOfService < 5) return 0;
  return r0((15 / 26) * basicMonthly * years);
}
