/**
 * ADVANCE PAY – money given to an employee ahead of salary.
 *
 * Each advance is deducted from the salary of the month chosen for it (or split into equal
 * monthly installments). Payroll adds the month's advances to the "Advance" column of the
 * salary sheet and to the payslip's deductions; a payslip already processed for that month is
 * recalculated as soon as an advance is added, changed or removed.
 */
import { db, f, DataError } from "@/data";
import type { Payroll, SalaryAdvance } from "@/data/types";
import { addMonths, fmtMonth, monthStart } from "@/lib/format";
import type { Actor } from "./common";
import { processEmployee } from "./payroll";

export interface AdvanceInput {
  employee_id: string;
  paid_on: string;
  amount: number;
  /** Any date in the first month to deduct from. */
  deduct_month: string;
  /** Equal monthly deductions starting at `deduct_month` (1 = all at once). */
  installments: number;
  remarks: string | null;
}

export interface AdvanceResult {
  rows: SalaryAdvance[];
  /** Payslips recalculated with the change. */
  slips: number;
  /** Payslips that could not be recalculated (re-process the run). */
  failed: number;
}

const isClosed = (r: Payroll | null) => !!r && (r.status === "approved" || r.status === "paid");

async function runOf(month: string): Promise<Payroll | null> {
  const { rows } = await db.list("payroll", { filters: [f.eq("month", monthStart(month))] });
  return rows[0] ?? null;
}

async function assertOpen(month: string, what: string) {
  const run = await runOf(month);
  if (run && isClosed(run)) throw new DataError(`${fmtMonth(month, true)} payroll is already ${run.status}: ${what}`);
}

/** Recalculate the employee's payslip of that month (when one is processed) so the advance shows at once. */
async function refreshSlips(actor: Actor, employeeId: string, months: string[]): Promise<{ slips: number; failed: number }> {
  let slips = 0;
  let failed = 0;
  for (const m of [...new Set(months.map(monthStart))]) {
    const run = await runOf(m);
    if (!run || isClosed(run)) continue;
    const { rows } = await db.list("payslips", { filters: [f.eq("payroll_id", run.id), f.eq("employee_id", employeeId)] });
    if (!rows.length) continue;
    try {
      await processEmployee(actor, run, employeeId);
      slips++;
    } catch {
      failed++;
    }
  }
  return { slips, failed };
}

/** Whole-rupee installments that add up to the amount (the last one takes the remainder). */
export function splitAmount(amount: number, parts: number): number[] {
  const n = Math.max(1, Math.floor(parts));
  const each = Math.floor(amount / n);
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? each : Math.round((amount - each * (n - 1)) * 100) / 100));
}

function check(i: Pick<AdvanceInput, "employee_id" | "paid_on" | "amount" | "deduct_month">) {
  if (!i.employee_id) throw new DataError("Select the employee.");
  if (!i.paid_on) throw new DataError("Give the date the advance was paid.");
  if (!(Number(i.amount) > 0)) throw new DataError("The advance must be more than ₹0.");
  if (!i.deduct_month) throw new DataError("Choose the month to deduct it from.");
}

export async function addAdvance(actor: Actor, i: AdvanceInput): Promise<AdvanceResult> {
  check(i);
  const n = Math.floor(Number(i.installments) || 1);
  if (n < 1 || n > 24) throw new DataError("Installments must be between 1 and 24.");
  const first = monthStart(i.deduct_month);
  const months = Array.from({ length: n }, (_, k) => addMonths(first, k));
  for (const m of months) await assertOpen(m, "deduct the advance from a later month.");
  const parts = splitAmount(Number(i.amount), n);
  if (parts.some((p) => p <= 0)) throw new DataError("The amount is too small for that many installments.");
  const rows = await db.insert(
    "salary_advances",
    months.map((m, k) => ({
      employee_id: i.employee_id,
      paid_on: i.paid_on,
      amount: parts[k],
      deduct_month: m,
      remarks: n > 1 ? `Installment ${k + 1}/${n}${i.remarks ? ` · ${i.remarks}` : ""}` : i.remarks,
    })),
  );
  return { rows, ...(await refreshSlips(actor, i.employee_id, months)) };
}

export async function updateAdvance(actor: Actor, adv: SalaryAdvance, patch: Pick<AdvanceInput, "paid_on" | "amount" | "deduct_month" | "remarks">): Promise<AdvanceResult> {
  check({ ...patch, employee_id: adv.employee_id });
  const month = monthStart(patch.deduct_month);
  await assertOpen(adv.deduct_month, "this advance is already deducted and cannot be changed.");
  await assertOpen(month, "deduct the advance from a later month.");
  const row = await db.update("salary_advances", adv.id, { paid_on: patch.paid_on, amount: Number(patch.amount), deduct_month: month, remarks: patch.remarks });
  return { rows: [row], ...(await refreshSlips(actor, adv.employee_id, [adv.deduct_month, month])) };
}

export async function deleteAdvance(actor: Actor, adv: SalaryAdvance): Promise<AdvanceResult> {
  await assertOpen(adv.deduct_month, "this advance is already deducted and cannot be deleted.");
  await db.remove("salary_advances", adv.id);
  return { rows: [], ...(await refreshSlips(actor, adv.employee_id, [adv.deduct_month])) };
}
