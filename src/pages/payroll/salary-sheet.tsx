/**
 * Payroll run → Salary sheet: the company's monthly salary sheet (SALARY_NOVEMBER-26 layout),
 * with the inputs HR types (working days, EL, CL, holidays, production, advance, arrear)
 * editable and every figure recalculated live; "How it's calculated" shows each step.
 */
import { useMemo, useState } from "react";
import { AlertTriangle, Calculator, Info, RotateCcw, Save, Upload, Users, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, SearchInput, SelectField } from "@/components/common/form";
import { Section, StatCard } from "@/components/common/page";
import type { Payroll, Payslip, PayslipCalc } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { sheetRules } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtMoney, fmtMonth } from "@/lib/format";
import { computeSheetPay, type SheetResult, type Step } from "@/lib/salary-sheet";
import { cn } from "@/lib/utils";
import { saveSheetInputs, type SheetInputs } from "@/services/payroll";
import { SalaryImportDialog } from "./salary-import-dialog";

type Patch = Partial<SheetInputs>;
const DAY_KEYS = ["working_days", "el", "cl", "holidays"] as const;

/** Recalculate one row from its stored calculation plus unsaved edits (same rules as the server). */
export function previewRow(calc: PayslipCalc, patch: Patch, rules: ReturnType<typeof sheetRules>) {
  const v = { ...calc, ...patch };
  // Advance typed on the sheet + Advance Pay recorded for the month.
  const adv = (Number(v.advance) || 0) + (Number(v.advance_paid) || 0);
  const r = computeSheetPay(
    {
      kind: v.kind,
      department: v.department,
      rate: v.rate,
      basic_rate: v.basic_rate,
      hra_rate: v.hra_rate,
      earn_wages: v.earn_wages ?? 0,
      working_days: Number(v.working_days) || 0,
      el: Number(v.el) || 0,
      cl: Number(v.cl) || 0,
      holidays: Number(v.holidays) || 0,
      advance: adv,
      arrear: Number(v.arrear) || 0,
      uan: v.uan,
      esic: v.esic,
      divisor: v.divisor,
    },
    rules,
  );
  const epf = v.epf_override ?? r.epf;
  const esi = v.esi_override ?? r.esi;
  const gross = v.kind === "monthly" ? r.due : r.basic + r.other;
  const payable = r.error ? 0 : Math.max(gross + (Number(v.arrear) || 0) - epf - esi - adv, 0);
  return { v, r, epf, esi, payable, adv };
}


export function NumCell({ value, onChange, disabled, wide, label }: { value: number | null | undefined; onChange: (n: number) => void; disabled: boolean; wide?: boolean; label: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value == null ? "" : String(value));
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      disabled={disabled}
      value={shown}
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d.]/g, "");
        setText(t);
        if (t !== "" && !Number.isNaN(Number(t))) onChange(Number(t));
        if (t === "") onChange(0);
      }}
      onBlur={() => setText(null)}
      className={cn(
        "h-7 w-full rounded border border-transparent bg-transparent px-1 text-right text-[0.78rem] tabular outline-none hover:border-input focus:border-brand-blue focus:bg-card disabled:cursor-default disabled:hover:border-transparent",
        wide && "min-w-[4.5rem]",
      )}
    />
  );
}

