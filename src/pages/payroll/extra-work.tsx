/**
 * Payroll → Extra working: time punched out after the shift ends, day by day, with its
 * value at each employee's own pay. Designations chosen in Settings → Attendance
 * (e.g. Karigar) are left out.
 */
import { useMemo, useState } from "react";
import { Clock, IndianRupee, UserMinus, Users } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/common/confirm";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, SearchInput, SelectField } from "@/components/common/form";
import { ErrorState, LoadingState, Section, StatCard } from "@/components/common/page";
import { f } from "@/data";
import type { Attendance, Employee, Shift } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { weeklyOffsFor } from "@/lib/attendance";
import { sheetRules } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { extraMinutes, extraPay, hhmm, hourlyRate, shiftEndAt, shiftWorkMinutes } from "@/lib/extra-work";
import { eachDay, fmtDate, fmtMoney, fmtMonth, monthEnd, todayISO, weekday } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { divisorFor } from "@/lib/salary-sheet";
import { cn } from "@/lib/utils";
import { markExtraPaid, unmarkExtraPaid, type ExtraPaidInput } from "@/services/extra-work";
import { timeOf } from "../attendance/shared";

interface ExtraRow {
  e: Employee;
  shift: Shift;
  /** Extra minutes by date. */
  mins: Record<string, number>;
  /** Punch-out time by date (for the tooltip). */
  outs: Record<string, string>;
  days: number;
  total: number;
  /** Monthly gross; 0 = piece rate or no salary structure. */
  gross: number;
  rate: number;
  amount: number;
}

const byCode = (a: Employee, b: Employee) => a.employee_code.localeCompare(b.employee_code, undefined, { numeric: true });

