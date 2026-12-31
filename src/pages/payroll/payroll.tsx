import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowRight, Calculator, CalendarPlus, FileSpreadsheet, IndianRupee, Loader2, MoreHorizontal, Pencil, Trash2, UserRound, Users, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, SearchInput, SelectField } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, overlapsPeriod, type Period, type PeriodPreset } from "@/components/common/period-filter";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f, type DirectoryEntry } from "@/data";
import type { Payroll, SalaryStructure } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, PAYROLL_STATUSES, labelOf, payrollMethod, sheetRules } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtDateTime, fmtMoney, fmtMoneyCompact, fmtMonth, fmtNumber, monthEnd, todayISO } from "@/lib/format";
import { computeStructure, splitCtc } from "@/lib/payroll";
import { isExempt, structurePreview } from "@/lib/salary-sheet";
import { exportTablePdf, rs } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { reviseSalary, type SalaryInput } from "@/services/employees";
import { createRun, deleteRun, lockAttendance, processEmployee, processRun } from "@/services/payroll";
import { completedSteps, PAYROLL_STEPS, PayrollPipeline } from "./payroll-run";
import { ExtraWorkTab } from "./extra-work";

/* ------------------------------------------------------------------ */
/* Monthly cost chart (single series → one colour, no legend)          */
/* ------------------------------------------------------------------ */

const shortMonth = (iso: string) => fmtMonth(iso).replace(/ \d{2}(\d{2})$/, " '$1");

interface CostPoint {
  label: string;
  month: string;
  cost: number;
  net: number;
  employees: number;
}

function CostTooltip({ active, payload }: { active?: boolean; payload?: { payload: CostPoint }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-semibold text-foreground">{fmtMonth(p.month, true)}</p>
      <p className="flex items-center gap-2 text-muted-foreground">
        <span className="size-2 rounded-sm" style={{ background: "var(--chart-1)" }} /> Employer cost <span className="ml-auto pl-3 font-medium text-foreground tabular">{fmtMoney(p.cost)}</span>
      </p>
      <p className="mt-0.5 flex text-muted-foreground">
        Net payout <span className="ml-auto pl-3 font-medium text-foreground tabular">{fmtMoney(p.net)}</span>
      </p>
      <p className="mt-0.5 flex text-muted-foreground">
        Employees <span className="ml-auto pl-3 font-medium text-foreground tabular">{p.employees}</span>
      </p>
    </div>
  );
}

function CostChart({ runs }: { runs: Payroll[] }) {
  const data: CostPoint[] = [...runs]
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-12)
    .map((r) => ({ label: shortMonth(r.month), month: r.month, cost: Number(r.total_employer_cost) || 0, net: Number(r.total_net) || 0, employees: r.employee_count }));
  return (
    <div className="h-[260px] w-full" role="img" aria-label="Monthly payroll cost for the last 12 payroll runs">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} stroke="var(--border)" strokeWidth={1} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} dy={6} />
          <YAxis tickFormatter={(v: number) => fmtMoneyCompact(v)} tickLine={false} axisLine={false} width={64} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
          <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <CostTooltip active={p.active} payload={p.payload as unknown as { payload: CostPoint }[]} />} />
          <Bar dataKey="cost" fill="var(--chart-1)" radius={[4, 4, 0, 0]} maxBarSize={24} activeBar={{ fill: "var(--chart-1)", opacity: 0.85 }} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Salary revision dialog                                              */
/* ------------------------------------------------------------------ */

type Draft = { [K in "ctc_annual" | "basic" | "hra" | "conveyance" | "special_allowance" | "other_allowances" | "tds"]: string } & {
  pf_applicable: boolean;
  esi_applicable: boolean;
  pt_applicable: boolean;
  effective_from: string;
  remarks: string;
};

const fromStructure = (s: SalaryStructure | null): Draft => ({
  ctc_annual: s ? String(s.ctc_annual) : "",
  basic: s ? String(s.basic) : "",
  hra: s ? String(s.hra) : "",
  conveyance: s ? String(s.conveyance) : "",
  special_allowance: s ? String(s.special_allowance) : "",
  other_allowances: s ? String(s.other_allowances) : "",
  tds: s ? String(s.tds) : "0",
  pf_applicable: s?.pf_applicable ?? true,
  esi_applicable: s?.esi_applicable ?? true,
  pt_applicable: s?.pt_applicable ?? true,
  effective_from: todayISO(),
  remarks: "",
});

const COMPONENT_KEYS: (keyof Draft)[] = ["basic", "hra", "conveyance", "special_allowance", "other_allowances", "tds"];

function ReviseSalaryDialog(props: { target: { emp: DirectoryEntry; current: SalaryStructure | null } | null; onClose: () => void }) {
  const { company } = useAuth();
  return payrollMethod(company?.settings) === "sheet" ? <SheetSalaryDialog {...props} /> : <StandardSalaryDialog {...props} />;
}

/**
 * Salary sheet method: Salary rate, Basic + VDA and HRA as in the company sheet; Other allowance
 * is the rest. EPF / ESI follow the employee's UAN / ESIC; CTC updates live.
 */
