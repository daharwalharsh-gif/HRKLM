/** Payroll → Extra working: mark a month's extra working as paid (one row per employee and month). */
import { db, f } from "@/data";
import { monthStart, todayISO } from "@/lib/format";

export interface ExtraPaidInput {
  employee_id: string;
  minutes: number;
  amount: number;
}

/** Mark these employees' extra working of the month as paid today (already-marked ones are left as they are). */
export async function markExtraPaid(month: string, rows: ExtraPaidInput[]) {
  const m = monthStart(month);
  if (!rows.length) return 0;
  const { rows: existing } = await db.list("extra_work_payments", { filters: [f.eq("month", m), f.in("employee_id", rows.map((r) => r.employee_id))] });
  const have = new Set(existing.map((x) => x.employee_id));
  const fresh = rows.filter((r) => !have.has(r.employee_id));
  if (!fresh.length) return 0;
  await db.insert(
    "extra_work_payments",
    fresh.map((r) => ({ employee_id: r.employee_id, month: m, minutes: Math.round(r.minutes), amount: Math.round(r.amount), paid_on: todayISO(), remarks: null })),
  );
  return fresh.length;
}

/** Take the paid mark off. */
export async function unmarkExtraPaid(ids: string[]) {
  for (const id of ids) await db.remove("extra_work_payments", id);
  return ids.length;
}
