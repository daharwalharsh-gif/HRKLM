/**
 * Bonus: the company's statutory bonus sheet for a financial year (April–March), one row per
 * employee with the paid days of every month, advance due, already paid and the payable amount.
 * Month days come from approved payroll unless typed or imported; every figure recalculates live.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Calculator, CheckCircle2, Gift, Info, Loader2, RotateCcw, Save, Undo2, Upload, Users, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, FileInput, SearchInput, SelectField } from "@/components/common/form";
import { ErrorState, PageHeader, Section, StatCard } from "@/components/common/page";
import type { BonusClass, BonusRules } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { BONUS_CLASS_LABEL, computeBonus } from "@/lib/bonus";
import { buildBonusSheet } from "@/lib/bonus-export";
import { parseBonusSheet, type BonusImportParse } from "@/lib/bonus-import";
import { bonusRules } from "@/lib/constants";
import { cardNo, downloadWorkbook } from "@/lib/el-export";
import { fmtMoney, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { divisorDifferences, fyLabel, fyOf, importBonus, loadBonus, saveBonus, setBonusClass, type BonusDaySource, type BonusEntry, type BonusPatch } from "@/services/bonus";
import { matchCards } from "@/services/el";
import { NumCell } from "./salary-sheet";

const THIS_FY = fyOf(todayISO());
const FY_OPTIONS = [THIS_FY - 2, THIS_FY - 1, THIS_FY, THIS_FY + 1].map((fy) => ({ value: String(fy), label: `FY ${fyLabel(fy)}` }));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthShort = (ym: string) => MON[Number(ym.slice(5)) - 1];
const monthLong = (ym: string) => `${MON[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const CLASS_OPTIONS = (Object.keys(BONUS_CLASS_LABEL) as BonusClass[]).map((c) => ({ value: c, label: BONUS_CLASS_LABEL[c] }));
const plain = (n: number) => Math.round(n).toLocaleString("en-IN");

const SOURCE_STYLE: Record<BonusDaySource, string> = {
  register: "bg-sky-50/80 dark:bg-sky-950/30",
  payroll: "",
  draft: "italic text-amber-700 dark:text-amber-400",
  none: "text-muted-foreground/60",
};
const SOURCE_LABEL: Record<BonusDaySource, string> = {
  register: "Typed / imported",
  payroll: "Approved payroll",
  draft: "Payroll not yet approved",
  none: "No payroll yet",
};

/** One row recalculated from what is stored plus unsaved edits. */
function preview(entry: BonusEntry, patch: BonusPatch, fy: number, rules: BonusRules, offs: number[]) {
  const days = { ...entry.days };
  const source = { ...entry.source };
  for (const [ym, d] of Object.entries(patch.days ?? {})) {
    if (d == null) {
      const p = entry.payroll[ym];
      days[ym] = p ?? 0;
      source[ym] = p != null ? "payroll" : "none";
    } else {
      days[ym] = d;
      source[ym] = "register";
    }
  }
  const reg = entry.reg;
  const advance_due = patch.advance_due ?? reg?.advance_due ?? 0;
  const paid = patch.paid ?? reg?.paid ?? 0;
  const first_rate = patch.first_rate !== undefined ? patch.first_rate : reg?.first_rate ?? null;
  const revised_rate = patch.revised_rate !== undefined ? patch.revised_rate : reg?.revised_rate ?? null;
  const remarks = patch.remarks !== undefined ? patch.remarks : reg?.remarks ?? null;
  const result = computeBonus(fy, { cls: entry.cls, days, advance_due, paid, first_rate, revised_rate }, rules, offs);
  return { days, source, advance_due, paid, first_rate, revised_rate, remarks, result };
}