function SheetSalaryDialog({ target, onClose }: { target: { emp: DirectoryEntry; current: SalaryStructure | null } | null; onClose: () => void }) {
  const actor = useActor();
  const L = useLookups();
  const rules = sheetRules(actor.company?.settings);
  const empty = { rate: "", basic: "", hra: "", effective_from: todayISO(), remarks: "" };
  const [d, setD] = useState(empty);
  const [key, setKey] = useState<string | null>(null);
  if (target && key !== target.emp.id) {
    setKey(target.emp.id);
    const c = target.current;
    setD({ rate: c ? String(c.gross_monthly) : "", basic: c ? String(c.basic) : "", hra: c ? String(c.hra) : "", effective_from: todayISO(), remarks: "" });
  } else if (!target && key !== null) setKey(null);
  const fin = useQuery({
    queryKey: ["employee_financials", "one", target?.emp.id],
    queryFn: async () => (await db.list("employee_financials", { filters: [f.eq("employee_id", target!.emp.id)] })).rows[0] ?? null,
    enabled: !!target,
  });
  const n = (v: string) => (v === "" ? 0 : Number(v) || 0);
  const rate = n(d.rate);
  const basic = n(d.basic);
  const hra = n(d.hra);
  const other = rate - basic - hra;
  const department = L.dept(target?.emp.department_id);
  const uan = fin.data?.uan_number ?? null;
  const esic = fin.data?.esic_number ?? null;
  const preview = structurePreview({ rate, basic_rate: basic, hra_rate: hra, uan, esic, department }, rules);
  const act = useAction((x: { id: string; s: SalaryInput }) => reviseSalary(actor, x.id, x.s), {
    success: "Salary saved – previous structure kept in history",
    onSuccess: onClose,
  });
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setD({ ...d, [k]: e.target.value });
  const invalid = !(rate > 0) || !(basic > 0) || other < 0 || !d.effective_from;
  const save = () =>
    target &&
    act.mutate({
      id: target.emp.id,
      s: {
        basic,
        hra,
        conveyance: 0,
        special_allowance: 0,
        other_allowances: other,
        tds: 0,
        pf_applicable: preview.epf > 0,
        esi_applicable: preview.esi > 0,
        pt_applicable: false,
        effective_from: d.effective_from,
        remarks: d.remarks.trim() || null,
        uan,
        esic,
        department,
      },
    });
  const rows: [string, number, string?, string?][] = [
    ["Salary rate (gross)", rate],
    ["EPF (employee)", preview.epf, "-", preview.pf_reason],
    ["ESI (employee)", preview.esi, "-", preview.esi_reason],
  ];
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && !act.isPending && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{target?.current ? "Revise salary" : "Set salary"}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex items-center gap-2">
              {target && <EmployeeAvatar name={target.emp.full_name} photo={target.emp.photo_url} size={22} />}
              <span>
                {target?.emp.full_name} · {target?.emp.employee_code} · {department} · {L.desig(target?.emp.designation_id)}
              </span>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_280px]">
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Salary rate (gross)" required htmlFor="sr-rate" hint="Monthly, as in the salary sheet's Salary Rate column">
                <Input id="sr-rate" type="number" min={0} step="any" value={d.rate} onChange={set("rate")} />
              </Field>
              <Field label="Basic + VDA rate" required htmlFor="sr-basic">
                <Input id="sr-basic" type="number" min={0} step="any" value={d.basic} onChange={set("basic")} />
              </Field>
              <Field
                label="HRA rate"
                htmlFor="sr-hra"
                hint={
                  <button type="button" className="text-brand-blue hover:underline" onClick={() => setD({ ...d, hra: String(Math.round(basic * 0.4)) })} disabled={!(basic > 0)}>
                    Set to 40% of Basic ({fmtMoney(Math.round(basic * 0.4))})
                  </button>
                }
              >
                <Input id="sr-hra" type="number" min={0} step="any" value={d.hra} onChange={set("hra")} />
              </Field>
              <Field label="Other allowance rate" hint="Salary rate − Basic + VDA − HRA (calculated)">
                <Input value={String(other)} readOnly className={cn("bg-muted/50", other < 0 && "border-red-400 text-red-600")} aria-label="Other allowance rate" />
              </Field>
            </div>
            {other < 0 && <p className="text-xs text-red-600">Basic + VDA and HRA are more than the salary rate.</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
              <Field label="Effective from" required htmlFor="sr-eff">
                <Input id="sr-eff" type="date" value={d.effective_from} onChange={set("effective_from")} />
              </Field>
              <Field label="Remarks" htmlFor="sr-rem">
                <Textarea id="sr-rem" rows={1} value={d.remarks} onChange={set("remarks")} placeholder="e.g. Minimum wage revision Oct 2026" />
              </Field>
            </div>
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              UAN {uan ? <span className="font-medium text-foreground">{isExempt(uan) ? "EXMP." : "on file"}</span> : <span className="font-medium text-foreground">not on file</span>} · ESIC{" "}
              {esic ? <span className="font-medium text-foreground">{isExempt(esic) ? "EXMP." : "on file"}</span> : <span className="font-medium text-foreground">not on file</span>} — change them on the employee's profile.
            </p>
          </div>
          <div className="rounded-xl border bg-muted/30 p-4">
            <p className="mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Live calculation · full month</p>
            <dl className="space-y-2 text-sm">
              {rows.map(([k, v, sign, why]) => (
                <div key={k}>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="tabular">{sign && v ? "− " : ""}{fmtMoney(v)}</dd>
                  </div>
                  {why && <p className="text-[11px] text-muted-foreground/80">{why}</p>}
                </div>
              ))}
              <div className="flex justify-between gap-2 border-t pt-2 font-semibold">
                <dt>Salary payable</dt>
                <dd className="tabular text-emerald-700 dark:text-emerald-400">{fmtMoney(preview.net)}</dd>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <dt>Employer PF + ESI</dt>
                <dd className="tabular">{fmtMoney(preview.employer_pf + preview.employer_esi)}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t pt-2">
                <dt className="font-medium">Annual CTC</dt>
                <dd className="font-semibold tabular">{fmtMoney(preview.ctc_annual)}</dd>
              </div>
            </dl>
            {target?.current && target.current.gross_monthly > 0 && (
              <p className="mt-3 text-xs text-muted-foreground">
                Current rate {fmtMoney(target.current.gross_monthly)} (since {fmtDate(target.current.effective_from)})
                <span className={cn("ml-1 font-medium", rate >= target.current.gross_monthly ? "text-emerald-700 dark:text-emerald-400" : "text-red-600")}>
                  {rate >= target.current.gross_monthly ? "+" : ""}
                  {(((rate - target.current.gross_monthly) / target.current.gross_monthly) * 100).toFixed(1)}%
                </span>
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={act.isPending}>Cancel</Button>
          <Button onClick={save} disabled={act.isPending || invalid}>
            {act.isPending && <Loader2 className="animate-spin" />} Save salary
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StandardSalaryDialog({ target, onClose }: { target: { emp: DirectoryEntry; current: SalaryStructure | null } | null; onClose: () => void }) {
  const actor = useActor();
  const L = useLookups();
  const ps = actor.company?.settings.payroll;
  const [d, setD] = useState<Draft>(fromStructure(null));
  const [key, setKey] = useState<string | null>(null);
  if (target && key !== target.emp.id) {
    setKey(target.emp.id);
    setD(fromStructure(target.current));
  } else if (!target && key !== null) setKey(null);
  const n = (v: string) => (v === "" ? 0 : Number(v) || 0);
  const input: SalaryInput = {
    ctc_annual: null,
    basic: n(d.basic),
    hra: n(d.hra),
    conveyance: n(d.conveyance),
    special_allowance: n(d.special_allowance),
    other_allowances: n(d.other_allowances),
    tds: n(d.tds),
    pf_applicable: d.pf_applicable,
    esi_applicable: d.esi_applicable,
    pt_applicable: d.pt_applicable,
    effective_from: d.effective_from || todayISO(),
    remarks: d.remarks.trim() || null,
  };
  const calc = ps ? computeStructure(input, ps) : null;
  const act = useAction((x: { id: string; s: SalaryInput }) => reviseSalary(actor, x.id, x.s), {
    success: "Salary structure saved – previous structure kept in history",
    onSuccess: onClose,
  });
  const split = () => {
    if (!ps || !(n(d.ctc_annual) > 0)) return;
    const b = splitCtc(n(d.ctc_annual), ps, { pf: d.pf_applicable, esi: d.esi_applicable });
    setD({ ...d, basic: String(b.basic), hra: String(b.hra), conveyance: String(b.conveyance), special_allowance: String(b.special_allowance), other_allowances: String(b.other_allowances) });
  };
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setD({ ...d, [k]: e.target.value, ...(COMPONENT_KEYS.includes(k) ? { ctc_annual: "" } : {}) });
  const money: [keyof Draft, string][] = [
    ["basic", "Basic + VDA"],
    ["hra", "HRA"],
    ["conveyance", "Conveyance"],
    ["special_allowance", "Special allowance"],
    ["other_allowances", "Other allowances"],
    ["tds", "TDS (monthly)"],
  ];
  const invalid = !(input.basic > 0) || !d.effective_from;
  const summary: [string, number | undefined, string?][] = [
    ["Monthly gross", calc?.gross_monthly],
    ["PF (employee)", calc?.pf_employee, "-"],
    ["ESI (employee)", calc?.esi_employee, "-"],
    ["Professional tax", calc?.professional_tax, "-"],
    ["TDS", input.tds, "-"],
  ];

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && !act.isPending && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{target?.current ? "Revise salary" : "Set salary structure"}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex items-center gap-2">
              {target && <EmployeeAvatar name={target.emp.full_name} photo={target.emp.photo_url} size={22} />}
              <span>
                {target?.emp.full_name} · {target?.emp.employee_code} · {L.desig(target?.emp.designation_id)}
              </span>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_260px]">
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <Field label="Target CTC (optional)" hint="Type a CTC and split it into a breakup, or edit components directly — the live CTC is on the right." htmlFor="rev-ctc">
                <Input id="rev-ctc" type="number" min={0} value={d.ctc_annual} onChange={set("ctc_annual")} placeholder={calc ? String(calc.ctc_annual) : "e.g. 360000"} />
              </Field>
              <Button type="button" variant="outline" onClick={split} disabled={!(n(d.ctc_annual) > 0)} className="sm:mb-5">
                <Calculator /> Split from CTC
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {money.map(([k, label]) => (
                <Field key={k} label={label} required={k === "basic"} htmlFor={`rev-${k}`}>
                  <Input id={`rev-${k}`} type="number" min={0} step="any" value={d[k] as string} onChange={set(k)} />
                </Field>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  ["pf_applicable", "PF applicable"],
                  ["esi_applicable", "ESI applicable"],
                  ["pt_applicable", "Professional tax"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                  {label}
                  <Switch checked={d[k]} onCheckedChange={(v) => setD({ ...d, [k]: v })} />
                </label>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
              <Field label="Effective from" required htmlFor="rev-eff">
                <Input id="rev-eff" type="date" value={d.effective_from} onChange={set("effective_from")} />
              </Field>
              <Field label="Remarks" htmlFor="rev-rem">
                <Textarea id="rev-rem" rows={1} value={d.remarks} onChange={set("remarks")} placeholder="e.g. Annual increment 8%" />
              </Field>
            </div>
          </div>
          <div className="rounded-xl border bg-muted/30 p-4">
            <p className="mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Live calculation</p>
            <dl className="space-y-2 text-sm">
              {summary.map(([k, v, sign]) => (
                <div key={k} className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="tabular">
                    {sign && v ? "− " : ""}
                    {fmtMoney(v ?? 0)}
                  </dd>
                </div>
              ))}
              <div className="flex justify-between gap-2 border-t pt-2 font-semibold">
                <dt>Net monthly</dt>
                <dd className="tabular text-emerald-700 dark:text-emerald-400">{fmtMoney(calc?.net_monthly ?? 0)}</dd>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <dt>Employer PF + ESI</dt>
                <dd className="tabular">{fmtMoney((calc?.employer_pf ?? 0) + (calc?.employer_esi ?? 0))}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t pt-2">
                <dt className="font-medium">Annual CTC</dt>
                <dd className="font-semibold tabular">{fmtMoney(calc?.ctc_annual ?? 0)}</dd>
              </div>
            </dl>
            {calc && !calc.esi_eligible && d.esi_applicable && (
              <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">Gross exceeds the ESI wage ceiling ({fmtMoney(ps?.esi_wage_ceiling)}) – ESI won't be deducted.</p>
            )}
            {target?.current && (
              <p className="mt-3 text-xs text-muted-foreground">
                Current gross {fmtMoney(target.current.gross_monthly)} (since {fmtDate(target.current.effective_from)})
                {calc && target.current.gross_monthly > 0 && (
                  <span className={cn("ml-1 font-medium", calc.gross_monthly >= target.current.gross_monthly ? "text-emerald-700 dark:text-emerald-400" : "text-red-600")}>
                    {calc.gross_monthly >= target.current.gross_monthly ? "+" : ""}
                    {(((calc.gross_monthly - target.current.gross_monthly) / target.current.gross_monthly) * 100).toFixed(1)}%
                  </span>
                )}
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={act.isPending}>
            Cancel
          </Button>
          <Button onClick={() => target && act.mutate({ id: target.emp.id, s: input })} disabled={act.isPending || invalid}>
            {act.isPending && <Loader2 className="animate-spin" />} Save structure
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Salary structures tab                                               */
/* ------------------------------------------------------------------ */

interface StructRow {
  emp: DirectoryEntry;
  s: SalaryStructure | null;
}

function StructuresTab() {
  const { can, company } = useAuth();
  const L = useLookups();
  const q = useRows("salary_structures", { filters: [f.eq("is_current", true)] });
  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [only, setOnly] = useState("");
  const [eff, setEff] = useState<Period>(ANY_PERIOD);
  const [target, setTarget] = useState<StructRow | null>(null);

  const rows = useMemo<StructRow[]>(() => {
    const byEmp = new Map(q.rows.map((s) => [s.employee_id, s]));
    const t = search.trim().toLowerCase();
    return L.directory
      .filter((e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status) || byEmp.has(e.id))
      .map((emp) => ({ emp, s: byEmp.get(emp.id) ?? null }))
      .filter((r) => (!dept || r.emp.department_id === dept) && (!t || `${r.emp.full_name} ${r.emp.employee_code}`.toLowerCase().includes(t)))
      .filter((r) => (only === "missing" ? !r.s : only === "set" ? !!r.s : true))
      .filter((r) => inPeriod(r.s?.effective_from, eff));
  }, [q.rows, L.directory, search, dept, only, eff]);

  const missing = rows.filter((r) => !r.s).length;
  const totalGross = rows.reduce((a, r) => a + (r.s?.gross_monthly ?? 0), 0);
  const canEdit = can("payroll", "edit");

  const exportRows = () =>
    rows.map(({ emp, s }) => ({
      "Employee ID": emp.employee_code,
      Name: emp.full_name,
      Department: L.dept(emp.department_id),
      Designation: L.desig(emp.designation_id),
      "Effective from": s?.effective_from ?? "",
      Basic: s?.basic ?? null,
      HRA: s?.hra ?? null,
      Conveyance: s?.conveyance ?? null,
      "Special allowance": s?.special_allowance ?? null,
      "Other allowances": s?.other_allowances ?? null,
      "Gross monthly": s?.gross_monthly ?? null,
      "PF (employee)": s?.pf_employee ?? null,
      "ESI (employee)": s?.esi_employee ?? null,
      "Professional tax": s?.professional_tax ?? null,
      TDS: s?.tds ?? null,
      "Net monthly": s?.net_monthly ?? null,
      "Annual CTC": s?.ctc_annual ?? null,
      PF: s ? (s.pf_applicable ? "Yes" : "No") : "",
      ESI: s ? (s.esi_applicable ? "Yes" : "No") : "",
    }));

  const columns: Column<StructRow>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.emp.id} />, sort: (r) => r.emp.full_name },
    { key: "dept", header: "Department", cell: (r) => <span className="text-sm text-muted-foreground">{L.dept(r.emp.department_id)}</span>, sort: (r) => L.dept(r.emp.department_id) },
    { key: "gross", header: "Gross / month", cell: (r) => (r.s ? <span className="font-medium tabular">{fmtMoney(r.s.gross_monthly)}</span> : <StatusBadge status="pending" label="Not set" />), sort: (r) => r.s?.gross_monthly ?? -1, className: "text-right", headerClassName: "text-right" },
    { key: "basic", header: "Basic", cell: (r) => <span className="tabular">{r.s ? fmtMoney(r.s.basic) : "—"}</span>, sort: (r) => r.s?.basic ?? -1, className: "text-right", headerClassName: "text-right" },
    { key: "hra", header: "HRA", cell: (r) => <span className="tabular text-muted-foreground">{r.s ? fmtMoney(r.s.hra) : "—"}</span>, sort: (r) => r.s?.hra ?? -1, className: "text-right", headerClassName: "text-right" },
    { key: "net", header: "Net / month", cell: (r) => <span className="tabular">{r.s ? fmtMoney(r.s.net_monthly) : "—"}</span>, sort: (r) => r.s?.net_monthly ?? -1, className: "text-right", headerClassName: "text-right" },
    { key: "ctc", header: "Annual CTC", cell: (r) => <span className="tabular text-muted-foreground">{r.s ? fmtMoneyCompact(r.s.ctc_annual) : "—"}</span>, sort: (r) => r.s?.ctc_annual ?? -1, className: "text-right", headerClassName: "text-right" },
    {
      key: "flags",
      header: "Statutory",
      cell: (r) =>
        r.s ? (
          <span className="flex gap-1">
            {(["PF", "ESI", "PT"] as const).map((k) => {
              const on = k === "PF" ? r.s!.pf_applicable : k === "ESI" ? r.s!.esi_applicable : r.s!.pt_applicable;
              return (
                <span key={k} className={cn("rounded px-1.5 py-0.5 text-[10.5px] font-semibold", on ? "bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300" : "bg-muted text-muted-foreground line-through")}>
                  {k}
                </span>
              );
            })}
          </span>
        ) : (
          "—"
        ),
    },
    { key: "eff", header: "Effective", cell: (r) => <span className="text-sm whitespace-nowrap text-muted-foreground">{fmtDate(r.s?.effective_from)}</span>, sort: (r) => r.s?.effective_from ?? "" },
    {
      key: "act",
      header: <span className="sr-only">Actions</span>,
      hidden: !canEdit,
      className: "text-right",
      cell: (r) => (
        <Button variant={r.s ? "ghost" : "outline"} size="sm" onClick={() => setTarget(r)}>
          <Pencil /> {r.s ? "Revise" : "Set salary"}
        </Button>
      ),
    },
  ];

  return (
    <Section
      title="Current salary structures"
      description={q.error ? "Salary structures could not be loaded" : q.isLoading ? "Loading…" : `${rows.length} employee(s) · total monthly gross ${fmtMoney(totalGross)}${missing ? ` · ${missing} without a structure` : ""}`}
      contentClassName="p-0"
      actions={
        can("payroll", "export") && (
          <ExportMenu
            entity="salary structures"
            onExcel={() => exportExcel(`Salary-structures-${todayISO()}`, [{ name: "Salary structures", rows: exportRows() }])}
            onPdf={() =>
              exportTablePdf({
                filename: `Salary-structures-${todayISO()}`,
                title: "SALARY STRUCTURES",
                subtitle: fmtDate(todayISO()),
                company,
                landscape: true,
                columns: ["Emp ID", "Name", "Department", "Basic", "HRA", "Gross", "PF", "ESI", "Net", "Annual CTC"],
                rows: rows.map(({ emp, s }) => [emp.employee_code, emp.full_name, L.dept(emp.department_id), rs(s?.basic), rs(s?.hra), rs(s?.gross_monthly), rs(s?.pf_employee), rs(s?.esi_employee), rs(s?.net_monthly), rs(s?.ctc_annual)]),
              })
            }
          />
        )
      }
    >
      <div className="flex flex-col gap-2 border-b p-3 md:flex-row md:flex-wrap md:items-center">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name or employee ID…" className="md:w-72" />
        <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" className="md:w-48" />
        <SelectField
          value={only}
          onChange={setOnly}
          options={[
            { value: "set", label: "Structure set" },
            { value: "missing", label: "Structure missing" },
          ]}
          allLabel="All employees"
          className="md:w-48"
        />
        <PeriodFilter value={eff} onChange={setEff} noun="Effective" />
      </div>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.emp.id}
        loading={q.isLoading || L.loading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={{ title: "No employees match", description: "Adjust the filters or add employees first.", icon: IndianRupee }}
      />
      <ReviseSalaryDialog target={target && { emp: target.emp, current: target.s }} onClose={() => setTarget(null)} />
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const RUN_PRESETS: PeriodPreset[] = ["any", "month", "last_month", "pick_month", "3m", "fy", "ytd", "12m", "custom"];

export function PayrollPage() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "structures" ? "structures" : params.get("tab") === "extra" ? "extra" : "runs";
  const { can } = useAuth();
  const confirm = useConfirm();
  const runsQ = useRows("payroll", { order: [{ col: "month", asc: false }] });
  const runs = runsQ.rows;
  const latest = runs[0] ?? null;
  const [histMonths, setHistMonths] = useState<Period>(ANY_PERIOD);
  const [histStatus, setHistStatus] = useState("");
  const shownRuns = useMemo(() => runs.filter((r) => (!histStatus || r.status === histStatus) && overlapsPeriod(r.month, monthEnd(r.month), histMonths)), [runs, histStatus, histMonths]);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [scope, setScope] = useState<"all" | "one">("all");
  const [emp, setEmp] = useState<string | null>(null);
  const actor = useActor();
  const monthRun = runs.find((r) => r.month.slice(0, 7) === month) ?? null;
  const monthClosed = !!monthRun && (monthRun.status === "approved" || monthRun.status === "paid");

  /** Create the month's run (or use the one there is), then process everyone or one employee. */
  const create = useAction(
    async (x: { month: string; scope: "all" | "one"; emp: string | null }) => {
      let run = runs.find((r) => r.month.slice(0, 7) === x.month) ?? (await createRun(`${x.month}-01`));
      if (x.scope === "one") {
        const r = await processEmployee(actor, run, x.emp!, { alone: true });
        return { run: r.run, text: `Payroll processed for ${r.employee.full_name} (${r.employee.employee_code}) · ${fmtNumber(r.slip.payable_days)} paid day(s)` };
      }
      if (!run.attendance_locked) run = await lockAttendance(run);
      const r = await processRun(actor, run);
      const skipped = r.skipped.length ? ` · ${r.skipped.length} skipped (no salary structure)` : "";
      const kept = r.kept.length ? ` · ${r.kept.length} already processed on their own, left as they are` : "";
      return { run: r.run, text: `Payroll processed for ${r.processed} employee(s) · ${fmtMonth(r.run.month, true)}${skipped}${kept}` };
    },
    {
      success: (r) => r.text,
      onSuccess: (r) => {
        setOpen(false);
        setEmp(null);
        nav(`/payroll/${r.run.id}`);
      },
    },
  );
  const del = useAction((r: Payroll) => deleteRun(r), { success: "Payroll run deleted" });

  const onDelete = async (r: Payroll) => {
    if (await confirm({ title: `Delete payroll for ${fmtMonth(r.month, true)}?`, description: "Draft payslips are removed and the month's attendance is unlocked.", confirmText: "Delete", destructive: true })) del.mutate(r);
  };

  const columns: Column<Payroll>[] = [
    { key: "month", header: "Month", cell: (r) => <span className="font-medium">{fmtMonth(r.month, true)}</span>, sort: (r) => r.month },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(PAYROLL_STATUSES, r.status)} />, sort: (r) => r.status },
    { key: "emp", header: "Employees", cell: (r) => <span className="tabular">{fmtNumber(r.employee_count)}</span>, sort: (r) => r.employee_count, className: "text-right", headerClassName: "text-right" },
    { key: "gross", header: "Gross", cell: (r) => <span className="tabular">{fmtMoney(r.total_gross)}</span>, sort: (r) => r.total_gross, className: "text-right", headerClassName: "text-right" },
    { key: "ded", header: "Deductions", cell: (r) => <span className="tabular text-muted-foreground">{fmtMoney(r.total_deductions)}</span>, sort: (r) => r.total_deductions, className: "text-right", headerClassName: "text-right" },
    { key: "net", header: "Net payout", cell: (r) => <span className="font-semibold tabular">{fmtMoney(r.total_net)}</span>, sort: (r) => r.total_net, className: "text-right", headerClassName: "text-right" },
    { key: "processed", header: "Processed", cell: (r) => <span className="text-xs whitespace-nowrap text-muted-foreground">{fmtDateTime(r.processed_at)}</span>, sort: (r) => r.processed_at ?? "" },
    { key: "approved", header: "Approved", cell: (r) => <span className="text-xs whitespace-nowrap text-muted-foreground">{fmtDateTime(r.approved_at)}</span>, sort: (r) => r.approved_at ?? "" },
    { key: "paid", header: "Paid", cell: (r) => <span className="text-xs whitespace-nowrap text-muted-foreground">{fmtDateTime(r.paid_at)}</span>, sort: (r) => r.paid_at ?? "" },
    {
      key: "act",
      header: <span className="sr-only">Actions</span>,
      className: "w-12 text-right",
      cell: (r) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
            <Button variant="ghost" size="icon-sm" aria-label="Run actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onClick={() => nav(`/payroll/${r.id}`)}>
              <ArrowRight /> Open run
            </DropdownMenuItem>
            {(r.status === "draft" || r.status === "processed") && can("payroll", "delete") && (
              <DropdownMenuItem variant="destructive" onClick={() => onDelete(r)}>
                <Trash2 /> Delete run
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  const hero: [string, string][] = latest
    ? [
        ["Employees", fmtNumber(latest.employee_count)],
        ["Gross", fmtMoney(latest.total_gross)],
        ["Deductions", fmtMoney(latest.total_deductions)],
        ["Net payout", fmtMoney(latest.total_net)],
        ["Employer cost", fmtMoney(latest.total_employer_cost)],
      ]
    : [];

  return (
    <div>
      <PageHeader
        title="Payroll"
        icon={Wallet}
        description="Attendance-driven payroll with statutory deductions, approvals and payslips."
        actions={
          can("payroll", "add") && (
            <Button onClick={() => setOpen(true)} className="bg-gradient-to-r from-[#172554] to-[#2563eb] text-white shadow-md shadow-blue-900/20 hover:opacity-95">
              <CalendarPlus /> New payroll run
            </Button>
          )
        }
      />

      <Tabs value={tab} onValueChange={(v) => setParams(v === "runs" ? {} : { tab: v }, { replace: true })}>
        <TabsList className="mb-4">
          <TabsTrigger value="runs">Payroll runs</TabsTrigger>
          <TabsTrigger value="structures">Salary structures</TabsTrigger>
          <TabsTrigger value="extra">Extra working</TabsTrigger>
        </TabsList>

        <TabsContent value="runs" className="space-y-6">
          {runsQ.isLoading ? (
            <LoadingState />
          ) : runsQ.error ? (
            <ErrorState error={runsQ.error} retry={() => runsQ.refetch()} />
          ) : !latest ? (
            <Section>
              <EmptyState
                icon={Wallet}
                title="No payroll runs yet"
                description="Create a run for a month, lock attendance, process salaries and approve to publish payslips."
                action={
                  can("payroll", "add") && (
                    <Button onClick={() => setOpen(true)}>
                      <CalendarPlus /> Create first payroll run
                    </Button>
                  )
                }
              />
            </Section>
          ) : (
            <>
              <div className="bg-hero relative overflow-hidden rounded-2xl p-6 text-white shadow-lg shadow-blue-950/20">
                <div className="absolute -top-16 -right-10 size-56 rounded-full bg-white/5 blur-2xl" />
                <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
                  <div>
                    <p className="text-xs font-semibold tracking-wider text-blue-200 uppercase">Latest payroll run</p>
                    <div className="mt-1 flex flex-wrap items-center gap-3">
                      <h2 className="text-2xl font-semibold">{fmtMonth(latest.month, true)}</h2>
                      <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold ring-1 ring-white/20">{labelOf(PAYROLL_STATUSES, latest.status)}</span>
                    </div>
                  </div>
                  <Button variant="secondary" className="self-start bg-white text-[#172554] hover:bg-blue-50 lg:self-auto" onClick={() => nav(`/payroll/${latest.id}`)}>
                    Open run <ArrowRight />
                  </Button>
                </div>
                <dl className="relative mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {hero.map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-white/[0.07] px-4 py-3 ring-1 ring-white/10">
                      <dt className="text-[11px] font-medium tracking-wide text-blue-100/80 uppercase">{k}</dt>
                      <dd className="mt-1 text-lg font-semibold tabular">{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              <Section title="Payroll workflow" description={`Where ${fmtMonth(latest.month, true)} stands in the 7-step payroll workflow`}>
                <PayrollPipeline
                  run={latest}
                  view={PAYROLL_STEPS.map((_, i) => (i === Math.min(completedSteps(latest), PAYROLL_STEPS.length - 1) ? { hint: "Open this payroll run", onClick: () => nav(`/payroll/${latest.id}`) } : {}))}
                />
              </Section>

              {runs.length >= 2 && (
                <Section title="Monthly payroll cost" description="Employer cost (gross + employer PF/ESI) for the last 12 runs">
                  <CostChart runs={runs} />
                </Section>
              )}

              <Section
                title="Payroll history"
                description={shownRuns.length === runs.length ? `${runs.length} run(s)` : `${shownRuns.length} of ${runs.length} run(s)`}
                contentClassName="p-0"
                actions={
                  can("payroll", "export") && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        exportExcel("Payroll-history", [
                          {
                            name: "Payroll runs",
                            rows: shownRuns.map((r) => ({
                              Month: fmtMonth(r.month, true),
                              Status: labelOf(PAYROLL_STATUSES, r.status),
                              Employees: r.employee_count,
                              Gross: r.total_gross,
                              Deductions: r.total_deductions,
                              "Net payout": r.total_net,
                              "Employer cost": r.total_employer_cost,
                              Processed: fmtDateTime(r.processed_at),
                              Approved: fmtDateTime(r.approved_at),
                              Paid: fmtDateTime(r.paid_at),
                            })),
                          },
                        ])
                      }
                    >
                      <FileSpreadsheet /> Export
                    </Button>
                  )
                }
              >
                <div className="flex flex-col gap-2 border-b p-3 md:flex-row md:items-center">
                  <PeriodFilter value={histMonths} onChange={setHistMonths} noun="Month" presets={RUN_PRESETS} />
                  <SelectField value={histStatus} onChange={setHistStatus} options={PAYROLL_STATUSES} allLabel="All statuses" className="md:w-44" />
                </div>
                <DataTable columns={columns} rows={shownRuns} rowKey={(r) => r.id} onRowClick={(r) => nav(`/payroll/${r.id}`)} pageSize={12} empty={{ title: "No payroll runs match", description: "Change the month or status filter.", icon: Wallet }} />
              </Section>
            </>
          )}
        </TabsContent>

        <TabsContent value="structures">
          <StructuresTab />
        </TabsContent>

        <TabsContent value="extra">
          <ExtraWorkTab />
        </TabsContent>
      </Tabs>

      <Dialog open={open} onOpenChange={(o) => !create.isPending && setOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (month && (scope === "all" || emp)) create.mutate({ month, scope, emp });
            }}
          >
            <DialogHeader className="mb-4">
              <DialogTitle>New payroll run</DialogTitle>
              <DialogDescription>Choose the salary month, then run payroll for all employees or for one employee.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <Field label="Payroll month" required htmlFor="run-month">
                <Input id="run-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} required />
              </Field>
              {monthClosed ? (
                <p className="-mt-2 text-xs text-destructive">{fmtMonth(`${month}-01`, true)} payroll is already {monthRun!.status}.</p>
              ) : monthRun ? (
                <p className="-mt-2 text-xs text-muted-foreground">
                  {fmtMonth(`${month}-01`, true)} already has a payroll run: it is used.
                  {monthRun.status === "draft" && monthRun.employee_count > 0 && (
                    <span className="mt-1 block text-blue-800 dark:text-blue-300">
                      {fmtNumber(monthRun.employee_count)} employee(s) already run on their own: {scope === "all" ? "All employees leaves them as they are and processes everyone else." : "only the employee you pick is processed."}
                    </span>
                  )}
                </p>
              ) : null}
              <div role="radiogroup" aria-label="Run payroll for" className="grid grid-cols-2 gap-3">
                {([
                  ["all", Users, "All employees", "Locks the month's attendance and processes everyone"],
                  ["one", UserRound, "Single employee", "Only this employee is processed; attendance stays open"],
                ] as const).map(([v, I, label, hint]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={scope === v}
                    onClick={() => setScope(v)}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition",
                      scope === v ? "border-brand-blue bg-blue-50 ring-1 ring-brand-blue dark:bg-blue-500/10" : "bg-card hover:bg-muted",
                    )}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium"><I className="size-4 text-brand-blue" /> {label}</span>
                    <span className="text-xs text-muted-foreground">{hint}</span>
                  </button>
                ))}
              </div>
              {scope === "one" && (
                <Field label="Employee" required>
                  <EmployeePicker
                    autoOpen
                    value={emp}
                    onChange={setEmp}
                    placeholder="Choose an employee"
                    filter={(e) => e.status !== "inactive" && (e.date_of_joining ?? "") <= monthEnd(`${month || todayISO().slice(0, 7)}-01`)}
                  />
                </Field>
              )}
            </div>
            <DialogFooter className="mt-6">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={create.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending || !month || monthClosed || (scope === "one" && !emp)}>
                {create.isPending ? <Loader2 className="animate-spin" /> : <Calculator />} {create.isPending ? "Running payroll…" : scope === "one" ? "Run for this employee" : "Run payroll for all"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
