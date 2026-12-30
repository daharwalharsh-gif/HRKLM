/** Advance Pay: how an advance is spread over monthly salary deductions. */

const paise = (n: number) => Math.round(n * 100) / 100;

/** Whole-rupee installments that add up to the amount (the last one takes the remainder). */
export function splitAmount(amount: number, parts: number): number[] {
  const n = Math.max(1, Math.floor(parts));
  const each = Math.floor(amount / n);
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? each : paise(amount - each * (n - 1))));
}

/**
 * Installments HR chose: the amounts typed for the first months, and the last month takes
 * what is left (₹5,000 in 2 with ₹3,000 typed → 3,000 + 2,000). Without typed amounts the
 * advance is split equally.
 */
export function installmentPlan(amount: number, parts: number, typed?: (number | string | null | undefined)[] | null): number[] {
  const n = Math.max(1, Math.floor(parts));
  if (n === 1) return [paise(amount)];
  const equal = splitAmount(amount, n);
  const first = equal.slice(0, n - 1).map((x, k) => {
    const t = typed?.[k];
    return t === undefined || t === null || t === "" ? x : paise(Number(t) || 0);
  });
  return [...first, paise(amount - first.reduce((a, b) => a + b, 0))];
}

/** Why a plan cannot be saved (null = fine). */
export function planProblem(amount: number, plan: number[]): string | null {
  if (plan.some((p) => !(p > 0))) return plan[plan.length - 1] <= 0 && plan.slice(0, -1).every((p) => p > 0) ? "The installments add up to more than the advance." : "Each installment must be more than ₹0.";
  if (Math.abs(plan.reduce((a, b) => a + b, 0) - amount) > 0.005) return "The installments must add up to the advance.";
  return null;
}