export function ExtraWorkTab() {
  const { company, canSeeSalary, can } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [from, setFrom] = useState(`${todayISO().slice(0, 7)}-01`);
  const [to, setTo] = useState(monthEnd(todayISO()));
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const start = `${month}-01`;
  const end = monthEnd(start);
  const lo = from >= start && from <= end ? from : start;
  const hi = to >= lo && to <= end ? to : end;

  const emps = useRows("employees", { order: [{ col: "full_name" }] });
  const att = useRows("attendance", { filters: [f.gte("date", lo), f.lte("date", hi)] });
  const structs = useRows("salary_structures", { filters: [f.eq("is_current", true)] });
  const pays = useRows("extra_work_payments", { filters: [f.eq("month", start)] });
  const paidBy = useMemo(() => new Map(pays.rows.map((p) => [p.employee_id, p])), [pays.rows]);
  const mark = useAction((v: ExtraPaidInput[]) => markExtraPaid(start, v), { success: (n) => `${n} marked as paid for ${fmtMonth(start, true)}` });
  const unmark = useAction((ids: string[]) => unmarkExtraPaid(ids), { success: (n) => `${n} marked as not paid` });

  const pickMonth = (m: string) => {
    if (!m) return;
    setMonth(m);
    setFrom(`${m}-01`);
    setTo(monthEnd(`${m}-01`));
  };

  const days = useMemo(() => eachDay(lo, hi), [lo, hi]);
  const skip = useMemo(() => new Set(company?.settings.attendance.no_extra_work_designations ?? []), [company]);
  const skipNames = [...skip].map((id) => L.desig(id)).filter((x) => x && x !== "—");
  const minMin = Math.max(1, Math.floor(Number(company?.settings.attendance.extra_work_min_minutes) || 0));

  const { rows, skipped, noShift } = useMemo(() => {
    if (!company) return { rows: [] as ExtraRow[], skipped: 0, noShift: 0 };
    const rules = sheetRules(company.settings);
    const gross = new Map(structs.rows.map((s) => [s.employee_id, Number(s.gross_monthly) || 0]));
    const recs = new Map<string, Attendance[]>();
    for (const a of att.rows) recs.set(a.employee_id, [...(recs.get(a.employee_id) ?? []), a]);
    const t = search.trim().toLowerCase();
    let skipped = 0;
    let noShift = 0;
    const out: ExtraRow[] = [];
    const people = emps.rows
      .filter((e) => e.date_of_joining <= hi && (!e.date_of_exit || e.date_of_exit >= lo) && e.status !== "inactive")
      .sort(byCode);
    for (const e of people) {
      if (e.designation_id && skip.has(e.designation_id)) {
        skipped++;
        continue;
      }
      const shift = L.shift(e.shift_id);
      if (!shift) {
        noShift++;
        continue;
      }
      if (dept && e.department_id !== dept) continue;
      if (t && !e.full_name.toLowerCase().includes(t) && !e.employee_code.toLowerCase().includes(t)) continue;
      const mins: Record<string, number> = {};
      const outs: Record<string, string> = {};
      for (const a of recs.get(e.id) ?? []) {
        const m = extraMinutes(a, shift);
        if (m >= minMin) {
          mins[a.date] = m;
          outs[a.date] = timeOf(a.check_out);
        }
      }
      const total = Object.values(mins).reduce((s, m) => s + m, 0);
      if (!total) continue;
      const g = e.salary_type === "piece_rate" ? 0 : gross.get(e.id) ?? 0;
      const divisor = divisorFor(rules, start, weeklyOffsFor(shift, company.settings));
      const perDay = shiftWorkMinutes(shift);
      out.push({ e, shift, mins, outs, days: Object.keys(mins).length, total, gross: g, rate: hourlyRate(g, divisor, perDay), amount: extraPay(total, g, divisor, perDay) });
    }
    return { rows: out, skipped, noShift };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company, emps.rows, att.rows, structs.rows, L.shifts, skip, minMin, dept, search, lo, hi, start]);

  const totalMin = rows.reduce((s, r) => s + r.total, 0);
  const totalAmt = rows.reduce((s, r) => s + r.amount, 0);
  const dayTotal = (d: string) => rows.reduce((s, r) => s + (r.mins[d] ?? 0), 0);
  const money = (r: ExtraRow, v: number) => (r.gross ? fmtMoney(v) : "—");
  const fullMonth = lo === start && hi === end;
  const period = fullMonth ? fmtMonth(start, true) : `${fmtDate(lo)} – ${fmtDate(hi)}`;

  // "Paid" tick: one mark per employee and month, so it is set from the whole-month view.
  const canMark = can("payroll", "edit") && fullMonth && !mark.isPending && !unmark.isPending;
  const markHint = !can("payroll", "edit") ? "You can't change payroll" : !fullMonth ? "Show the whole month (clear the dates) to mark it paid" : undefined;
  const paidRows = rows.filter((r) => paidBy.has(r.e.id));
  const paidAmt = paidRows.reduce((s, r) => s + (Number(paidBy.get(r.e.id)!.amount) || 0), 0);
  const allPaid = rows.length > 0 && paidRows.length === rows.length;
  const changed = (r: ExtraRow) => {
    const p = paidBy.get(r.e.id);
    return !!p && fullMonth && (Number(p.minutes) !== r.total || Number(p.amount) !== r.amount);
  };
  const tickOne = async (r: ExtraRow, on: boolean) => {
    const p = paidBy.get(r.e.id);
    if (on) return mark.mutate([{ employee_id: r.e.id, minutes: r.total, amount: r.amount }]);
    if (!p) return;
    if (await confirm({ title: "Mark as not paid?", description: `${r.e.full_name}'s extra working for ${fmtMonth(start, true)} (${fmtMoney(Number(p.amount))}, marked paid on ${fmtDate(p.paid_on)}) will show as not paid.`, confirmText: "Mark not paid" })) unmark.mutate([p.id]);
  };
  const tickAll = async () => {
    if (!allPaid) {
      const todo = rows.filter((r) => !paidBy.has(r.e.id));
      const amt = todo.reduce((s, r) => s + r.amount, 0);
      if (await confirm({ title: `Mark ${todo.length} employee(s) as paid?`, description: `Extra working for ${fmtMonth(start, true)}${canSeeSalary ? ` · ${fmtMoney(amt)}` : ""}. Paid on ${fmtDate(todayISO())}.`, confirmText: "Mark paid" }))
        mark.mutate(todo.map((r) => ({ employee_id: r.e.id, minutes: r.total, amount: r.amount })));
    } else if (await confirm({ title: `Mark all ${rows.length} as not paid?`, description: `Takes the paid mark off everyone shown for ${fmtMonth(start, true)}.`, confirmText: "Mark not paid", destructive: true })) {
      unmark.mutate(rows.map((r) => paidBy.get(r.e.id)!.id));
    }
  };

  const exportRows = () =>
    rows.map((r) => {
      const o: Record<string, string | number> = { "Employee ID": r.e.employee_code, Name: r.e.full_name, Department: L.dept(r.e.department_id), Shift: `${r.shift.name} (${r.shift.start_time}–${r.shift.end_time})` };
      for (const d of days) o[d.slice(8)] = r.mins[d] ? hhmm(r.mins[d]) : "";
      Object.assign(o, { Days: r.days, "Extra (h:mm)": hhmm(r.total), "Extra minutes": r.total });
      if (canSeeSalary) Object.assign(o, { "Rate per hour": r.gross ? Math.round(r.rate * 100) / 100 : "", Amount: r.gross ? r.amount : "" });
      const p = paidBy.get(r.e.id);
      o.Paid = p ? `Paid ${fmtDate(p.paid_on)}${canSeeSalary ? ` (${p.amount})` : ""}` : "";
      return o;
    });

  // Days, Total, ₹/hour and Amount stay pinned on the right while the days scroll.
  const W = { days: 44, total: 56, rate: 76, amount: 92, paid: 52 } as const;
  const pinned = (canSeeSalary ? ["days", "total", "rate", "amount", "paid"] : ["days", "total", "paid"]) as (keyof typeof W)[];
  const pin = (k: keyof typeof W) => {
    const i = pinned.indexOf(k);
    const right = pinned.slice(i + 1).reduce((s, x) => s + W[x], 0);
    return { style: { right, width: W[k], minWidth: W[k] }, className: cn("sticky", i === 0 && "border-l shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.15)]") };
  };

  const loading = emps.isLoading || att.isLoading || structs.isLoading || pays.isLoading;
  const err = emps.error || att.error || structs.error || pays.error;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Employees with extra time" value={rows.length} icon={Users} loading={loading} />
        <StatCard label="Total extra time" value={hhmm(totalMin)} hint="hours : minutes" icon={Clock} tone="green" loading={loading} />
        {canSeeSalary && <StatCard label="Extra working amount" value={fmtMoney(totalAmt)} hint={paidRows.length ? `Paid ${fmtMoney(paidAmt)} (${paidRows.length}) · to pay ${fmtMoney(rows.filter((r) => !paidBy.has(r.e.id)).reduce((s, r) => s + r.amount, 0))}` : "At each employee's own pay · none paid yet"} icon={IndianRupee} tone="amber" loading={loading} />}
        <StatCard label="Not counted" value={skipped} hint={skipNames.length ? skipNames.join(", ") : "Choose designations in Settings → Attendance"} icon={UserMinus} tone="slate" loading={loading} />
      </div>

      <Section
        title={`Extra working · ${period}`}
        description={
          <>
            Time punched out after the shift ends on a full day (shift 9:00–5:30, out at 6:00 → 0:30).
            {minMin > 1 && ` Days with less than ${minMin} min extra are not counted.`}
            {canSeeSalary && " Amount = monthly gross ÷ working days in the month ÷ shift hours × extra hours."} Tick Paid once the month's extra working is paid.
            {noShift > 0 && ` ${noShift} employee(s) have no shift and are not counted.`}
          </>
        }
        contentClassName="p-0"
        actions={
          <ExportMenu
            entity="extra working"
            disabled={!rows.length}
            onExcel={() => exportExcel(`extra-working-${lo}-to-${hi}`, [{ name: "Extra working", rows: exportRows() }])}
            onPdf={() =>
              exportTablePdf({
                filename: `extra-working-${lo}-to-${hi}`,
                title: "EXTRA WORKING",
                subtitle: period,
                company,
                landscape: true,
                columns: ["ID", "Name", ...days.map((d) => d.slice(8)), "Days", "Total", ...(canSeeSalary ? ["Amount"] : [])],
                rows: rows.map((r) => [r.e.employee_code, r.e.full_name, ...days.map((d) => (r.mins[d] ? hhmm(r.mins[d]) : "")), r.days, hhmm(r.total), ...(canSeeSalary ? [r.gross ? String(r.amount) : "-"] : [])]),
              })
            }
          />
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Month">
            <Input type="month" value={month} onChange={(e) => pickMonth(e.target.value)} />
          </Field>
          <Field label="From date">
            <Input type="date" value={lo} min={start} max={end} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          </Field>
          <Field label="To date">
            <Input type="date" value={hi} min={lo} max={end} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </Field>
          <Field label="Department">
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
          </Field>
          <Field label="Search">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or employee ID" />
          </Field>
        </div>
        {err ? (
          <ErrorState error={err} className="m-4" />
        ) : loading ? (
          <LoadingState />
        ) : !rows.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No extra working in {period}.</p>
        ) : (
          <div className="scrollbar-thin max-h-[65vh] overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-xs [&_td]:border-r [&_td]:border-b [&_td]:border-border [&_th]:border-r [&_th]:border-b [&_th]:border-border">
              <thead className="sticky top-0 z-20 bg-muted">
                <tr>
                  <th className="sticky left-0 z-30 min-w-[190px] bg-muted px-3 py-2 text-left font-semibold">Employee</th>
                  {days.map((d) => {
                    const wd = weekday(d);
                    return (
                      <th key={d} className={cn("min-w-[34px] px-0.5 py-1 text-center font-medium", (wd === 0 || L.holidaySet.has(d)) && "text-red-500")}>
                        <div>{Number(d.slice(8))}</div>
                        <div className="text-[9px] font-normal opacity-70">{"SMTWTFS"[wd]}</div>
                      </th>
                    );
                  })}
                  <th {...pin("days")} className={cn(pin("days").className, "z-30 bg-secondary px-1 text-center font-semibold")} title="Days with extra time">Days</th>
                  <th {...pin("total")} className={cn(pin("total").className, "z-30 bg-secondary px-1 text-center font-semibold")} title="Total extra time (h:mm)">Total</th>
                  {canSeeSalary && (
                    <>
                      <th {...pin("rate")} className={cn(pin("rate").className, "z-30 bg-secondary px-1 text-right font-semibold")} title="Monthly gross ÷ working days ÷ shift hours">₹ / hour</th>
                      <th {...pin("amount")} className={cn(pin("amount").className, "z-30 bg-secondary px-2 text-right font-semibold")} title="Pay for the extra minutes at the employee's own salary">Amount</th>
                    </>
                  )}
                  <th {...pin("paid")} className={cn(pin("paid").className, "z-30 bg-secondary px-1 text-center font-semibold")} title={markHint ?? "Tick when the month's extra working is paid"}>
                    <div className="flex flex-col items-center gap-0.5">
                      <span>Paid</span>
                      <Checkbox aria-label="Mark everyone shown as paid" checked={allPaid} disabled={!canMark || !rows.length} onCheckedChange={() => void tickAll()} />
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.e.id} className="hover:bg-muted/40">
                    <td className="sticky left-0 z-10 bg-card px-3 py-1.5">
                      <p className="truncate font-medium">{r.e.full_name}</p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {r.e.employee_code} · {r.shift.name} till {r.shift.end_time}
                      </p>
                    </td>
                    {days.map((d) => {
                      const m = r.mins[d];
                      return (
                        <td key={d} className="p-0.5 text-center">
                          {m ? (
                            <span
                              className="flex h-6 w-full items-center justify-center rounded bg-blue-100 text-[10px] font-semibold text-blue-800 tabular dark:bg-blue-500/20 dark:text-blue-200"
                              title={`${r.e.full_name} · ${fmtDate(d)} · shift ends ${timeOf(shiftEndAt(d, r.shift).toISOString())} · punched out ${r.outs[d]} · ${hhmm(m)} extra${canSeeSalary && r.gross ? ` · ₹${((m * r.rate) / 60).toFixed(2)}` : ""}`}
                            >
                              {hhmm(m)}
                            </span>
                          ) : null}
                        </td>
                      );
                    })}
                    <td {...pin("days")} className={cn(pin("days").className, "z-10 bg-card text-center tabular")}>{r.days}</td>
                    <td {...pin("total")} className={cn(pin("total").className, "z-10 bg-card text-center font-semibold text-blue-700 tabular dark:text-blue-300")}>{hhmm(r.total)}</td>
                    {canSeeSalary && (
                      <>
                        <td {...pin("rate")} className={cn(pin("rate").className, "z-10 bg-card px-1 text-right text-muted-foreground tabular")} title={r.gross ? undefined : r.e.salary_type === "piece_rate" ? "Piece rate – no monthly salary" : "No salary structure"}>
                          {r.gross ? fmtMoney(Math.round(r.rate * 100) / 100) : "—"}
                        </td>
                        <td {...pin("amount")} className={cn(pin("amount").className, "z-10 bg-card px-2 text-right text-sm font-semibold text-emerald-700 tabular dark:text-emerald-400")}>{money(r, r.amount)}</td>
                      </>
                    )}
                    {(() => {
                      const p = paidBy.get(r.e.id);
                      const tip = p
                        ? `Paid on ${fmtDate(p.paid_on)} · ${hhmm(Number(p.minutes))}${canSeeSalary ? ` · ${fmtMoney(Number(p.amount))}` : ""}${changed(r) ? ` · now ${hhmm(r.total)}${canSeeSalary ? ` / ${fmtMoney(r.amount)}` : ""} (changed after marking)` : ""}`
                        : markHint ?? "Tick when paid";
                      return (
                        <td {...pin("paid")} className={cn(pin("paid").className, "z-10 px-1 text-center", p ? "bg-emerald-50 dark:bg-emerald-500/10" : "bg-card")} title={tip}>
                          <div className="flex flex-col items-center gap-0.5">
                            <Checkbox aria-label={`${r.e.full_name} extra working paid`} checked={!!p} disabled={!canMark} onCheckedChange={(v) => void tickOne(r, v === true)} />
                            {changed(r) && <span className="text-[9px] leading-none font-semibold text-amber-600">changed</span>}
                          </div>
                        </td>
                      );
                    })()}
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 bg-muted font-semibold">
                <tr>
                  <td className="sticky left-0 z-30 bg-muted px-3 py-2">Total · {rows.length} employee(s)</td>
                  {days.map((d) => {
                    const m = dayTotal(d);
                    return (
                      <td key={d} className="px-0.5 text-center text-[10px] tabular">
                        {m ? hhmm(m) : ""}
                      </td>
                    );
                  })}
                  <td {...pin("days")} className={cn(pin("days").className, "z-30 bg-muted text-center tabular")}>{rows.reduce((s, r) => s + r.days, 0)}</td>
                  <td {...pin("total")} className={cn(pin("total").className, "z-30 bg-muted text-center text-blue-700 tabular dark:text-blue-300")}>{hhmm(totalMin)}</td>
                  {canSeeSalary && (
                    <>
                      <td {...pin("rate")} className={cn(pin("rate").className, "z-30 bg-muted")} />
                      <td {...pin("amount")} className={cn(pin("amount").className, "z-30 bg-muted px-2 text-right text-sm text-emerald-700 tabular dark:text-emerald-400")}>{fmtMoney(totalAmt)}</td>
                    </>
                  )}
                  <td {...pin("paid")} className={cn(pin("paid").className, "z-30 bg-muted text-center text-[10px] tabular")} title="Marked paid / shown">
                    {paidRows.length}/{rows.length}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
