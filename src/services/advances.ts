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
import type { AdvanceImportParse, AdvanceImportRow } from "@/lib/advance-import";
import { addMonths, fmtMonth, monthStart } from "@/lib/format";
import type { Actor } from "./common";
import { matchCards } from "./el";
import { planProblem, splitAmount } from "@/lib/advances";
import { processEmployee } from "./payroll";

export interface AdvanceInput {
  employee_id: string;
  paid_on: string;
  amount: number;
  /** Any date in the first month to deduct from. */
  deduct_month: string;
  /** Monthly deductions starting at `deduct_month` (1 = all at once). */
  installments: number;
  /** Amount of each installment, in month order (blank = equal installments). Must add up to `amount`. */
  amounts?: number[] | null;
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

export { splitAmount };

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
  let parts = splitAmount(Number(i.amount), n);
  if (i.amounts?.length) {
    if (i.amounts.length !== n) throw new DataError(`Give an amount for each of the ${n} installments.`);
    parts = i.amounts.map((x) => Math.round(Number(x) * 100) / 100);
    const problem = planProblem(Number(i.amount), parts);
    if (problem) throw new DataError(problem);
  }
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

/* ------------------------------------------------------------------ */
/* Import from a CSV / Excel list                                      */
/* ------------------------------------------------------------------ */

export interface AdvancePlanRow extends AdvanceImportRow {
  employee_id: string | null;
  /** HRMS name and code of the matched employee. */
  employee: string | null;
  /** Why the row is left out (null = it is imported). */
  skip: string | null;
  /** Imported, but worth a look (the name in the file differs from the HRMS). */
  warning: string | null;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
/** Same person when the first names agree or one name holds the other. */
const sameName = (a: string, b: string) => {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return true;
  return x[0] === y[0] || x.join(" ").includes(y.join(" ")) || y.join(" ").includes(x.join(" "));
};

/** Match each row to an employee and say which rows will be imported. */
export async function planAdvanceImport(actor: Actor, parsed: AdvanceImportParse): Promise<AdvancePlanRow[]> {
  const [{ rows: emps }, { rows: runs }, { rows: existing }] = await Promise.all([db.list("employees"), db.list("payroll"), db.list("salary_advances")]);
  const match = matchCards({ rows: parsed.rows }, actor.company, emps);
  const byIndex = new Map(match.matched.map((m) => [m.index, m.employee_id]));
  const emp = new Map(emps.map((e) => [e.id, e]));
  const closed = new Map(runs.filter((r) => isClosed(r)).map((r) => [r.month, r.status]));
  const have = new Set(existing.map((a) => `${a.employee_id}|${a.paid_on}|${a.deduct_month}|${Number(a.amount)}`));
  return parsed.rows.map((r, i) => {
    const employee_id = byIndex.get(i) ?? null;
    const e = employee_id ? emp.get(employee_id) : null;
    let skip = r.error;
    if (!skip && !e) skip = `No employee with ID ${r.card}`;
    if (!skip && e?.status === "inactive") skip = `${e.full_name} is inactive`;
    if (!skip && r.deduct_month) {
      for (let k = 0; k < r.installments; k++) {
        const m = addMonths(r.deduct_month, k);
        if (closed.has(m)) {
          skip = `${fmtMonth(m, true)} payroll is already ${closed.get(m)}`;
          break;
        }
      }
    }
    if (!skip && e && r.amount != null) {
      const first = splitAmount(r.amount, r.installments)[0];
      if (have.has(`${e.id}|${r.paid_on}|${r.deduct_month}|${first}`)) skip = "Already in Advance Pay";
    }
    const warning = !skip && e && r.name && !sameName(r.name, e.full_name) ? `Name in the file is "${r.name}"` : null;
    return { ...r, employee_id, employee: e ? `${e.full_name} (${e.employee_code})` : null, skip, warning };
  });
}

export interface AdvanceImportResult {
  /** Advances imported (rows of the file). */
  advances: number;
  /** Monthly deductions created (an advance in 3 installments makes 3). */
  entries: number;
  amount: number;
  slips: number;
  failed: number;
}

/** Add the rows that are ready; payslips already processed for those months are recalculated. */
export async function importAdvances(actor: Actor, plan: AdvancePlanRow[], onProgress?: (step: string) => void): Promise<AdvanceImportResult> {
  const ready = plan.filter((r) => !r.skip && r.employee_id && r.amount != null && r.paid_on && r.deduct_month);
  if (!ready.length) throw new DataError("No advances to import.");
  const rows: Partial<SalaryAdvance>[] = [];
  for (const r of ready) {
    const parts = splitAmount(r.amount!, r.installments);
    parts.forEach((amount, k) =>
      rows.push({
        employee_id: r.employee_id!,
        paid_on: r.paid_on!,
        amount,
        deduct_month: addMonths(r.deduct_month!, k),
        remarks: r.installments > 1 ? `Installment ${k + 1}/${r.installments}${r.remarks ? ` · ${r.remarks}` : ""}` : r.remarks,
      }),
    );
  }
  for (const m of new Set(rows.map((x) => x.deduct_month!))) await assertOpen(m, "deduct those advances from a later month.");
  for (let i = 0; i < rows.length; i += 200) {
    onProgress?.(`Saving advances ${Math.min(i + 200, rows.length)} of ${rows.length}`);
    await db.insert("salary_advances", rows.slice(i, i + 200), { returning: false });
  }
  let slips = 0;
  let failed = 0;
  const { rows: runs } = await db.list("payroll");
  const open = new Set(runs.filter((r) => !isClosed(r)).map((r) => r.month));
  // Only months with a payroll run can have a payslip to update.
  const pairs = [...new Set(rows.filter((x) => open.has(x.deduct_month!)).map((x) => `${x.employee_id}|${x.deduct_month}`))];
  for (const [i, p] of pairs.entries()) {
    onProgress?.(`Updating payslips ${i + 1} of ${pairs.length}`);
    const [id, m] = p.split("|");
    const r = await refreshSlips(actor, id, [m]);
    slips += r.slips;
    failed += r.failed;
  }
  return { advances: ready.length, entries: rows.length, amount: ready.reduce((a, r) => a + r.amount!, 0), slips, failed };
}