export function BonusPage() {
  const [tab, setTab] = useState("sheet");
  return (
    <div>
      <PageHeader icon={Gift} title="Bonus" description="Statutory bonus for every employee, month by month, as in the company bonus sheet." />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-2">
          <TabsTrigger value="sheet"><Gift /> Bonus sheet</TabsTrigger>
          <TabsTrigger value="how"><Calculator /> How it's calculated</TabsTrigger>
        </TabsList>
        <TabsContent value="sheet"><BonusSheet /></TabsContent>
        <TabsContent value="how"><BonusRulesCard /></TabsContent>
      </Tabs>
    </div>
  );
}

function BonusSheet() {
  const { company, can } = useAuth();
  const L = useLookups();
  const [fyText, setFyText] = useState(String(THIS_FY));
  const fy = Number(fyText);
  const [drafts, setDrafts] = useState<Record<string, BonusPatch>>({});
  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [cls, setCls] = useState("");
  const [status, setStatus] = useState("");
  const [how, setHow] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const editable = can("payroll", "edit");
  const canClass = can("employees", "edit");

  const q = useQuery({
    queryKey: ["bonus_register", "sheet", company?.id, fy, company?.settings?.bonus, company?.settings?.weekly_offs],
    queryFn: () => loadBonus(company!, fy),
    enabled: !!company,
    placeholderData: (prev) => prev,
  });
  const data = q.data?.fy === fy ? q.data : undefined;
  const rules = data?.rules ?? bonusRules(company?.settings);

  const setPatch = (id: string, p: BonusPatch) => setDrafts((d) => ({ ...d, [id]: { ...(d[id] ?? {}), ...p, days: { ...(d[id]?.days ?? {}), ...(p.days ?? {}) } } }));
  const changed = Object.keys(drafts);

  const view = useMemo(() => {
    if (!data) return [];
    const t = search.trim().toLowerCase();
    return data.rows
      .filter(({ employee: e, cls: c }) => (!dept || e.department_id === dept) && (!cls || (cls === "none" ? !c : c === cls)) && (!t || `${e.full_name} ${e.employee_code}`.toLowerCase().includes(t)))
      .map((entry) => ({ entry, ...preview(entry, drafts[entry.employee.id] ?? {}, fy, data.rules, data.weeklyOffs) }))
      .filter((x) => !status || (status === "payable" ? x.result.payable > 0 : status === "paid" ? !x.result.error && x.result.payable <= 0 && x.result.bonus > 0 : status === "error" ? !!x.result.error : true))
      .sort((a, b) => a.entry.employee.employee_code.localeCompare(b.entry.employee.employee_code, undefined, { numeric: true }));
  }, [data, drafts, search, dept, cls, status, fy]);

  const totals = view.reduce(
    (a, x) => ({ sal: a.sal + x.result.total_bonus_salary, bonus: a.bonus + x.result.bonus, adv: a.adv + x.advance_due, amount: a.amount + x.result.amount, paid: a.paid + x.paid, pay: a.pay + x.result.payable, days: a.days + x.result.total_days }),
    { sal: 0, bonus: 0, adv: 0, amount: 0, paid: 0, pay: 0, days: 0 },
  );
  const noClass = view.filter((x) => x.result.error).length;

  const save = useAction(() => saveBonus(fy, changed.map((employee_id) => ({ employee_id, patch: drafts[employee_id] }))), {
    success: (n) => `Bonus saved for ${n} employee(s)`,
    onSuccess: () => setDrafts({}),
  });
  const setClass = useAction(({ entry, value }: { entry: BonusEntry; value: BonusClass }) => setBonusClass(entry.employee, value), { success: "Class updated" });

  const exportSheet = () => {
    if (!data || !company) return;
    downloadWorkbook(`Bonus-Sheet-${fyLabel(fy)}`, [
      {
        name: `Bonus Sheet ${fyLabel(fy)} Payable`,
        sheet: buildBonusSheet(
          fy,
          data.months,
          data.divisors,
          view.map((x) => ({
            card: cardNo(x.entry.employee.employee_code, company.employee_code_prefix ?? ""),
            name: x.entry.employee.full_name,
            department: L.dept(x.entry.employee.department_id),
            father: x.entry.employee.father_name,
            cls: x.entry.cls ? BONUS_CLASS_LABEL[x.entry.cls] : "",
            first_rate: x.first_rate || (x.entry.cls ? rules.first_rates[x.entry.cls] : 0),
            revised_rate: x.revised_rate || (x.entry.cls ? rules.revised_rates[x.entry.cls] : 0),
            doj: x.entry.employee.date_of_joining,
            result: x.result,
            advance_due: x.advance_due,
            paid: x.paid,
            remarks: x.remarks,
          })),
          rules.percent,
        ),
      },
    ]);
  };

  const th = "overflow-hidden text-ellipsis border-b border-r px-1 py-1 text-[0.66rem] leading-tight font-semibold text-muted-foreground";
  const td = "overflow-hidden text-ellipsis border-b border-r px-1 py-0.5 text-right text-[0.78rem] tabular";
  const editCell = "bg-amber-50/60 dark:bg-amber-500/5";
  const months = data?.months ?? [];
  const howRow = view.find((x) => x.entry.employee.id === how) ?? null;

  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Employees" value={view.length} icon={Users} tone="navy" loading={!data} hint={noClass ? `${noClass} without a class` : `FY ${fyLabel(fy)}`} />
        <StatCard label="Bonus salary" value={fmtMoney(totals.sal)} icon={Wallet} tone="blue" loading={!data} hint={`${plain(totals.days)} paid days`} />
        <StatCard label={`Bonus ${rules.percent}%`} value={fmtMoney(totals.bonus)} icon={Gift} tone="violet" loading={!data} />
        <StatCard label="Advance due" value={fmtMoney(totals.adv)} icon={Wallet} tone="amber" loading={!data} />
        <StatCard label="Already paid" value={fmtMoney(totals.paid)} icon={Wallet} tone="cyan" loading={!data} />
        <StatCard label="Payable" value={fmtMoney(totals.pay)} icon={Wallet} tone="green" loading={!data} />
      </div>

      <Section
        title={`Bonus sheet · FY ${fyLabel(fy)}`}
        description={editable ? "Yellow cells can be typed; every figure recalculates. Click ⓘ to see how a row is calculated." : "Click ⓘ to see how a row is calculated."}
        contentClassName="p-0"
        actions={
          <>
            {editable && (
              <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                <Upload /> Import sheet
              </Button>
            )}
            <ExportMenu entity="bonus sheet" disabled={!view.length} onExcel={exportSheet} />
            {editable && (
              <Button size="sm" disabled={!changed.length || save.isPending} onClick={() => save.mutate(undefined)}>
                {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save{changed.length ? ` (${changed.length})` : ""}
              </Button>
            )}
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Financial year">
            <SelectField value={fyText} onChange={(v) => { setFyText(v || String(THIS_FY)); setDrafts({}); }} options={FY_OPTIONS} />
          </Field>
          <Field label="Search"><SearchInput value={search} onChange={setSearch} placeholder="Name or card no" /></Field>
          <Field label="Department"><SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" /></Field>
          <Field label="Class"><SelectField value={cls} onChange={setCls} allLabel="All classes" options={[...CLASS_OPTIONS, { value: "none", label: "No class set" }]} /></Field>
          <Field label="Status"><SelectField value={status} onChange={setStatus} allLabel="Everyone" options={[{ value: "payable", label: "Bonus to pay" }, { value: "paid", label: "Fully paid" }, { value: "error", label: "Class missing" }]} /></Field>
        </div>
        {noClass > 0 && (
          <p className="flex items-center gap-2 border-b bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="size-4" /> {noClass} employee(s) have no class (Skilled / Semi-skilled / Unskilled), so no bonus is worked out for them. Pick one in the Class column.
          </p>
        )}
        {!view.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{!data ? "Loading…" : "Nobody matches these filters."}</p>
        ) : (
          <div className="scrollbar-thin max-h-[70vh] overflow-auto">
            <table className="w-full min-w-[66rem] table-fixed border-separate border-spacing-0">
              <colgroup>
                <col style={{ width: "3.5%" }} />
                <col style={{ width: "9%" }} />
                <col style={{ width: "7.5%" }} />
                {months.map((ym) => <col key={ym} style={{ width: "3.4%" }} />)}
                <col style={{ width: "4%" }} />
                <col style={{ width: "6%" }} />
                <col style={{ width: "5%" }} />
                <col style={{ width: "5%" }} />
                <col style={{ width: "5%" }} />
                <col style={{ width: "5%" }} />
                <col style={{ width: "5.5%" }} />
                <col style={{ width: "2.2%" }} />
              </colgroup>
              <thead className="sticky top-0 z-20 bg-muted">
                <tr>
                  <th className={cn(th, "text-left")} title="Card no / Employee ID">Card</th>
                  <th className={cn(th, "text-left")}>Name · department</th>
                  <th className={cn(th, "text-left")} title="EMP TYPE: decides the wage rate">Class</th>
                  {months.map((ym) => (
                    <th key={ym} className={cn(th, "text-right")} title={`${monthLong(ym)}: paid days (divided by ${data?.divisors[ym]})`}>
                      {monthShort(ym)}
                      <span className="block text-[0.6rem] font-normal">÷{data?.divisors[ym]}</span>
                    </th>
                  ))}
                  <th className={cn(th, "text-right")} title="Total paid days">Days</th>
                  <th className={cn(th, "text-right")} title="Total bonus salary">Bonus sal.</th>
                  <th className={cn(th, "text-right")} title={`Bonus ${rules.percent}%`}>{rules.percent}%</th>
                  <th className={cn(th, "text-right")} title="Advance due">Adv. due</th>
                  <th className={cn(th, "text-right")} title="Bonus amount after advance">Amount</th>
                  <th className={cn(th, "text-right")} title="Already paid">Paid</th>
                  <th className={cn(th, "text-right")} title="Payable amount">Payable</th>
                  <th className={th} title="How it's calculated" />
                </tr>
              </thead>
              <tbody>
                {view.map((x) => {
                  const e = x.entry.employee;
                  const id = e.id;
                  return (
                    <tr key={id} className={cn("hover:[&>td]:bg-muted/40", drafts[id] && "[&>td]:bg-blue-50/50 dark:[&>td]:bg-blue-500/5")}>
                      <td className={cn(td, "text-left font-mono text-[0.72rem]")}>{e.employee_code}</td>
                      <td className={cn(td, "text-left")}>
                        <p className="truncate font-medium" title={e.full_name}>{e.full_name}</p>
                        <p className="truncate text-[0.66rem] text-muted-foreground">{L.dept(e.department_id)}</p>
                      </td>
                      <td className={cn(td, "p-0 text-left", !x.entry.cls && "bg-red-50 dark:bg-red-500/10")}>
                        {canClass ? (
                          <select
                            aria-label={`Class of ${e.full_name}`}
                            value={x.entry.cls ?? ""}
                            disabled={setClass.isPending}
                            onChange={(ev) => ev.target.value && setClass.mutate({ entry: x.entry, value: ev.target.value as BonusClass })}
                            className="h-7 w-full cursor-pointer rounded border border-transparent bg-transparent px-0.5 text-[0.72rem] outline-none hover:border-input focus:border-brand-blue"
                          >
                            {!x.entry.cls && <option value="">— pick —</option>}
                            {CLASS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        ) : (
                          <span className="px-1 text-[0.72rem]">{x.entry.cls ? BONUS_CLASS_LABEL[x.entry.cls] : "—"}</span>
                        )}
                      </td>
                      {months.map((ym) => (
                        <td key={ym} className={cn(td, "p-0", editable && x.source[ym] !== "register" && editCell, SOURCE_STYLE[x.source[ym]])} title={SOURCE_LABEL[x.source[ym]]}>
                          <NumCell label={`${monthLong(ym)} days for ${e.full_name}`} value={x.days[ym]} onChange={(n) => setPatch(id, { days: { [ym]: n } })} disabled={!editable} />
                        </td>
                      ))}
                      <td className={cn(td, "font-medium")}>{x.result.total_days}</td>
                      <td className={td}>{plain(x.result.total_bonus_salary)}</td>
                      <td className={cn(td, "font-medium")}>{plain(x.result.bonus)}</td>
                      <td className={cn(td, editable && editCell, "p-0")}><NumCell label={`Advance due for ${e.full_name}`} value={x.advance_due} onChange={(n) => setPatch(id, { advance_due: n })} disabled={!editable} /></td>
                      <td className={td}>{plain(x.result.amount)}</td>
                      <td className={cn(td, editable && editCell, "p-0")}><NumCell label={`Already paid to ${e.full_name}`} value={x.paid} onChange={(n) => setPatch(id, { paid: n })} disabled={!editable} /></td>
                      <td className={cn(td, "font-semibold", x.result.error ? "text-red-700" : x.result.payable < 0 ? "text-red-700" : "text-emerald-700 dark:text-emerald-400")} title={x.result.error ?? undefined}>
                        {x.result.error ? "—" : plain(x.result.payable)}
                      </td>
                      <td className={cn(td, "p-0 text-center")}>
                        <button type="button" className="inline-flex size-6 items-center justify-center rounded text-brand-blue hover:bg-secondary" onClick={() => setHow(id)} aria-label={`How ${e.full_name}'s bonus is calculated`} title="How it's calculated">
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
                  <td className={td} />
                  {months.map((ym) => <td key={ym} className={td}>{plain(view.reduce((a, x) => a + (x.days[ym] || 0), 0))}</td>)}
                  <td className={td}>{plain(totals.days)}</td>
                  <td className={td}>{plain(totals.sal)}</td>
                  <td className={td}>{plain(totals.bonus)}</td>
                  <td className={td}>{plain(totals.adv)}</td>
                  <td className={td}>{plain(totals.amount)}</td>
                  <td className={td}>{plain(totals.paid)}</td>
                  <td className={td}>{plain(totals.pay)}</td>
                  <td className={td} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="size-3 rounded-sm border bg-card" /> From approved payroll</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-3 rounded-sm border italic text-amber-700">7</span> Payroll not yet approved</span>
            <span className="inline-flex items-center gap-1.5"><span className={cn("size-3 rounded-sm border", SOURCE_STYLE.register)} /> Typed or imported</span>
          </div>
          {editable && changed.length > 0 && (
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDrafts({})}><RotateCcw /> Discard changes</Button>
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(undefined)}><Save /> Save {changed.length} change(s)</Button>
            </div>
          )}
        </div>
      </Section>

      {howRow && data && (
        <BonusHowDialog
          row={howRow}
          fy={fy}
          rules={rules}
          editable={editable}
          onPatch={(p) => setPatch(howRow.entry.employee.id, p)}
          onClose={() => setHow(null)}
          deptName={L.dept(howRow.entry.employee.department_id)}
        />
      )}
      {importing && <BonusImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}

type Row = ReturnType<typeof preview> & { entry: BonusEntry };

function BonusHowDialog({ row, fy, rules, editable, onPatch, onClose, deptName }: { row: Row; fy: number; rules: BonusRules; editable: boolean; onPatch: (p: BonusPatch) => void; onClose: () => void; deptName: string }) {
  const e = row.entry.employee;
  const r = row.result;
  const c = row.entry.cls;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Calculator className="size-5 text-brand-blue" /> How the bonus is calculated</DialogTitle>
          <DialogDescription>{e.full_name} · {e.employee_code} · {deptName} · FY {fyLabel(fy)}</DialogDescription>
        </DialogHeader>
        {r.error ? (
          <p className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-500/10"><AlertTriangle className="size-4" /> {r.error}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5 text-xs">
              <Badge variant="secondary">{BONUS_CLASS_LABEL[c!]}</Badge>
              <Badge variant="secondary">Apr–{MON[(rules.revised_from_month + 10) % 12]}: {fmtMoney(row.first_rate || rules.first_rates[c!])}{row.first_rate ? " (typed)" : ""}</Badge>
              <Badge variant="secondary">{MON[rules.revised_from_month - 1]}–Mar: {fmtMoney(row.revised_rate || rules.revised_rates[c!])}{row.revised_rate ? " (typed)" : ""}</Badge>
            </div>
            <div className="overflow-hidden rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Month</th>
                    <th className="px-3 py-1.5 text-right font-medium">Paid days</th>
                    <th className="px-3 py-1.5 text-left font-medium">From</th>
                    <th className="px-3 py-1.5 text-right font-medium">Rate ÷ days</th>
                    <th className="px-3 py-1.5 text-right font-medium">Bonus salary</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {r.months.map((m) => {
                    const src = row.source[m.ym];
                    const back = src === "register" && row.entry.payroll[m.ym] != null;
                    return (
                      <tr key={m.ym}>
                        <td className="px-3 py-1">{monthLong(m.ym)}</td>
                        <td className="px-3 py-1 text-right tabular">{m.days}</td>
                        <td className="px-3 py-1 text-xs text-muted-foreground">
                          {SOURCE_LABEL[src]}
                          {back && editable && (
                            <button type="button" className="ml-2 inline-flex items-center gap-1 text-brand-blue hover:underline" onClick={() => onPatch({ days: { [m.ym]: null } })}>
                              <Undo2 className="size-3" /> use payroll ({row.entry.payroll[m.ym]})
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-1 text-right text-xs text-muted-foreground tabular">{plain(m.rate)} ÷ {m.divisor} × {m.days}</td>
                        <td className="px-3 py-1 text-right tabular">{plain(m.bonus_salary)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ol className="divide-y rounded-lg border">
              {r.steps.slice(-4).map((s) => (
                <li key={s.label} className={cn("grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-baseline gap-3 px-3 py-2 text-sm", s.label === "Payable" && "bg-emerald-50 font-semibold dark:bg-emerald-500/10")}>
                  <span className="font-medium">{s.label}</span>
                  <span className="text-xs text-muted-foreground">{s.formula}</span>
                  <span className="tabular">{s.value}</span>
                </li>
              ))}
            </ol>
          </>
        )}
        <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2">
          <Field label="1st wages (Apr–Sep), typed" hint="Blank = the class rate">
            <Input type="number" disabled={!editable} value={row.first_rate ?? ""} placeholder={c ? String(rules.first_rates[c]) : ""} onChange={(ev) => onPatch({ first_rate: ev.target.value === "" ? null : Number(ev.target.value) })} />
          </Field>
          <Field label="2nd wages (Oct–Mar), typed" hint="Blank = the class rate">
            <Input type="number" disabled={!editable} value={row.revised_rate ?? ""} placeholder={c ? String(rules.revised_rates[c]) : ""} onChange={(ev) => onPatch({ revised_rate: ev.target.value === "" ? null : Number(ev.target.value) })} />
          </Field>
          <Field label="Remarks" className="sm:col-span-2">
            <Input disabled={!editable} value={row.remarks ?? ""} onChange={(ev) => onPatch({ remarks: ev.target.value })} />
          </Field>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Plain-language rules of the bonus sheet with the company's current values. */
export function BonusRulesCard() {
  const { company } = useAuth();
  const r = bonusRules(company?.settings);
  const revised = MON[r.revised_from_month - 1];
  const custom = Object.entries(r.divisors).sort(([a], [b]) => a.localeCompare(b));
  const rows: [string, string][] = [
    ["Class", "The employee's skill level: Skilled, Semi-skilled or Unskilled (Highly skilled is paid at the Skilled rate)"],
    ["Wage per month", `The class's minimum wage: the 1st wages for April to ${MON[(r.revised_from_month + 10) % 12]}, the 2nd (revised) wages from ${revised} to March. A wage typed for one employee replaces the class rate.`],
    ["Paid days", "The month's paid days from the salary sheet (working days + EL + CL + holidays). Typed or imported days replace them."],
    ["Bonus salary of a month", "round(wage ÷ days in the month without Sundays × paid days)"],
    ["Total bonus salary", "Sum of the 12 months, April to March"],
    [`Bonus ${r.percent}%`, `round up(total bonus salary × ${r.percent}%)`],
    ["Bonus amount", "max(bonus − advance due, 0)"],
    ["Payable", "Bonus amount − already paid"],
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Section dense title="How bonus is calculated" description="Same rules as the company bonus sheet">
        <dl className="grid gap-y-1.5 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[10rem_minmax(0,1fr)] gap-2">
              <dt className="font-medium">{k}</dt>
              <dd className="text-muted-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section dense title="Wage rates" description="Change them under Company Settings → Payroll">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr><th className="py-1 text-left font-medium">Class</th><th className="py-1 text-right font-medium">1st wages</th><th className="py-1 text-right font-medium">2nd wages</th></tr>
          </thead>
          <tbody className="divide-y">
            {CLASS_OPTIONS.map((o) => (
              <tr key={o.value}>
                <td className="py-1">{o.label}</td>
                <td className="py-1 text-right tabular">{fmtMoney(r.first_rates[o.value])}</td>
                <td className="py-1 text-right tabular">{fmtMoney(r.revised_rates[o.value])}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {custom.length > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">Days in month set by hand: {custom.map(([ym, d]) => `${monthLong(ym)} = ${d}`).join(", ")}</p>
        )}
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Import the bonus sheet                                              */
/* ------------------------------------------------------------------ */

function BonusImportDialog({ onClose }: { onClose: () => void }) {
  const actor = useActor();
  const { reload } = useAuth();
  const L = useLookups();
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<BonusImportParse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [months, setMonths] = useState<Set<string>>(new Set());
  const [opts, setOpts] = useState({ amounts: true, classes: true, divisors: false });
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof importBonus>> | null>(null);

  const pick = async (f: File | null) => {
    setFile(f);
    setParsed(null);
    setParseError(null);
    setResult(null);
    if (!f) return;
    try {
      const p = parseBonusSheet(await f.arrayBuffer());
      setParsed(p);
      setMonths(new Set(p.months_complete));
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "Could not read the file.");
    }
  };
  const match = useMemo(() => (parsed ? matchCards(parsed, actor.company, L.directory) : null), [parsed, actor.company, L.directory]);
  const diffs = useMemo(() => (parsed ? divisorDifferences(parsed, actor.company.settings.weekly_offs) : []), [parsed, actor.company.settings.weekly_offs]);
  const run = useAction(
    () => importBonus(actor, parsed!, { months: [...months].sort(), ...opts }, (d, t) => setProgress(t ? Math.round((d / t) * 100) : 100)),
    {
      success: (r) => `Bonus ${fyLabel(r.fy)} imported for ${r.matched} employee(s)`,
      onSuccess: (r) => {
        setResult(r);
        if (r.divisors) void reload();
      },
    },
  );
  const blocked = !parsed || parsed.errors.length > 0 || !match?.matched.length;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import bonus sheet</DialogTitle>
          <DialogDescription>Upload the bonus sheet (Emp Id, EMP TYPE, a Working Days column under each month, Advance Due, Paid).</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
              <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" />
              <div className="text-sm">
                <p className="font-medium">Imported FY {fyLabel(result.fy)} for {result.matched} employee(s)</p>
                <p className="text-muted-foreground">{result.classChanges} class change(s){result.divisors ? `, ${result.divisors} month day count(s) kept from the sheet` : ""}.</p>
              </div>
            </div>
            {result.unmatched.length > 0 && <Unmatched cards={result.unmatched} />}
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <FileInput value={file} onChange={(f) => void pick(f as File | null)} accept=".xlsx,.xls" label="Choose the bonus sheet" />
            {parseError && <p className="text-sm text-destructive">{parseError}</p>}
            {parsed && (
              <>
                {parsed.errors.length > 0 && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <p className="font-medium text-destructive">The sheet can't be imported</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{parsed.errors.map((e) => <li key={e}>{e}</li>)}</ul>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <MiniStat label="Year" value={parsed.fy_start != null ? fyLabel(parsed.fy_start) : "—"} />
                  <MiniStat label="Rows" value={parsed.rows.length} />
                  <MiniStat label="Matched" value={match?.matched.length ?? 0} tone="text-emerald-700 dark:text-emerald-400" />
                  <MiniStat label="Not matched" value={match?.unmatched.length ?? 0} tone={match?.unmatched.length ? "text-amber-700 dark:text-amber-400" : undefined} />
                </div>
                {match && match.unmatched.length > 0 && <Unmatched cards={match.unmatched} />}
                {parsed.warnings.length > 0 && (
                  <details className="rounded-lg border p-3 text-xs">
                    <summary className="cursor-pointer font-medium">{parsed.warnings.length} warning(s)</summary>
                    <ul className="mt-2 list-disc space-y-0.5 pl-5">{parsed.warnings.slice(0, 30).map((w) => <li key={w}>{w}</li>)}</ul>
                  </details>
                )}
                <div className="space-y-3 rounded-lg border p-3">
                  <p className="text-sm font-medium">Months to take from the sheet</p>
                  <p className="-mt-2 text-xs text-muted-foreground">Months left out keep using the payroll's paid days. A month filled for only a few employees is not ticked.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {parsed.months.map((ym) => {
                      const on = months.has(ym);
                      const has = parsed.months_with_data.includes(ym);
                      return (
                        <button
                          key={ym}
                          type="button"
                          disabled={!has}
                          onClick={() => setMonths((s) => { const x = new Set(s); if (x.has(ym)) x.delete(ym); else x.add(ym); return x; })}
                          className={cn("rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-40", on ? "border-brand-blue bg-brand-blue text-white" : "bg-card text-muted-foreground hover:bg-secondary")}
                          aria-pressed={on}
                          title={has ? `${parsed.month_counts[ym]} employee(s) have days` : "No figures in the sheet"}
                        >
                          {monthShort(ym)} {ym.slice(2, 4)}
                          {has && !parsed.months_complete.includes(ym) && <span className="ml-1 font-normal opacity-80">({parsed.month_counts[ym]})</span>}
                        </button>
                      );
                    })}
                  </div>
                  <Option label="Advance due, paid, typed wages and remarks" checked={opts.amounts} onChange={(v) => setOpts((o) => ({ ...o, amounts: v }))} />
                  <Option label="Set each employee's class from EMP TYPE" hint="Updates the skill level where it differs." checked={opts.classes} onChange={(v) => setOpts((o) => ({ ...o, classes: v }))} />
                  {diffs.length > 0 && (
                    <Option
                      label="Use the sheet's days for these months"
                      hint={`The sheet divides ${diffs.map((d) => `${monthLong(d.ym)} by ${d.sheet}`).join(" and ")}; the calendar gives ${diffs.map((d) => d.calendar).join(" and ")} (days without Sundays).`}
                      checked={opts.divisors}
                      onChange={(v) => setOpts((o) => ({ ...o, divisors: v }))}
                    />
                  )}
                </div>
                {run.isPending && <Progress value={progress} className="h-1.5" />}
              </>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button disabled={blocked || run.isPending} onClick={() => run.mutate(undefined)}>
                {run.isPending ? <Loader2 className="animate-spin" /> : <Upload />} Import {match?.matched.length ?? 0} employee(s)
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border bg-muted/20 px-3 py-2">
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className={cn("text-lg font-semibold tabular", tone)}>{value}</p>
    </div>
  );
}

function Option({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function Unmatched({ cards }: { cards: string[] }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
      <p className="font-medium">{cards.length} card number(s) have no matching employee</p>
      <p className="mt-1 max-h-24 overflow-y-auto font-mono text-xs break-words text-muted-foreground">{cards.join(", ")}</p>
    </div>
  );
}
