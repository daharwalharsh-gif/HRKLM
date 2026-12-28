/**
 * Statutory bonus as in the company's bonus sheet ("Bonus Sheet 2026-27 Payable"):
 *   Rate per month   = minimum wage of the employee's class: the first rate for April–September,
 *                      the revised rate for October–March
 *   Bonus salary     = round(rate ÷ month divisor × paid days)      (divisor = days in month − Sundays)
 *   Total            = sum of the 12 months (April–March)
 *   Bonus 8.33%      = round up(total × 8.33%)
 *   Bonus amount     = max(bonus − advance due, 0)
 *   Payable          = bonus amount − already paid
 */
import type { BonusClass, BonusRules, SkillLevel } from "@/data/types";
import { roundNearest, roundUp, workingDaysInMonth, type Step } from "./salary-sheet";

export type { BonusClass, BonusRules };

export const KLM_BONUS_RULES: BonusRules = {
  percent: 8.33,
  revised_from_month: 10,
  first_rates: { skilled: 16025, semi_skilled: 14306, unskilled: 13006 },
  revised_rates: { skilled: 16251, semi_skilled: 14508, unskilled: 13190 },
  divisors: {},
};

export const BONUS_CLASS_LABEL: Record<BonusClass, string> = { skilled: "Skilled", semi_skilled: "Semi-skilled", unskilled: "Unskilled" };

/** Employee skill level → bonus class (highly skilled is paid at the skilled rate). */
export const bonusClassOf = (s: SkillLevel | null | undefined): BonusClass | null =>
  s === "skilled" || s === "highly_skilled" ? "skilled" : s === "semi_skilled" ? "semi_skilled" : s === "unskilled" ? "unskilled" : null;

/** The 12 months of a financial year starting in April of `fyStartYear`, as "YYYY-MM". */
export const fyMonths = (fyStartYear: number) => Array.from({ length: 12 }, (_, k) => {
  const m = ((3 + k) % 12) + 1;
  const y = fyStartYear + (k >= 9 ? 1 : 0);
  return `${y}-${String(m).padStart(2, "0")}`;
});

export const bonusDivisor = (rules: BonusRules, ym: string, weeklyOffs: number[] = [0]) => rules.divisors[ym] ?? workingDaysInMonth(`${ym}-01`, weeklyOffs);

export interface BonusInput {
  cls: BonusClass | null;
  /** Paid days by "YYYY-MM". */
  days: Record<string, number>;
  advance_due: number;
  paid: number;
  /** Per-employee wage overrides (blank = the class rate). */
  first_rate?: number | null;
  revised_rate?: number | null;
}

export interface BonusMonth {
  ym: string;
  days: number;
  rate: number;
  divisor: number;
  bonus_salary: number;
}

export interface BonusResult {
  months: BonusMonth[];
  total_days: number;
  total_bonus_salary: number;
  bonus: number;
  amount: number;
  payable: number;
  error: string | null;
  steps: Step[];
}

const money = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");

export function computeBonus(fyStartYear: number, i: BonusInput, rules: BonusRules = KLM_BONUS_RULES, weeklyOffs: number[] = [0]): BonusResult {
  const steps: Step[] = [];
  if (!i.cls) return { months: [], total_days: 0, total_bonus_salary: 0, bonus: 0, amount: 0, payable: 0, error: "Set the employee's class (Skilled / Semi-skilled / Unskilled)", steps };
  const months = fyMonths(fyStartYear).map((ym) => {
    const m = Number(ym.slice(5));
    const revised = m >= rules.revised_from_month || m < 4;
    const rate = (revised ? i.revised_rate || rules.revised_rates[i.cls!] : i.first_rate || rules.first_rates[i.cls!]) as number;
    const divisor = bonusDivisor(rules, ym, weeklyOffs);
    const days = Number(i.days[ym] ?? 0) || 0;
    const bonus_salary = roundNearest((rate / divisor) * days);
    return { ym, days, rate, divisor, bonus_salary };
  });
  const total_days = months.reduce((a, x) => a + x.days, 0);
  const total = months.reduce((a, x) => a + x.bonus_salary, 0);
  const bonus = roundUp((total * rules.percent) / 100);
  const amount = Math.max(bonus - (i.advance_due || 0), 0);
  const payable = amount - (i.paid || 0);
  for (const x of months.filter((x) => x.days)) steps.push({ label: x.ym, formula: `round(${money(x.rate)} ÷ ${x.divisor} × ${x.days})`, value: money(x.bonus_salary) });
  steps.push({ label: "Total bonus salary", formula: `sum of ${months.filter((x) => x.days).length} month(s), ${total_days} paid days`, value: money(total) });
  steps.push({ label: `Bonus ${rules.percent}%`, formula: `round up(${money(total)} × ${rules.percent}%)`, value: money(bonus) });
  steps.push({ label: "Bonus amount", formula: `max(${money(bonus)} − advance due ${money(i.advance_due || 0)}, 0)`, value: money(amount) });
  steps.push({ label: "Payable", formula: `${money(amount)} − already paid ${money(i.paid || 0)}`, value: money(payable) });
  return { months, total_days, total_bonus_salary: total, bonus, amount, payable, error: null, steps };
}