export function CalcSteps({ steps, result, calc }: { steps: Step[]; result: SheetResult; calc: PayslipCalc }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Badge variant="secondary">{calc.kind === "piece_rate" ? "Piece-rate (WAGES)" : "Monthly (SALARY)"}</Badge>
        <Badge variant="secondary">÷ {calc.divisor} days</Badge>
        <Badge variant="secondary">{result.rounding === "up" ? "Rounded up" : "Rounded to nearest (Staff)"}</Badge>
        <Badge variant="secondary">Days from {calc.days_source === "el_register" ? "EL register" : calc.days_source === "attendance" ? "attendance" : "manual entry"}</Badge>
        {!!calc.late_cut && <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">Late cut −{calc.late_cut} day ({calc.late_marks} late marks)</Badge>}
        {!!calc.advance_paid && <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">Advance Pay {fmtMoney(calc.advance_paid)}</Badge>}
      </div>
      <ol className="divide-y rounded-lg border">
        {steps.map((s, i) => (
          <li key={i} className={cn("grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-baseline gap-3 px-3 py-2 text-sm", s.label === "Salary payable" && "bg-emerald-50 font-semibold dark:bg-emerald-500/10", s.label === "Error" && "bg-red-50 text-red-700 dark:bg-red-500/10")}>
            <span className="font-medium">{s.label}</span>
            <span className="text-xs text-muted-foreground">{s.formula}</span>
            <span className="tabular">{s.value}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function HowDialog({ slip, patch, onPatch, onClose, editable }: { slip: Payslip | null; patch: Patch; onPatch: (p: Patch) => void; onClose: () => void; editable: boolean }) {
  const { company } = useAuth();
  const L = useLookups();
  if (!slip?.calc) return null;
  const rules = sheetRules(company?.settings);
  const { v, r, epf, esi, payable } = previewRow(slip.calc, patch, rules);
  const e = L.emp(slip.employee_id);
  const steps = [...r.steps];
  if (v.epf_override != null || v.esi_override != null) {
    steps.push({ label: "Manual EPF / ESI", formula: `EPF ${v.epf_override != null ? "typed" : "calculated"} ${fmtMoney(epf)} · ESI ${v.esi_override != null ? "typed" : "calculated"} ${fmtMoney(esi)}`, value: fmtMoney(payable) });
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Calculator className="size-5 text-brand-blue" /> How it's calculated</DialogTitle>
          <DialogDescription>
            {e?.full_name} · {e?.employee_code} · {v.department ?? "—"} · {fmtMonth(slip.month, true)}
          </DialogDescription>
        </DialogHeader>
        <CalcSteps steps={steps} result={r} calc={v} />
        <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2">
          <Field label="EPF (manual)" hint="Leave blank to calculate">
            <Input type="number" disabled={!editable} value={v.epf_override ?? ""} onChange={(ev) => onPatch({ epf_override: ev.target.value === "" ? null : Number(ev.target.value) })} placeholder={String(r.epf)} />
          </Field>
          <Field label="ESI (manual)" hint="Leave blank to calculate">
            <Input type="number" disabled={!editable} value={v.esi_override ?? ""} onChange={(ev) => onPatch({ esi_override: ev.target.value === "" ? null : Number(ev.target.value) })} placeholder={String(r.esi)} />
          </Field>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Plain-language rules of the salary sheet with the company's current values. */
export function SheetRulesCard({ month, className }: { month?: string; className?: string }) {
  const { company } = useAuth();
  const r = sheetRules(company?.settings);
  const div = r.divisor === "working_days" ? "days in the month minus weekly offs (Sundays)" : `${r.divisor} days`;
  const rows: [string, string][] = [
    ["Paid days", "Working days + EL + CL + Holidays (more than the month's days is an error — the sheet's \"NA\")"],
    ["Other allowance rate", "Salary rate − Basic + VDA − HRA"],
    ["Earned Basic / HRA / Other", `rate × paid days ÷ ${div}, rounded up — rounded to the nearest rupee for ${r.nearest_rounding_departments.join(", ") || "no department"}`],
    ["Due salary", "Basic + HRA + Other earned"],
    ["PF salary", `earned Basic + VDA, capped at ${fmtMoney(r.pf_wage_cap)}; none when the UAN is "EXMP."${r.pf_needs_uan ? " or not 12 digits" : ""}`],
    ["EPF", `round(PF salary × ${r.pf_rate}%)`],
    ["ESI", `round up(earned Basic + VDA × ${r.esi_rate}%); none when the ESIC no. is "EXMP." or earned Basic + VDA is above ${fmtMoney(r.esi_wage_limit)}`],
    ["Salary payable", "max(Due + Arrear − EPF − ESI − Advance, 0)"],
    ["Piece-rate (tailors)", "Due = production earnings; Basic + VDA = round up(gross ÷ days × paid days); Other = Due − Basic; PF / ESI as above"],
  ];
  return (
    <Section dense title="How salary is calculated" description={month ? `${fmtMonth(month, true)} · same rules as the company salary sheet` : "Same rules as the company salary sheet"} className={className}>
      <dl className="grid gap-x-6 gap-y-1.5 text-sm md:grid-cols-2">
        {rows.map(([k, val]) => (
          <div key={k} className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-2">
            <dt className="font-medium">{k}</dt>
            <dd className="text-muted-foreground">{val}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

export function SalarySheet({ run, slips, loading, editable }: { run: Payroll; slips: Payslip[]; loading: boolean; editable: boolean }) {
  const { company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const rules = sheetRules(company?.settings);
  const [drafts, setDrafts] = useState<Record<string, Patch>>({});
  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [kind, setKind] = useState("");
  const [how, setHow] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return slips
      .filter((s) => s.calc)
      .map((s) => ({ s, e: L.emp(s.employee_id) }))
      .filter(({ s, e }) => (!dept || e?.department_id === dept) && (!kind || s.calc!.kind === kind) && (!t || `${e?.full_name ?? ""} ${e?.employee_code ?? ""}`.toLowerCase().includes(t)))
      .sort((a, b) => (a.e?.employee_code ?? "").localeCompare(b.e?.employee_code ?? "", undefined, { numeric: true }));
  }, [slips, L, search, dept, kind]);

  const patchOf = (id: string) => drafts[id] ?? {};
  const setPatch = (id: string, p: Patch) => setDrafts((d) => ({ ...d, [id]: { ...(d[id] ?? {}), ...p } }));
  const changed = Object.keys(drafts).filter((k) => Object.keys(drafts[k]).length);
  const save = useAction(() => saveSheetInputs(actor, run, changed.map((employee_id) => ({ employee_id, patch: drafts[employee_id] }))), {
    success: () => `Salary sheet saved for ${changed.length} employee(s)`,
    onSuccess: () => setDrafts({}),
  });

  const view = rows.map(({ s, e }) => ({ s, e, ...previewRow(s.calc!, patchOf(s.employee_id), rules) }));
  const totals = view.reduce((a, x) => ({ due: a.due + x.r.due, epf: a.epf + x.epf, esi: a.esi + x.esi, adv: a.adv + x.adv, pay: a.pay + x.payable }), { due: 0, epf: 0, esi: 0, adv: 0, pay: 0 });
  const errors = view.filter((x) => x.r.error).length;
  const howSlip = slips.find((s) => s.employee_id === how) ?? null;

  const exportSheet = () => {
    const staff = view.filter((x) => x.v.kind === "monthly");
    const tailors = view.filter((x) => x.v.kind === "piece_rate");
    exportExcel(`Salary-sheet-${run.month.slice(0, 7)}`, [
      {
        name: "SALARY",
        rows: staff.map((x, i) => ({
          SN: i + 1, "Card No": x.e?.employee_code ?? "", "ESIC NO": x.v.esic ?? "", "UAN NO": x.v.uan ?? "", "EMP. NAME": x.e?.full_name ?? "", DEPARTMENT: x.v.department ?? "", DESIGNATION: L.desig(x.e?.designation_id),
          "Salary Rate": x.v.rate, "BASIC +VDA RATE": x.v.basic_rate, HRA: x.v.hra_rate, "OTHER AL": x.r.other_rate, "Gross Salary": x.v.rate,
          "Working Days": x.v.working_days, EL: x.v.el, CL: x.v.cl, HLD: x.v.holidays, "PAID DAY": x.r.error ? "NA" : x.r.paid_days,
          "Basic + VDA": x.r.basic, "HRA 40%": x.r.hra, "Other Allowance": x.r.other, "Due Salary": x.r.due, "PF SALARY": x.r.pf_salary, EPF: x.epf, ESI: x.esi, Advance: x.adv, Arrear: x.v.arrear, "Salary Payable": x.payable,
        })),
      },
      {
        name: "WAGES",
        rows: tailors.map((x, i) => ({
          SN: i + 1, "Card No": x.e?.employee_code ?? "", "ESIC NO": x.v.esic ?? "", "UAN NO": x.v.uan ?? "", "EMP. NAME": x.e?.full_name ?? "", DEPARTMENT: x.v.department ?? "",
          "Gross Salary": x.v.rate, "Earn Wages": x.v.earn_wages ?? 0, "Working Days": x.v.working_days, EL: x.v.el, CL: x.v.cl, HLD: x.v.holidays, "PAID DAY": x.r.error ? "NA" : x.r.paid_days,
          "Due Salary": x.r.due, "Basic + VDA": x.r.basic, "Other Allowance": x.r.other, "PF SALARY": x.r.pf_salary, EPF: x.epf, ESI: x.esi, Arrears: x.v.arrear, Advance: x.adv, "Salary Payable": x.payable,
        })),
      },
    ]);
  };

  const th = "overflow-hidden text-ellipsis border-b border-r px-1 py-1.5 text-[0.66rem] leading-tight font-semibold text-muted-foreground";
  const td = "overflow-hidden text-ellipsis border-b border-r px-1 py-0.5 text-right text-[0.78rem] tabular";
  const edit = "bg-amber-50/60 dark:bg-amber-500/5";
  const cols: [string, string, string][] = [
    ["Card", "Card no / Employee ID", "4%"], ["Name", "Name · department", "11%"], ["Rate", "Salary rate (gross)", "5.5%"],
    ["WD", "Working days", "4%"], ["EL", "EL taken", "3.5%"], ["CL", "CL taken", "3.5%"], ["HLD", "Paid holidays", "3.5%"], ["Paid", "Paid days", "4%"],
    ["Basic", "Basic + VDA earned", "5.5%"], ["HRA", "HRA earned", "5%"], ["Other", "Other allowance earned", "5.5%"], ["Due", "Due salary", "6%"],
    ["Prod.", "Production earnings (piece-rate)", "6%"], ["PF sal.", "PF salary", "5.5%"], ["EPF", "EPF (employee)", "4.5%"], ["ESI", "ESI (employee)", "4%"],
    ["Adv.", "Advance", "5%"], ["Arrear", "Arrear", "5%"], ["Payable", "Salary payable", "6.5%"], ["", "How it's calculated", "2.5%"],
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Employees" value={view.length} icon={Users} tone="navy" loading={loading} hint={`÷ ${view[0]?.v.divisor ?? "—"} days this month`} />
        <StatCard label="Due salary" value={fmtMoney(totals.due)} icon={Wallet} tone="blue" loading={loading} />
        <StatCard label="EPF" value={fmtMoney(totals.epf)} icon={Wallet} tone="violet" loading={loading} />
        <StatCard label="ESI" value={fmtMoney(totals.esi)} icon={Wallet} tone="cyan" loading={loading} />
        <StatCard label="Advance" value={fmtMoney(totals.adv)} icon={Wallet} tone="amber" loading={loading} />
        <StatCard label="Salary payable" value={fmtMoney(totals.pay)} icon={Wallet} tone="green" loading={loading} hint={errors ? `${errors} row(s) with errors` : undefined} />
      </div>

      <Section
        title={`Salary sheet · ${fmtMonth(run.month, true)}`}
        description={editable ? "Yellow cells can be typed; every figure recalculates. Click ⓘ to see how a row is calculated." : "Approved — read only. Click ⓘ to see how a row is calculated."}
        contentClassName="p-0"
        actions={
          <>
            {editable && (
              <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                <Upload /> Import sheet
              </Button>
            )}
            <ExportMenu entity="salary sheet" disabled={!view.length} onExcel={exportSheet} />
            {editable && (
              <Button size="sm" disabled={!changed.length || save.isPending} onClick={() => save.mutate(undefined)}>
                <Save /> Save{changed.length ? ` (${changed.length})` : ""}
              </Button>
            )}
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-3">
          <Field label="Search"><SearchInput value={search} onChange={setSearch} placeholder="Name or card no" /></Field>
          <Field label="Department"><SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" /></Field>
          <Field label="Pay type"><SelectField value={kind} onChange={setKind} allLabel="Monthly + piece-rate" options={[{ value: "monthly", label: "Monthly (SALARY)" }, { value: "piece_rate", label: "Piece-rate (WAGES)" }]} /></Field>
        </div>
        {errors > 0 && (
          <p className="flex items-center gap-2 border-b bg-red-50 px-4 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
            <AlertTriangle className="size-4" /> {errors} row(s) have more paid days than the month — fix them before approving.
          </p>
        )}
        {!view.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{loading ? "Loading…" : `Process the payroll to build the salary sheet${editable ? ", or import the month's salary sheet" : ""}.`}</p>
        ) : (
          <div className="scrollbar-thin max-h-[70vh] overflow-auto">
            <table className="w-full min-w-[60rem] table-fixed border-separate border-spacing-0">
              <colgroup>{cols.map(([k, , w], i) => <col key={k + i} style={{ width: w }} />)}</colgroup>
              <thead className="sticky top-0 z-20 bg-muted">
                <tr>{cols.map(([k, full], i) => <th key={k + i} className={cn(th, i < 2 ? "text-left" : "text-right")} title={full}>{k}</th>)}</tr>
              </thead>
              <tbody>
                {view.map(({ s, e, v, r, epf, esi, payable, adv }) => {
                  const id = s.employee_id;
                  // An approved payslip (single employee approved early) is final.
                  const rowEdit = editable && s.status !== "approved" && s.status !== "paid";
                  const pr = v.kind === "piece_rate";
                  const setDays = (k: (typeof DAY_KEYS)[number]) => (n: number) => setPatch(id, { [k]: n, days_source: "manual" });
                  return (
                    <tr key={id} className={cn("hover:[&>td]:bg-muted/40", drafts[id] && "[&>td]:bg-blue-50/50 dark:[&>td]:bg-blue-500/5", r.error && "[&>td]:bg-red-50 dark:[&>td]:bg-red-500/10")}>
                      <td className={cn(td, "text-left font-mono text-[0.72rem]")}>{e?.employee_code}</td>
                      <td className={cn(td, "text-left")}>
                        <p className="truncate font-medium" title={e?.full_name}>{e?.full_name}</p>
                        <p className="truncate text-[0.66rem] text-muted-foreground">{v.department ?? "—"}{pr ? " · piece-rate" : ""}</p>
                      </td>
                      <td className={td}>{fmtMoney(v.rate).replace("₹", "")}</td>
                      {DAY_KEYS.map((k) => (
                        <td key={k} className={cn(td, rowEdit && edit, "p-0")}>
                          <NumCell label={`${k} for ${e?.full_name}`} value={v[k]} onChange={setDays(k)} disabled={!rowEdit} />
                          {k === "working_days" && !!v.late_cut && v.days_source !== "manual" && !drafts[id]?.days_source && (
                            <span className="block px-1 text-right text-[0.6rem] leading-none text-amber-700 dark:text-amber-400" title={`${v.late_marks} late marks cut ${v.late_cut} day`}>late −{v.late_cut}</span>
                          )}
                        </td>
                      ))}
                      <td className={cn(td, "font-medium", r.error && "text-red-700")} title={r.error ?? undefined}>{r.error ? "NA" : r.paid_days}</td>
                      <td className={td}>{r.basic}</td>
                      <td className={td}>{r.hra}</td>
                      <td className={td}>{r.other}</td>
                      <td className={cn(td, "font-medium")}>{r.due}</td>
                      <td className={cn(td, pr && rowEdit && edit, "p-0")}>
                        {pr ? <NumCell label={`Production for ${e?.full_name}`} value={v.earn_wages} onChange={(n) => setPatch(id, { earn_wages: n })} disabled={!rowEdit} wide /> : <span className="px-1 text-muted-foreground/50">—</span>}
                      </td>
                      <td className={td}>{r.pf_salary}</td>
                      <td className={cn(td, v.epf_override != null && "text-amber-700")}>{epf}</td>
                      <td className={cn(td, v.esi_override != null && "text-amber-700")}>{esi}</td>
                      {v.advance_paid ? (
                        <td
                          className={cn(td, "font-medium text-amber-700 dark:text-amber-400")}
                          title={`Advance Pay ${fmtMoney(v.advance_paid)}${Number(v.advance) ? ` + typed ${fmtMoney(Number(v.advance))}` : ""} — change it in Advance Pay`}
                          aria-label={`Advance for ${e?.full_name}: ${adv}`}
                        >
                          {adv}
                        </td>
                      ) : (
                        <td className={cn(td, rowEdit && edit, "p-0")}><NumCell label={`Advance for ${e?.full_name}`} value={v.advance} onChange={(n) => setPatch(id, { advance: n })} disabled={!rowEdit} /></td>
                      )}
                      <td className={cn(td, rowEdit && edit, "p-0")}><NumCell label={`Arrear for ${e?.full_name}`} value={v.arrear} onChange={(n) => setPatch(id, { arrear: n })} disabled={!rowEdit} /></td>
                      <td className={cn(td, "font-semibold text-emerald-700 dark:text-emerald-400")}>{payable}</td>
                      <td className={cn(td, "p-0 text-center")}>
                        <button type="button" className="inline-flex size-6 items-center justify-center rounded text-brand-blue hover:bg-secondary" onClick={() => setHow(id)} aria-label={`How ${e?.full_name}'s salary is calculated`} title="How it's calculated">
                          <Info className="size-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0 z-10 bg-muted text-[0.72rem] font-semibold">
                <tr>
                  <td className={td} />
                  <td className={cn(td, "text-left")}>Total · {view.length}</td>
                  <td className={td} colSpan={9} />
                  <td className={td}>{view.reduce((a, x) => a + x.r.due, 0)}</td>
                  <td className={td} />
                  <td className={td}>{view.reduce((a, x) => a + x.r.pf_salary, 0)}</td>
                  <td className={td}>{totals.epf}</td>
                  <td className={td}>{totals.esi}</td>
                  <td className={td}>{totals.adv}</td>
                  <td className={td}>{view.reduce((a, x) => a + (Number(x.v.arrear) || 0), 0)}</td>
                  <td className={td}>{totals.pay}</td>
                  <td className={td} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {editable && changed.length > 0 && (
          <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-4 py-2">
            <Button variant="ghost" size="sm" onClick={() => setDrafts({})}><RotateCcw /> Discard changes</Button>
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(undefined)}><Save /> Save {changed.length} change(s)</Button>
          </div>
        )}
      </Section>

      {importing && <SalaryImportDialog run={run} onClose={() => setImporting(false)} />}
      <HowDialog slip={howSlip} patch={how ? patchOf(how) : {}} onPatch={(p) => how && setPatch(how, p)} onClose={() => setHow(null)} editable={editable && !!howSlip && howSlip.status !== "approved" && howSlip.status !== "paid"} />
    </div>
  );
}
