import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Bar, BarChart, CartesianGrid, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, Award, BarChart3, Cake, CalendarCheck2, CheckCircle2, Clock, DoorOpen, Gift, Hourglass, IndianRupee, Laptop, Package, Plane, Receipt, TrendingDown,
  UserMinus, UserPlus, Users, Wallet,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { AXIS, ChartCard, ChartTooltip } from "@/components/common/chart-card";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { f } from "@/data";
import type { Employee, Payslip } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useRows } from "@/hooks/use-data";
import { useLookups, type Lookups } from "@/hooks/use-lookups";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import {
  ACTIVE_STATUSES, ASSET_CATEGORIES, ASSET_STATUSES, EMPLOYEE_CATEGORIES, EMPLOYMENT_TYPES, EXIT_STATUSES, EXIT_TYPES, EXPENSE_CATEGORIES, EXPENSE_STATUSES, GENDERS,
  LEAVE_STATUSES, PAYROLL_STATUSES, labelOf,
} from "@/lib/constants";
import { exportExcel, type SheetRow } from "@/lib/excel";
import { addDays, addMonths, fmtDate, fmtMoney, fmtMoneyCompact, fmtMonth, fmtNumber, monthEnd, monthStart, tenure, todayISO, yearsBetween } from "@/lib/format";
import { exportTablePdf, rs } from "@/lib/pdf";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Report catalogue                                                    */
/* ------------------------------------------------------------------ */

type ReportKey = "headcount" | "movement" | "attendance" | "leave" | "payroll" | "ctc" | "celebrations" | "expenses" | "assets" | "exit";
interface ReportMeta {
  key: ReportKey;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  group: string;
  payroll?: boolean;
}

const REPORTS: ReportMeta[] = [
  { key: "headcount", label: "Headcount", description: "Employees on the rolls as of a date, grouped the way you need.", icon: Users, group: "Workforce" },
  { key: "movement", label: "Joiners & leavers", description: "Hiring, exits and attrition rate over a period.", icon: TrendingDown, group: "Workforce" },
  { key: "celebrations", label: "Birthdays & anniversaries", description: "Who to celebrate this month.", icon: Cake, group: "Workforce" },
  { key: "attendance", label: "Attendance summary", description: "Monthly present, absent, late and payable days per employee.", icon: CalendarCheck2, group: "Time & leave" },
  { key: "leave", label: "Leave report", description: "Leave requests by type, status and department, plus balances.", icon: Plane, group: "Time & leave" },
  { key: "payroll", label: "Payroll register", description: "Per-employee earnings, deductions and net pay for a payroll run.", icon: Wallet, group: "Payroll", payroll: true },
  { key: "ctc", label: "Salary & CTC", description: "Department-wise salary cost from current salary structures.", icon: IndianRupee, group: "Payroll", payroll: true },
  { key: "expenses", label: "Expense claims", description: "Claims by category and status over a period.", icon: Receipt, group: "Operations" },
  { key: "assets", label: "Asset register", description: "Company assets by category, status and custodian.", icon: Laptop, group: "Operations" },
  { key: "exit", label: "Exit analysis", description: "Separations by type, tenure and reason.", icon: DoorOpen, group: "Operations" },
];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const ACTIVE = ACTIVE_STATUSES as readonly string[];
const inRange = (d: string | null | undefined, from: string, to: string) => !!d && d >= from && d <= to;
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const sum = <T,>(rows: T[], fn: (r: T) => number) => rows.reduce((s, r) => s + (Number(fn(r)) || 0), 0);

/** Employed on date `d`: joined by then and not yet exited (unknown exits count only while still active). */
function employedOn(e: Pick<Employee, "date_of_joining" | "date_of_exit" | "status">, d: string) {
  if (!e.date_of_joining || e.date_of_joining > d) return false;
  return e.date_of_exit ? e.date_of_exit > d : ACTIVE.includes(e.status);
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let m = monthStart(from);
  const end = monthStart(to);
  while (m <= end && out.length < 60) {
    out.push(m);
    m = addMonths(m, 1);
  }
  return out;
}

/** Count map → sorted [{name, value}] with long tails folded into "Others". */
function toBars(map: Map<string, number>, top = 14): { name: string; value: number }[] {
  const all = [...map.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  if (all.length <= top) return all;
  const head = all.slice(0, top - 1);
  return [...head, { name: "Others", value: all.slice(top - 1).reduce((s, x) => s + x.value, 0) }];
}
function tally<T>(rows: T[], key: (r: T) => string, value: (r: T) => number = () => 1) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + value(r));
  return m;
}

const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

/* ------------------------------------------------------------------ */
/* Periods                                                             */
/* ------------------------------------------------------------------ */

type Range = { from: string; to: string };
type Preset = "month" | "last_month" | "pick_month" | "3m" | "ytd" | "fy" | "12m" | "custom";
const PRESETS = [
  { value: "month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "pick_month", label: "Pick a month" },
  { value: "3m", label: "Last 3 months" },
  { value: "ytd", label: "This calendar year" },
  { value: "fy", label: "This financial year" },
  { value: "12m", label: "Last 12 months" },
  { value: "custom", label: "Custom range" },
];

function presetRange(p: Preset, fyStartMonth: number): Range {
  const t = todayISO();
  switch (p) {
    case "month":
      return { from: monthStart(t), to: monthEnd(t) };
    case "last_month":
    case "pick_month": {
      const m = addMonths(monthStart(t), -1);
      return { from: m, to: monthEnd(m) };
    }
    case "3m":
      return { from: addMonths(monthStart(t), -2), to: t };
    case "ytd":
      return { from: `${t.slice(0, 4)}-01-01`, to: t };
    case "fy": {
      const y = Number(t.slice(0, 4));
      const m = Number(t.slice(5, 7));
      const startY = m >= fyStartMonth ? y : y - 1;
      return { from: `${startY}-${String(fyStartMonth).padStart(2, "0")}-01`, to: t };
    }
    case "12m":
    default:
      return { from: addMonths(monthStart(t), -11), to: t };
  }
}

function usePeriod(initial: Preset) {
  const { company } = useAuth();
  const fy = company?.settings?.financial_year_start_month ?? 4;
  const [preset, setPreset] = useState<Preset>(initial);
  const [range, setRange] = useState<Range>(() => presetRange(initial, fy));
  const label = `${fmtDate(range.from)} - ${fmtDate(range.to)}`;
  const control = (
    <>
      <Field label="Period" className="w-full sm:w-48">
        <SelectField
          value={preset}
          options={PRESETS}
          onChange={(v) => {
            setPreset(v as Preset);
            if (v === "pick_month") setRange((r) => ({ from: monthStart(r.from), to: monthEnd(r.from) }));
            else if (v !== "custom") setRange(presetRange(v as Preset, fy));
          }}
        />
      </Field>
      {preset === "pick_month" && (
        <Field label="Month" className="w-full sm:w-44">
          <Input type="month" value={range.from.slice(0, 7)} onChange={(e) => e.target.value && setRange({ from: `${e.target.value}-01`, to: monthEnd(`${e.target.value}-01`) })} />
        </Field>
      )}
      <Field label="From" className={cn("w-[calc(50%-6px)] sm:w-40", preset === "pick_month" && "hidden")}>
        <Input
          type="date"
          value={range.from}
          max={range.to}
          onChange={(e) => {
            if (!e.target.value) return;
            setPreset("custom");
            setRange((r) => ({ ...r, from: e.target.value }));
          }}
        />
      </Field>
      <Field label="To" className={cn("w-[calc(50%-6px)] sm:w-40", preset === "pick_month" && "hidden")}>
        <Input
          type="date"
          value={range.to}
          min={range.from}
          onChange={(e) => {
            if (!e.target.value) return;
            setPreset("custom");
            setRange((r) => ({ ...r, to: e.target.value }));
          }}
        />
      </Field>
    </>
  );
  return { ...range, label, control };
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

type Cell = string | number | null | undefined;
interface XCol<T> {
  header: string;
  value: (r: T) => Cell;
  money?: boolean;
}
interface Summ {
  label: string;
  value: string | number;
  money?: boolean;
}
interface ExportSpec<T> {
  filename: string;
  title: string;
  subtitle?: string;
  cols: XCol<T>[];
  rows: T[];
  summary?: Summ[];
  landscape?: boolean;
  extra?: { name: string; rows: SheetRow[] }[];
}

function useExporter() {
  const { company } = useAuth();
  return function run<T>(kind: "excel" | "pdf", o: ExportSpec<T>) {
    const stamp = todayISO();
    if (kind === "excel") {
      const sheets: { name: string; rows: SheetRow[] }[] = [{ name: o.title, rows: o.rows.map((r) => Object.fromEntries(o.cols.map((c) => [c.header, c.value(r) ?? ""]))) }];
      if (o.summary?.length)
        sheets.push({
          name: "Summary",
          rows: [{ Metric: "Report", Value: o.title }, ...(o.subtitle ? [{ Metric: "Period", Value: o.subtitle }] : []), ...o.summary.map((s) => ({ Metric: s.label, Value: s.value }))],
        });
      if (o.extra) sheets.push(...o.extra);
      exportExcel(`${o.filename}-${stamp}`, sheets);
      return;
    }
    exportTablePdf({
      filename: `${o.filename}-${stamp}.pdf`,
      title: o.title,
      subtitle: o.subtitle,
      company,
      columns: o.cols.map((c) => c.header),
      rows: o.rows.map((r) =>
        o.cols.map((c) => {
          const v = c.value(r);
          if (v === null || v === undefined || v === "") return "-";
          return c.money ? rs(Number(v)) : v;
        }),
      ),
      landscape: o.landscape ?? o.cols.length > 7,
      summary: o.summary?.map((s) => [s.label, s.money ? rs(Number(s.value)) : String(s.value)]),
    });
  };
}

/* ------------------------------------------------------------------ */
/* Layout + charts                                                     */
/* ------------------------------------------------------------------ */

function ReportFrame({ meta, filters, onExcel, onPdf, exportDisabled, error, retry, children }: { meta: ReportMeta; filters?: ReactNode; onExcel?: () => void; onPdf?: () => void; exportDisabled?: boolean; error?: unknown; retry?: () => void; children: ReactNode }) {
  const { can } = useAuth();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <meta.icon className="size-5 text-brand-blue" />
            {meta.label}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{meta.description}</p>
        </div>
        {can("reports", "export") && <ExportMenu entity="reports" onExcel={onExcel} onPdf={onPdf} disabled={exportDisabled} />}
      </div>
      {filters && <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 shadow-xs">{filters}</div>}
      {error ? <ErrorState error={error} retry={retry} /> : children}
    </div>
  );
}

const Stats = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{children}</div>;

function HBars({ data, format = (n: number) => fmtNumber(n), label = "Value", yWidth = 128 }: { data: { name: string; value: number }[]; format?: (n: number) => string; label?: string; yWidth?: number }) {
  if (!data.length) return <EmptyState icon={BarChart3} title="No data for this selection" className="py-10" />;
  return (
    <div style={{ height: Math.max(140, data.length * 30 + 16) }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 4, right: 64, top: 4, bottom: 4 }} barCategoryGap={6}>
          <CartesianGrid horizontal={false} stroke="var(--chart-grid)" />
          <XAxis type="number" allowDecimals={false} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => format(Number(v))} />
          <YAxis type="category" dataKey="name" width={yWidth} interval={0} tick={{ ...AXIS, fill: "var(--foreground)" }} axisLine={false} tickLine={false} />
          <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <ChartTooltip {...(p as object)} format={format} />} />
          <Bar dataKey="value" name={label} fill="var(--series-1)" radius={[0, 4, 4, 0]} maxBarSize={20}>
            <LabelList dataKey="value" position="right" fontSize={11} fill="var(--muted-foreground)" formatter={(v: unknown) => format(Number(v))} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

type Point = { label: string } & Record<string, number | string>;
function ColumnChart({ data, series, format = (n: number) => fmtNumber(n), height = 240 }: { data: Point[]; series: { key: string; name: string }[]; format?: (n: number) => string; height?: number }) {
  if (!data.length) return <EmptyState icon={BarChart3} title="No data for this period" className="py-10" />;
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ left: 0, right: 8, top: 8, bottom: 0 }} barGap={2}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
          <YAxis allowDecimals={false} width={56} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => format(Number(v))} />
          <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <ChartTooltip {...(p as object)} format={format} />} />
          {series.length > 1 && <Legend iconType="square" iconSize={9} wrapperStyle={{ fontSize: 11, color: "var(--muted-foreground)" }} />}
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.name} fill={SERIES[i]} radius={[4, 4, 0, 0]} maxBarSize={series.length > 1 ? 14 : 24} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function LineTrend({ data, series, format = (n: number) => fmtNumber(n), height = 240 }: { data: Point[]; series: { key: string; name: string }[]; format?: (n: number) => string; height?: number }) {
  if (!data.length) return <EmptyState icon={BarChart3} title="No data for this period" className="py-10" />;
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
          <YAxis allowDecimals={false} width={56} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => format(Number(v))} />
          <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }} content={(p) => <ChartTooltip {...(p as object)} format={format} />} />
          {series.length > 1 && <Legend iconType="plainline" iconSize={12} wrapperStyle={{ fontSize: 11, color: "var(--muted-foreground)" }} />}
          {series.map((s, i) => (
            <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={SERIES[i]} strokeWidth={2} dot={{ r: 4, strokeWidth: 2, fill: "var(--card)" }} activeDot={{ r: 5 }} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

const barTable = (head: string, valueHead: string, data: { name: string; value: number }[], fmt: (n: number) => string = (n) => fmtNumber(n)) => ({
  columns: [head, valueHead],
  rows: data.map((d) => [d.name, fmt(d.value)]),
});

function DeptFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const L = useLookups();
  return (
    <Field label="Department" className="w-full sm:w-48">
      <SelectField value={value} onChange={onChange} options={L.deptOptions} allLabel="All departments" />
    </Field>
  );
}

const empDept = (L: Lookups, id: string) => L.emp(id)?.department_id ?? null;

/* ------------------------------------------------------------------ */
/* 1. Headcount                                                        */
/* ------------------------------------------------------------------ */

type GroupKey = "department" | "branch" | "designation" | "gender" | "employment_type" | "category";
const GROUP_OPTIONS = [
  { value: "department", label: "Department" },
  { value: "branch", label: "Branch" },
  { value: "designation", label: "Designation" },
  { value: "gender", label: "Gender" },
  { value: "employment_type", label: "Employment type" },
  { value: "category", label: "Employee category" },
];

interface GroupRow {
  name: string;
  total: number;
  male: number;
  female: number;
  tenure: number;
}

function HeadcountReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const emps = useRows("employees", { order: [{ col: "full_name" }] });
  const run = useExporter();
  const [asOf, setAsOf] = useState(todayISO());
  const [by, setBy] = useState<GroupKey>("department");
  const [branch, setBranch] = useState("");

  const groupOf = (e: Employee): string => {
    switch (by) {
      case "department":
        return e.department_id ? L.dept(e.department_id) : "Unassigned";
      case "branch":
        return e.branch_id ? L.branch(e.branch_id) : "Unassigned";
      case "designation":
        return e.designation_id ? L.desig(e.designation_id) : "Unassigned";
      case "gender":
        return e.gender ? labelOf(GENDERS, e.gender) : "Not specified";
      case "employment_type":
        return labelOf(EMPLOYMENT_TYPES, e.employment_type);
      case "category":
        return e.employee_category ? labelOf(EMPLOYEE_CATEGORIES, e.employee_category) : "Not specified";
    }
  };

  const active = useMemo(() => emps.rows.filter((e) => employedOn(e, asOf) && (!branch || e.branch_id === branch)), [emps.rows, asOf, branch]);
  const groups = useMemo(() => {
    const m = new Map<string, GroupRow>();
    for (const e of active) {
      const k = groupOf(e);
      const g = m.get(k) ?? { name: k, total: 0, male: 0, female: 0, tenure: 0 };
      g.total++;
      if (e.gender === "male") g.male++;
      if (e.gender === "female") g.female++;
      g.tenure += yearsBetween(e.date_of_joining, asOf);
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, by, L.departments, L.branches, L.designations]);

  const trend = useMemo(
    () =>
      monthsBetween(addMonths(monthStart(asOf), -11), asOf).map((m) => {
        const d = m === monthStart(asOf) ? asOf : monthEnd(m);
        return { label: fmtMonth(m), headcount: emps.rows.filter((e) => employedOn(e, d) && (!branch || e.branch_id === branch)).length };
      }),
    [emps.rows, asOf, branch],
  );

  const total = active.length;
  const women = active.filter((e) => e.gender === "female").length;
  const avgTenure = total ? sum(active, (e) => yearsBetween(e.date_of_joining, asOf)) / total : 0;
  const probation = active.filter((e) => e.status === "probation").length;
  const byLabel = labelOf(GROUP_OPTIONS, by);
  const bars = toBars(new Map(groups.map((g) => [g.name, g.total])));

  const cols: XCol<GroupRow>[] = [
    { header: byLabel, value: (g) => g.name },
    { header: "Employees", value: (g) => g.total },
    { header: "Share %", value: (g) => pct(g.total, total) },
    { header: "Male", value: (g) => g.male },
    { header: "Female", value: (g) => g.female },
    { header: "Avg tenure (yrs)", value: (g) => (g.total ? Math.round((g.tenure / g.total) * 10) / 10 : 0) },
  ];
  const spec = (): ExportSpec<GroupRow> => ({
    filename: `headcount-by-${by}`,
    title: `Headcount by ${byLabel.toLowerCase()}`,
    subtitle: `As of ${fmtDate(asOf)}${branch ? ` - ${L.branch(branch)}` : ""}`,
    cols,
    rows: groups,
    summary: [
      { label: "Total headcount", value: total },
      { label: "Women", value: `${women} (${pct(women, total)}%)` },
      { label: "Average tenure", value: `${avgTenure.toFixed(1)} yrs` },
      { label: "On probation", value: probation },
    ],
    extra: [
      {
        name: "Employees",
        rows: active.map((e) => ({
          "Employee ID": e.employee_code,
          Name: e.full_name,
          Department: L.dept(e.department_id),
          Designation: L.desig(e.designation_id),
          Branch: L.branch(e.branch_id),
          Gender: e.gender ? labelOf(GENDERS, e.gender) : "",
          "Employment type": labelOf(EMPLOYMENT_TYPES, e.employment_type),
          Category: e.employee_category ? labelOf(EMPLOYEE_CATEGORIES, e.employee_category) : "",
          "Date of joining": e.date_of_joining,
          Status: e.status,
        })),
      },
    ],
  });

  return (
    <ReportFrame
      meta={meta}
      error={emps.error}
      retry={() => void emps.refetch()}
      exportDisabled={emps.isLoading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          <Field label="As of date" className="w-full sm:w-44">
            <Input type="date" value={asOf} max={todayISO()} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
          </Field>
          <Field label="Group by" className="w-full sm:w-48">
            <SelectField value={by} onChange={(v) => setBy(v as GroupKey)} options={GROUP_OPTIONS} />
          </Field>
          <Field label="Branch" className="w-full sm:w-48">
            <SelectField value={branch} onChange={setBranch} options={L.branchOptions} allLabel="All branches" />
          </Field>
        </>
      }
    >
      <Stats>
        <StatCard label="Headcount" value={fmtNumber(total)} icon={Users} tone="blue" loading={emps.isLoading} hint={`as of ${fmtDate(asOf)}`} />
        <StatCard label="Women" value={`${pct(women, total)}%`} icon={Users} tone="violet" loading={emps.isLoading} hint={`${women} of ${total}`} />
        <StatCard label="Average tenure" value={`${avgTenure.toFixed(1)} yrs`} icon={Hourglass} tone="cyan" loading={emps.isLoading} />
        <StatCard label="On probation" value={probation} icon={Clock} tone="amber" loading={emps.isLoading} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title={`Headcount by ${byLabel.toLowerCase()}`} table={barTable(byLabel, "Employees", bars)}>
          <HBars data={bars} label="Employees" />
        </ChartCard>
        <ChartCard title="Headcount trend" description="Employees on the rolls at each month end" table={{ columns: ["Month", "Headcount"], rows: trend.map((t) => [t.label, t.headcount]) }}>
          <LineTrend data={trend} series={[{ key: "headcount", name: "Headcount" }]} height={Math.max(240, Math.min(bars.length * 30 + 16, 420))} />
        </ChartCard>
      </div>
      <Section title={`Breakdown by ${byLabel.toLowerCase()}`} contentClassName="p-0">
        <DataTable
          rows={groups}
          rowKey={(g) => g.name}
          loading={emps.isLoading}
          empty={{ title: "No employees on the rolls for this date", icon: Users }}
          columns={[
            { key: "name", header: byLabel, sort: (g) => g.name, cell: (g) => <span className="font-medium">{g.name}</span> },
            { key: "total", header: "Employees", sort: (g) => g.total, className: "text-right tabular", headerClassName: "text-right", cell: (g) => g.total },
            {
              key: "share",
              header: "Share",
              sort: (g) => g.total,
              cell: (g) => (
                <div className="flex min-w-32 items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${pct(g.total, total)}%` }} />
                  </div>
                  <span className="w-12 text-right text-xs text-muted-foreground tabular">{pct(g.total, total)}%</span>
                </div>
              ),
            },
            { key: "male", header: "Male", sort: (g) => g.male, className: "text-right tabular", headerClassName: "text-right", cell: (g) => g.male },
            { key: "female", header: "Female", sort: (g) => g.female, className: "text-right tabular", headerClassName: "text-right", cell: (g) => g.female },
            { key: "tenure", header: "Avg tenure", sort: (g) => g.tenure / g.total, className: "text-right tabular", headerClassName: "text-right", cell: (g) => `${(g.tenure / g.total).toFixed(1)} yrs` },
          ]}
          footer={
            groups.length > 1 && (
              <div className="flex justify-between px-4 py-2.5 text-sm font-medium">
                <span>Total</span>
                <span className="tabular">{total}</span>
              </div>
            )
          }
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 2. Joiners & leavers                                                */
/* ------------------------------------------------------------------ */

interface Movement {
  id: string;
  kind: "Joined" | "Left";
  date: string;
  e: Employee;
}

function MovementReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const emps = useRows("employees", { order: [{ col: "full_name" }] });
  const run = useExporter();
  const period = usePeriod("fy");
  const [dept, setDept] = useState("");
  const [show, setShow] = useState("");
  const { from, to } = period;

  const scoped = useMemo(() => emps.rows.filter((e) => !dept || e.department_id === dept), [emps.rows, dept]);
  const joiners = scoped.filter((e) => inRange(e.date_of_joining, from, to));
  const leavers = scoped.filter((e) => inRange(e.date_of_exit, from, to));
  const opening = scoped.filter((e) => employedOn(e, addDays(from, -1))).length;
  const closing = scoped.filter((e) => employedOn(e, to)).length;
  const avgHc = (opening + closing) / 2;
  const attrition = avgHc ? Math.round((leavers.length / avgHc) * 1000) / 10 : 0;

  const monthly = monthsBetween(from, to).map((m) => ({
    label: fmtMonth(m),
    joiners: joiners.filter((e) => e.date_of_joining.slice(0, 7) === m.slice(0, 7)).length,
    leavers: leavers.filter((e) => e.date_of_exit!.slice(0, 7) === m.slice(0, 7)).length,
  }));
  const deptBars = toBars(tally(leavers, (e) => L.dept(e.department_id)));

  const events: Movement[] = [
    ...(show !== "left" ? joiners.map((e) => ({ id: `j-${e.id}`, kind: "Joined" as const, date: e.date_of_joining, e })) : []),
    ...(show !== "joined" ? leavers.map((e) => ({ id: `l-${e.id}`, kind: "Left" as const, date: e.date_of_exit!, e })) : []),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const spec = (): ExportSpec<Movement> => ({
    filename: "joiners-leavers",
    title: "Joiners & leavers",
    subtitle: period.label + (dept ? ` - ${L.dept(dept)}` : ""),
    cols: [
      { header: "Movement", value: (r) => r.kind },
      { header: "Date", value: (r) => fmtDate(r.date) },
      { header: "Employee ID", value: (r) => r.e.employee_code },
      { header: "Name", value: (r) => r.e.full_name },
      { header: "Department", value: (r) => L.dept(r.e.department_id) },
      { header: "Designation", value: (r) => L.desig(r.e.designation_id) },
      { header: "Tenure", value: (r) => (r.kind === "Left" ? tenure(r.e.date_of_joining, r.e.date_of_exit) : "") },
      { header: "Exit reason", value: (r) => (r.kind === "Left" ? r.e.exit_reason : "") },
    ],
    rows: events,
    summary: [
      { label: "Opening headcount", value: opening },
      { label: "Joiners", value: joiners.length },
      { label: "Leavers", value: leavers.length },
      { label: "Closing headcount", value: closing },
      { label: "Average headcount", value: avgHc.toFixed(1) },
      { label: "Attrition rate", value: `${attrition}%` },
    ],
  });

  return (
    <ReportFrame
      meta={meta}
      error={emps.error}
      retry={() => void emps.refetch()}
      exportDisabled={emps.isLoading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          {period.control}
          <DeptFilter value={dept} onChange={setDept} />
        </>
      }
    >
      <Stats>
        <StatCard label="Joiners" value={joiners.length} icon={UserPlus} tone="green" loading={emps.isLoading} hint={`Opening headcount ${opening}`} />
        <StatCard label="Leavers" value={leavers.length} icon={UserMinus} tone="red" loading={emps.isLoading} hint={`Closing headcount ${closing}`} />
        <StatCard label="Net change" value={`${closing - opening >= 0 ? "+" : ""}${closing - opening}`} icon={Users} tone="blue" loading={emps.isLoading} hint={`Average headcount ${avgHc.toFixed(1)}`} />
        <StatCard label="Attrition rate" value={`${attrition}%`} icon={TrendingDown} tone="amber" loading={emps.isLoading} hint="Leavers ÷ average headcount" />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-3">
        <ChartCard className="xl:col-span-2" title="Joiners vs leavers by month" table={{ columns: ["Month", "Joiners", "Leavers"], rows: monthly.map((m) => [m.label, m.joiners, m.leavers]) }}>
          <ColumnChart data={monthly} series={[{ key: "joiners", name: "Joiners" }, { key: "leavers", name: "Leavers" }]} />
        </ChartCard>
        <ChartCard title="Leavers by department" table={barTable("Department", "Leavers", deptBars)}>
          <HBars data={deptBars} label="Leavers" yWidth={110} />
        </ChartCard>
      </div>
      <Section
        title="Movements"
        description={`${events.length} record(s)`}
        contentClassName="p-0"
        actions={
          <SelectField
            className="w-40"
            size="sm"
            value={show}
            onChange={setShow}
            allLabel="Joiners & leavers"
            options={[
              { value: "joined", label: "Joiners only" },
              { value: "left", label: "Leavers only" },
            ]}
          />
        }
      >
        <DataTable
          rows={events}
          rowKey={(r) => r.id}
          loading={emps.isLoading}
          empty={{ title: "No joiners or leavers in this period", icon: Users }}
          columns={[
            { key: "kind", header: "Movement", cell: (r) => <StatusBadge status={r.kind === "Joined" ? "active" : "terminated"} label={r.kind} /> },
            { key: "date", header: "Date", sort: (r) => r.date, cell: (r) => <span className="tabular">{fmtDate(r.date)}</span> },
            { key: "emp", header: "Employee", sort: (r) => r.e.full_name, cell: (r) => <EmployeeCell id={r.e.id} sub={L.desig(r.e.designation_id)} /> },
            { key: "dept", header: "Department", sort: (r) => L.dept(r.e.department_id), cell: (r) => L.dept(r.e.department_id) },
            { key: "tenure", header: "Tenure", cell: (r) => (r.kind === "Left" ? tenure(r.e.date_of_joining, r.e.date_of_exit) : "—") },
            { key: "reason", header: "Exit reason", className: "max-w-64 truncate", cell: (r) => (r.kind === "Left" ? r.e.exit_reason || "—" : "—") },
          ]}
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 3. Attendance summary                                               */
/* ------------------------------------------------------------------ */

interface AttRow {
  e: Employee;
  P: number;
  HD: number;
  A: number;
  L: number;
  late: number;
  payable: number;
  lop: number;
  rate: number;
  working: number;
}

function AttendanceReport({ meta }: { meta: ReportMeta }) {
  const { company } = useAuth();
  const L = useLookups();
  const run = useExporter();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [dept, setDept] = useState("");
  const start = `${month}-01`;
  const end = monthEnd(start);
  const emps = useRows("employees", { order: [{ col: "full_name" }] });
  const att = useRows("attendance", { filters: [f.gte("date", start), f.lte("date", end)] });
  const leaves = useRows("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", start)] });
  const loading = emps.isLoading || att.isLoading || leaves.isLoading;
  const error = emps.error ?? att.error ?? leaves.error;

  const rows: AttRow[] = useMemo(() => {
    if (!company) return [];
    const byEmp = new Map<string, typeof att.rows>();
    for (const a of att.rows) byEmp.set(a.employee_id, [...(byEmp.get(a.employee_id) ?? []), a]);
    const paid = new Map(leaves.rows.map((l) => [l.id, L.leaveType(l.leave_type_id)?.is_paid ?? true]));
    return emps.rows
      .filter((e) => e.date_of_joining <= end && (e.date_of_exit ? e.date_of_exit >= start : e.status !== "inactive") && (!dept || e.department_id === dept))
      .map((e) => {
        const s = summarizeMonth({
          month: start,
          dateOfJoining: e.date_of_joining,
          dateOfExit: e.date_of_exit,
          records: byEmp.get(e.id) ?? [],
          holidays: L.holidaySet,
          weeklyOffs: weeklyOffsFor(L.shift(e.shift_id), company.settings),
          paidLeave: paid,
          asOf: todayISO(),
          unmarkedAs: company.settings.attendance?.unmarked_as ?? "absent",
          lateMarksPerHalfDay: company.settings.attendance?.late_marks_per_half_day,
        });
        const leave = s.paid_leave + s.unpaid_leave;
        const working = s.present + s.half_days + s.absent + leave;
        return { e, P: s.present, HD: s.half_days, A: s.absent, L: leave, late: s.late_count, payable: s.payable_days, lop: s.lop_days, working, rate: pct(s.present + s.half_days * 0.5, working) };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emps.rows, att.rows, leaves.rows, L.holidaySet, L.shifts, L.leaveTypes, company, dept, start, end]);

  const totWorking = sum(rows, (r) => r.working);
  const avgRate = pct(sum(rows, (r) => r.P + r.HD * 0.5), totWorking);
  const late = sum(rows, (r) => r.late);
  const lop = sum(rows, (r) => r.lop);
  const perfect = rows.filter((r) => r.working > 0 && r.A === 0 && r.lop === 0 && r.late === 0).length;

  const deptRates = useMemo(() => {
    const m = new Map<string, { n: number; d: number }>();
    for (const r of rows) {
      const k = L.dept(r.e.department_id);
      const x = m.get(k) ?? { n: 0, d: 0 };
      x.n += r.P + r.HD * 0.5;
      x.d += r.working;
      m.set(k, x);
    }
    return [...m.entries()].map(([name, x]) => ({ name, value: pct(x.n, x.d) })).sort((a, b) => b.value - a.value);
  }, [rows, L]);

  const cols: XCol<AttRow>[] = [
    { header: "Employee ID", value: (r) => r.e.employee_code },
    { header: "Name", value: (r) => r.e.full_name },
    { header: "Department", value: (r) => L.dept(r.e.department_id) },
    { header: "Present", value: (r) => r.P },
    { header: "Half days", value: (r) => r.HD },
    { header: "Absent", value: (r) => r.A },
    { header: "Leave", value: (r) => r.L },
    { header: "Late marks", value: (r) => r.late },
    { header: "Payable days", value: (r) => r.payable },
    { header: "LOP days", value: (r) => r.lop },
    { header: "Attendance %", value: (r) => r.rate },
  ];
  const spec = (): ExportSpec<AttRow> => ({
    filename: `attendance-summary-${month}`,
    title: "Attendance summary",
    subtitle: fmtMonth(start, true) + (dept ? ` - ${L.dept(dept)}` : ""),
    cols,
    rows,
    summary: [
      { label: "Employees", value: rows.length },
      { label: "Attendance rate", value: `${avgRate}%` },
      { label: "Late marks", value: late },
      { label: "LOP days", value: lop },
    ],
  });
  const num = (k: keyof AttRow, header: string, tone?: (r: AttRow) => string | false): Column<AttRow> => ({
    key: k,
    header,
    sort: (r) => r[k] as number,
    className: "text-right tabular",
    headerClassName: "text-right",
    cell: (r) => <span className={cn(tone?.(r))}>{r[k] as number}</span>,
  });

  return (
    <ReportFrame
      meta={meta}
      error={error}
      retry={() => (void emps.refetch(), void att.refetch(), void leaves.refetch())}
      exportDisabled={loading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          <Field label="Month" className="w-full sm:w-44">
            <Input type="month" value={month} max={todayISO().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </Field>
          <DeptFilter value={dept} onChange={setDept} />
        </>
      }
    >
      <Stats>
        <StatCard label="Attendance rate" value={`${avgRate}%`} icon={CalendarCheck2} tone="blue" loading={loading} hint={`${rows.length} employees`} />
        <StatCard label="Late marks" value={late} icon={Clock} tone="amber" loading={loading} />
        <StatCard label="Loss-of-pay days" value={lop} icon={AlertTriangle} tone="red" loading={loading} />
        <StatCard label="Perfect attendance" value={perfect} icon={Award} tone="green" loading={loading} hint="No absence, LOP or late mark" />
      </Stats>
      <ChartCard title="Attendance rate by department" description="Present days (half day = ½) as a share of working days" table={barTable("Department", "Attendance %", deptRates, (n) => `${n}%`)}>
        <HBars data={deptRates} label="Attendance" format={(n) => `${n}%`} />
      </ChartCard>
      <Section title={`Employee-wise summary · ${fmtMonth(start, true)}`} description="P = present, HD = half day, A = absent, L = leave" contentClassName="p-0">
        <DataTable
          rows={rows}
          rowKey={(r) => r.e.id}
          loading={loading}
          empty={{ title: "No employees for this month", icon: CalendarCheck2 }}
          columns={[
            { key: "emp", header: "Employee", sort: (r) => r.e.full_name, cell: (r) => <EmployeeCell id={r.e.id} sub={L.dept(r.e.department_id)} /> },
            num("P", "P"),
            num("HD", "HD"),
            num("A", "A", (r) => r.A > 0 && "font-semibold text-red-600 dark:text-red-400"),
            num("L", "L"),
            num("late", "Late", (r) => r.late > 0 && "text-amber-600 dark:text-amber-400"),
            num("payable", "Payable"),
            num("lop", "LOP", (r) => r.lop > 0 && "font-semibold text-red-600 dark:text-red-400"),
            {
              key: "rate",
              header: "Attendance",
              sort: (r) => r.rate,
              cell: (r) => (
                <div className="flex min-w-28 items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${r.rate}%` }} />
                  </div>
                  <span className="w-11 text-right text-xs tabular">{r.rate}%</span>
                </div>
              ),
            },
          ]}
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 4. Leave                                                            */
/* ------------------------------------------------------------------ */

function LeaveReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const period = usePeriod("ytd");
  const { from, to } = period;
  const [dept, setDept] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [view, setView] = useState<"requests" | "balances">("requests");
  const year = Number(to.slice(0, 4));
  const req = useRows("leave_requests", { filters: [f.lte("from_date", to), f.gte("to_date", from)], order: [{ col: "from_date", asc: false }] });
  const bal = useRows("leave_balances", { filters: [f.eq("year", year)] });

  const rows = req.rows.filter((r) => (!dept || empDept(L, r.employee_id) === dept) && (!type || r.leave_type_id === type) && (!status || r.status === status));
  type Req = (typeof rows)[number];
  const approved = rows.filter((r) => r.status === "approved");
  const approvedDays = sum(approved, (r) => r.days);
  const pending = rows.filter((r) => r.status === "pending" || r.status === "manager_approved").length;
  const rejected = rows.filter((r) => r.status === "rejected").length;
  const byType = toBars(tally(approved, (r) => L.leaveType(r.leave_type_id)?.name ?? "Unknown", (r) => r.days));
  const byDept = toBars(tally(approved, (r) => L.dept(empDept(L, r.employee_id)), (r) => r.days));

  const types = L.leaveTypes.filter((t) => t.is_active && (!type || t.id === type));
  const balRows = useMemo(() => {
    const m = new Map<string, Map<string, { total: number; used: number }>>();
    for (const b of bal.rows) {
      if (dept && empDept(L, b.employee_id) !== dept) continue;
      if (!L.emp(b.employee_id) || !ACTIVE.includes(L.emp(b.employee_id)!.status)) continue;
      const e = m.get(b.employee_id) ?? new Map();
      e.set(b.leave_type_id, { total: b.allocated + b.carried_forward, used: b.used });
      m.set(b.employee_id, e);
    }
    return [...m.entries()].map(([id, t]) => ({ id, t })).sort((a, b) => L.empName(a.id).localeCompare(L.empName(b.id)));
  }, [bal.rows, dept, L]);
  type BalRow = (typeof balRows)[number];
  const remaining = (r: BalRow, id: string) => {
    const x = r.t.get(id);
    return x ? Math.round((x.total - x.used) * 10) / 10 : null;
  };

  const reqCols: XCol<Req>[] = [
    { header: "Employee ID", value: (r) => L.emp(r.employee_id)?.employee_code },
    { header: "Name", value: (r) => L.empName(r.employee_id) },
    { header: "Department", value: (r) => L.dept(empDept(L, r.employee_id)) },
    { header: "Leave type", value: (r) => L.leaveType(r.leave_type_id)?.name },
    { header: "From", value: (r) => fmtDate(r.from_date) },
    { header: "To", value: (r) => fmtDate(r.to_date) },
    { header: "Days", value: (r) => r.days },
    { header: "Status", value: (r) => labelOf(LEAVE_STATUSES, r.status) },
    { header: "Reason", value: (r) => r.reason },
  ];
  const balCols: XCol<BalRow>[] = [
    { header: "Employee ID", value: (r) => L.emp(r.id)?.employee_code },
    { header: "Name", value: (r) => L.empName(r.id) },
    { header: "Department", value: (r) => L.dept(empDept(L, r.id)) },
    ...types.flatMap((t): XCol<BalRow>[] => [
      { header: `${t.code} total`, value: (r) => r.t.get(t.id)?.total },
      { header: `${t.code} used`, value: (r) => r.t.get(t.id)?.used },
      { header: `${t.code} left`, value: (r) => remaining(r, t.id) },
    ]),
  ];
  const summary: Summ[] = [
    { label: "Requests", value: rows.length },
    { label: "Approved days", value: approvedDays },
    { label: "Pending", value: pending },
    { label: "Rejected", value: rejected },
  ];
  const exportAs = (kind: "excel" | "pdf") =>
    view === "requests"
      ? run(kind, { filename: "leave-requests", title: "Leave report", subtitle: period.label, cols: reqCols, rows, summary })
      : run(kind, { filename: `leave-balances-${year}`, title: `Leave balances ${year}`, subtitle: dept ? L.dept(dept) : "All departments", cols: balCols, rows: balRows, landscape: true });

  return (
    <ReportFrame
      meta={meta}
      error={req.error ?? bal.error}
      retry={() => (void req.refetch(), void bal.refetch())}
      exportDisabled={req.isLoading}
      onExcel={() => exportAs("excel")}
      onPdf={() => exportAs("pdf")}
      filters={
        <>
          {period.control}
          <DeptFilter value={dept} onChange={setDept} />
          <Field label="Leave type" className="w-full sm:w-44">
            <SelectField value={type} onChange={setType} options={L.leaveTypeOptions} allLabel="All types" />
          </Field>
          <Field label="Status" className="w-full sm:w-44">
            <SelectField value={status} onChange={setStatus} options={LEAVE_STATUSES} allLabel="All statuses" />
          </Field>
        </>
      }
    >
      <Stats>
        <StatCard label="Leave requests" value={rows.length} icon={Plane} tone="blue" loading={req.isLoading} />
        <StatCard label="Approved days" value={fmtNumber(approvedDays)} icon={CheckCircle2} tone="green" loading={req.isLoading} hint={`${approved.length} approved requests`} />
        <StatCard label="Pending approval" value={pending} icon={Clock} tone="amber" loading={req.isLoading} />
        <StatCard label="Rejected" value={rejected} icon={AlertTriangle} tone="red" loading={req.isLoading} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Approved days by leave type" table={barTable("Leave type", "Days", byType)}>
          <HBars data={byType} label="Days" />
        </ChartCard>
        <ChartCard title="Approved days by department" table={barTable("Department", "Days", byDept)}>
          <HBars data={byDept} label="Days" />
        </ChartCard>
      </div>
      <Section
        title={view === "requests" ? "Leave requests" : `Leave balances ${year}`}
        description={view === "requests" ? `${rows.length} request(s) overlapping the period` : "Total = allocated + carried forward · balances are for the year of the period end"}
        contentClassName="p-0"
        actions={
          <div className="flex rounded-lg border p-0.5">
            {(["requests", "balances"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} className={cn("rounded-md px-3 py-1 text-xs font-medium capitalize transition", view === v ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {v}
              </button>
            ))}
          </div>
        }
      >
        {view === "requests" ? (
          <DataTable
            rows={rows}
            rowKey={(r) => r.id}
            loading={req.isLoading}
            empty={{ title: "No leave requests match", icon: Plane }}
            columns={[
              { key: "emp", header: "Employee", sort: (r) => L.empName(r.employee_id), cell: (r) => <EmployeeCell id={r.employee_id} sub={L.dept(empDept(L, r.employee_id))} /> },
              {
                key: "type",
                header: "Type",
                sort: (r) => L.leaveType(r.leave_type_id)?.name ?? "",
                cell: (r) => (
                  <span className="flex items-center gap-2">
                    <span className="size-2 rounded-full" style={{ background: L.leaveType(r.leave_type_id)?.color ?? "var(--muted-foreground)" }} />
                    {L.leaveType(r.leave_type_id)?.name ?? "—"}
                  </span>
                ),
              },
              { key: "dates", header: "Dates", sort: (r) => r.from_date, cell: (r) => <span className="tabular">{r.from_date === r.to_date ? fmtDate(r.from_date) : `${fmtDate(r.from_date)} – ${fmtDate(r.to_date)}`}</span> },
              { key: "days", header: "Days", sort: (r) => r.days, className: "text-right tabular", headerClassName: "text-right", cell: (r) => r.days },
              { key: "status", header: "Status", sort: (r) => r.status, cell: (r) => <StatusBadge status={r.status} label={labelOf(LEAVE_STATUSES, r.status)} /> },
              { key: "reason", header: "Reason", className: "max-w-64 truncate text-muted-foreground", cell: (r) => r.reason ?? "—" },
            ]}
          />
        ) : (
          <DataTable
            rows={balRows}
            rowKey={(r) => r.id}
            loading={bal.isLoading}
            empty={{ title: `No leave balances for ${year}`, description: "Balances are created when leave is allocated for the year.", icon: Plane }}
            columns={[
              { key: "emp", header: "Employee", sort: (r) => L.empName(r.id), cell: (r) => <EmployeeCell id={r.id} sub={L.dept(empDept(L, r.id))} /> },
              ...types.map(
                (t): Column<BalRow> => ({
                  key: t.id,
                  header: t.code,
                  sort: (r) => remaining(r, t.id) ?? -1,
                  className: "text-right tabular",
                  headerClassName: "text-right",
                  cell: (r) => {
                    const x = r.t.get(t.id);
                    if (!x) return <span className="text-muted-foreground">—</span>;
                    const left = remaining(r, t.id)!;
                    return (
                      <span title={`Used ${x.used} of ${x.total}`}>
                        <span className={cn("font-medium", left <= 0 && "text-red-600 dark:text-red-400")}>{left}</span>
                        <span className="text-muted-foreground"> / {x.total}</span>
                      </span>
                    );
                  },
                }),
              ),
            ]}
          />
        )}
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 5. Payroll register                                                 */
/* ------------------------------------------------------------------ */

function PayrollReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const runs = useRows("payroll", { order: [{ col: "month", asc: false }] });
  const [picked, setPicked] = useState("");
  const [dept, setDept] = useState("");
  const runId = picked || runs.rows[0]?.id || "";
  const current = runs.rows.find((r) => r.id === runId);
  const slips = useRows("payslips", { filters: [f.eq("payroll_id", runId)] }, !!runId);
  const rows = slips.rows.filter((s) => !dept || empDept(L, s.employee_id) === dept).sort((a, b) => L.empName(a.employee_id).localeCompare(L.empName(b.employee_id)));
  const loading = runs.isLoading || (!!runId && slips.isLoading);

  const dedCodes = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of slips.rows) for (const d of s.deductions ?? []) if (!m.has(d.code)) m.set(d.code, d.name);
    return [...m.entries()].map(([code, name]) => ({ code, name }));
  }, [slips.rows]);
  const ded = (s: Payslip, code: string) => (s.deductions ?? []).filter((d) => d.code === code).reduce((t, d) => t + d.amount, 0);

  const gross = sum(rows, (s) => s.gross_earnings);
  const deductions = sum(rows, (s) => s.total_deductions);
  const net = sum(rows, (s) => s.net_pay);
  const employer = sum(rows, (s) => s.gross_earnings + s.employer_pf + s.employer_esi);
  const deptBars = toBars(tally(rows, (s) => L.dept(empDept(L, s.employee_id)), (s) => s.net_pay));
  const trend = [...runs.rows]
    .slice(0, 12)
    .reverse()
    .map((r) => ({ label: fmtMonth(r.month), gross: r.total_gross, net: r.total_net }));

  const cols: XCol<Payslip>[] = [
    { header: "Employee ID", value: (s) => L.emp(s.employee_id)?.employee_code },
    { header: "Name", value: (s) => L.empName(s.employee_id) },
    { header: "Department", value: (s) => L.dept(empDept(L, s.employee_id)) },
    { header: "Payable days", value: (s) => s.payable_days },
    { header: "LOP", value: (s) => s.lop_days },
    { header: "Gross", value: (s) => s.gross_earnings, money: true },
    ...dedCodes.map((d): XCol<Payslip> => ({ header: d.name, value: (s) => ded(s, d.code), money: true })),
    { header: "Total deductions", value: (s) => s.total_deductions, money: true },
    { header: "Net pay", value: (s) => s.net_pay, money: true },
  ];
  const spec = (): ExportSpec<Payslip> => ({
    filename: `payroll-register-${current?.month.slice(0, 7) ?? ""}`,
    title: `Payroll register - ${fmtMonth(current?.month, true)}`,
    subtitle: `${labelOf(PAYROLL_STATUSES, current?.status ?? "")}${dept ? ` - ${L.dept(dept)}` : ""}`,
    cols,
    rows,
    landscape: true,
    summary: [
      { label: "Employees", value: rows.length },
      { label: "Gross", value: gross, money: true },
      { label: "Deductions", value: deductions, money: true },
      { label: "Net pay", value: net, money: true },
    ],
  });

  if (!runs.isLoading && !runs.error && !runs.rows.length)
    return (
      <ReportFrame meta={meta}>
        <Section>
          <EmptyState icon={Wallet} title="No payroll runs yet" description="Process a month in Payroll to see the register here." />
        </Section>
      </ReportFrame>
    );

  return (
    <ReportFrame
      meta={meta}
      error={runs.error ?? slips.error}
      retry={() => (void runs.refetch(), void slips.refetch())}
      exportDisabled={loading || !rows.length}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          <Field label="Payroll month" className="w-full sm:w-56">
            <SelectField value={runId} onChange={setPicked} options={runs.rows.map((r) => ({ value: r.id, label: `${fmtMonth(r.month, true)} · ${labelOf(PAYROLL_STATUSES, r.status)}` }))} placeholder="Select a run" />
          </Field>
          <DeptFilter value={dept} onChange={setDept} />
          {current && (
            <div className="flex h-9 items-center">
              <StatusBadge status={current.status} label={labelOf(PAYROLL_STATUSES, current.status)} />
            </div>
          )}
        </>
      }
    >
      <Stats>
        <StatCard label="Gross earnings" value={fmtMoney(gross)} icon={Wallet} tone="blue" loading={loading} hint={`${rows.length} employees`} />
        <StatCard label="Deductions" value={fmtMoney(deductions)} icon={TrendingDown} tone="amber" loading={loading} />
        <StatCard label="Net pay" value={fmtMoney(net)} icon={IndianRupee} tone="green" loading={loading} />
        <StatCard label="Employer cost" value={fmtMoney(employer)} icon={Package} tone="violet" loading={loading} hint="Gross + employer PF & ESI" />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Net pay by department" description={fmtMonth(current?.month, true)} table={barTable("Department", "Net pay", deptBars, (n) => fmtMoney(n))}>
          <HBars data={deptBars} label="Net pay" format={fmtMoneyCompact} />
        </ChartCard>
        <ChartCard title="Payroll cost trend" description="Last 12 payroll runs" table={{ columns: ["Month", "Gross", "Net"], rows: trend.map((t) => [t.label, fmtMoney(t.gross), fmtMoney(t.net)]) }}>
          <LineTrend data={trend} series={[{ key: "gross", name: "Gross" }, { key: "net", name: "Net pay" }]} format={fmtMoneyCompact} />
        </ChartCard>
      </div>
      <Section title="Register" description={`${rows.length} payslip(s)`} contentClassName="p-0">
        <DataTable
          rows={rows}
          rowKey={(s) => s.id}
          loading={loading}
          empty={{ title: "No payslips in this run", description: "Process the payroll run to generate payslips.", icon: Wallet }}
          columns={[
            { key: "emp", header: "Employee", sort: (s) => L.empName(s.employee_id), cell: (s) => <EmployeeCell id={s.employee_id} sub={L.dept(empDept(L, s.employee_id))} /> },
            { key: "days", header: "Payable", sort: (s) => s.payable_days, className: "text-right tabular", headerClassName: "text-right", cell: (s) => s.payable_days },
            { key: "lop", header: "LOP", sort: (s) => s.lop_days, className: "text-right tabular", headerClassName: "text-right", cell: (s) => (s.lop_days ? <span className="text-red-600 dark:text-red-400">{s.lop_days}</span> : 0) },
            { key: "gross", header: "Gross", sort: (s) => s.gross_earnings, className: "text-right tabular", headerClassName: "text-right", cell: (s) => fmtMoney(s.gross_earnings) },
            ...dedCodes.map(
              (d): Column<Payslip> => ({ key: `d-${d.code}`, header: d.name, className: "text-right tabular text-muted-foreground", headerClassName: "text-right", sort: (s) => ded(s, d.code), cell: (s) => fmtMoney(ded(s, d.code)) }),
            ),
            { key: "ded", header: "Deductions", sort: (s) => s.total_deductions, className: "text-right tabular", headerClassName: "text-right", cell: (s) => fmtMoney(s.total_deductions) },
            { key: "net", header: "Net pay", sort: (s) => s.net_pay, className: "text-right tabular font-semibold", headerClassName: "text-right", cell: (s) => fmtMoney(s.net_pay) },
          ]}
          footer={
            rows.length > 0 && (
              <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 px-4 py-2.5 text-sm">
                <span className="text-muted-foreground">
                  Gross <span className="font-semibold text-foreground tabular">{fmtMoney(gross)}</span>
                </span>
                <span className="text-muted-foreground">
                  Deductions <span className="font-semibold text-foreground tabular">{fmtMoney(deductions)}</span>
                </span>
                <span className="text-muted-foreground">
                  Net <span className="font-semibold text-foreground tabular">{fmtMoney(net)}</span>
                </span>
              </div>
            )
          }
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 6. Salary / CTC                                                     */
/* ------------------------------------------------------------------ */

interface CtcDept {
  name: string;
  count: number;
  gross: number;
  ctc: number;
  employer: number;
}
const BANDS: [string, number][] = [
  ["Up to ₹2L", 200000],
  ["₹2L – 3L", 300000],
  ["₹3L – 5L", 500000],
  ["₹5L – 10L", 1000000],
  ["Above ₹10L", Infinity],
];

function CtcReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const ss = useRows("salary_structures", { filters: [f.eq("is_current", true)] });
  const [dept, setDept] = useState("");
  const [view, setView] = useState<"department" | "employee">("department");

  const current = useMemo(
    () => ss.rows.filter((s) => {
      const e = L.emp(s.employee_id);
      return !!e && ACTIVE.includes(e.status) && (!dept || e.department_id === dept);
    }),
    [ss.rows, L, dept],
  );
  type S = (typeof current)[number];
  const depts: CtcDept[] = useMemo(() => {
    const m = new Map<string, CtcDept>();
    for (const s of current) {
      const k = L.dept(empDept(L, s.employee_id));
      const d = m.get(k) ?? { name: k, count: 0, gross: 0, ctc: 0, employer: 0 };
      d.count++;
      d.gross += s.gross_monthly;
      d.ctc += s.ctc_annual;
      d.employer += (s.employer_pf + s.employer_esi) * 12;
      m.set(k, d);
    }
    return [...m.values()].sort((a, b) => b.ctc - a.ctc);
  }, [current, L]);

  const activeCount = L.directory.filter((e) => ACTIVE.includes(e.status) && (!dept || e.department_id === dept)).length;
  const totalCtc = sum(current, (s) => s.ctc_annual);
  const totalGross = sum(current, (s) => s.gross_monthly);
  const avgCtc = current.length ? totalCtc / current.length : 0;
  const missing = Math.max(0, activeCount - current.length);
  const ctcBars = depts.map((d) => ({ name: d.name, value: d.ctc }));
  const bandBars = BANDS.map(([name], i) => ({
    name,
    value: current.filter((s) => s.ctc_annual <= BANDS[i][1] && (i === 0 || s.ctc_annual > BANDS[i - 1][1])).length,
  }));

  const deptCols: XCol<CtcDept>[] = [
    { header: "Department", value: (d) => d.name },
    { header: "Employees", value: (d) => d.count },
    { header: "Monthly gross", value: (d) => Math.round(d.gross), money: true },
    { header: "Annual CTC", value: (d) => Math.round(d.ctc), money: true },
    { header: "Employer PF/ESI (yr)", value: (d) => Math.round(d.employer), money: true },
    { header: "Average CTC", value: (d) => Math.round(d.ctc / d.count), money: true },
    { header: "Share of cost %", value: (d) => pct(d.ctc, totalCtc) },
  ];
  const empCols: XCol<S>[] = [
    { header: "Employee ID", value: (s) => L.emp(s.employee_id)?.employee_code },
    { header: "Name", value: (s) => L.empName(s.employee_id) },
    { header: "Department", value: (s) => L.dept(empDept(L, s.employee_id)) },
    { header: "Designation", value: (s) => L.desig(L.emp(s.employee_id)?.designation_id) },
    { header: "Effective from", value: (s) => fmtDate(s.effective_from) },
    { header: "Basic", value: (s) => s.basic, money: true },
    { header: "Monthly gross", value: (s) => s.gross_monthly, money: true },
    { header: "Monthly net", value: (s) => s.net_monthly, money: true },
    { header: "Annual CTC", value: (s) => s.ctc_annual, money: true },
  ];
  const summary: Summ[] = [
    { label: "Employees", value: current.length },
    { label: "Annual CTC", value: Math.round(totalCtc), money: true },
    { label: "Monthly gross", value: Math.round(totalGross), money: true },
    { label: "Average CTC", value: Math.round(avgCtc), money: true },
  ];
  const sortedEmp = [...current].sort((a, b) => b.ctc_annual - a.ctc_annual);
  const exportAs = (kind: "excel" | "pdf") =>
    view === "department"
      ? run(kind, {
          filename: "salary-cost-by-department",
          title: "Salary cost by department",
          subtitle: `Current salary structures as of ${fmtDate(todayISO())}`,
          cols: deptCols,
          rows: depts,
          summary,
          extra: kind === "excel" ? [{ name: "Employees", rows: sortedEmp.map((s) => Object.fromEntries(empCols.map((c) => [c.header, c.value(s) ?? ""]))) }] : undefined,
        })
      : run(kind, { filename: "employee-ctc", title: "Employee CTC", subtitle: dept ? L.dept(dept) : "All departments", cols: empCols, rows: sortedEmp, summary, landscape: true });

  return (
    <ReportFrame
      meta={meta}
      error={ss.error}
      retry={() => void ss.refetch()}
      exportDisabled={ss.isLoading}
      onExcel={() => exportAs("excel")}
      onPdf={() => exportAs("pdf")}
      filters={<DeptFilter value={dept} onChange={setDept} />}
    >
      <Stats>
        <StatCard label="Annual CTC" value={fmtMoneyCompact(totalCtc)} icon={IndianRupee} tone="navy" loading={ss.isLoading} hint={`${current.length} employees`} />
        <StatCard label="Monthly gross payroll" value={fmtMoneyCompact(totalGross)} icon={Wallet} tone="blue" loading={ss.isLoading} />
        <StatCard label="Average CTC" value={fmtMoneyCompact(avgCtc)} icon={BarChart3} tone="green" loading={ss.isLoading} />
        <StatCard label="Without salary structure" value={missing} icon={AlertTriangle} tone={missing ? "amber" : "slate"} loading={ss.isLoading} hint="Active employees" />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Annual CTC by department" table={barTable("Department", "Annual CTC", ctcBars, (n) => fmtMoney(n))}>
          <HBars data={ctcBars} label="Annual CTC" format={fmtMoneyCompact} />
        </ChartCard>
        <ChartCard title="CTC distribution" description="Employees per annual CTC band" table={barTable("Band", "Employees", bandBars)}>
          <HBars data={current.length ? bandBars : []} label="Employees" yWidth={96} />
        </ChartCard>
      </div>
      <Section
        title={view === "department" ? "Department-wise cost" : "Employee-wise CTC"}
        contentClassName="p-0"
        actions={
          <div className="flex rounded-lg border p-0.5">
            {(["department", "employee"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} className={cn("rounded-md px-3 py-1 text-xs font-medium capitalize transition", view === v ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground")}>
                By {v}
              </button>
            ))}
          </div>
        }
      >
        {view === "department" ? (
          <DataTable
            rows={depts}
            rowKey={(d) => d.name}
            loading={ss.isLoading}
            empty={{ title: "No salary structures yet", description: "Add salary structures from the employee profile or Payroll.", icon: IndianRupee }}
            columns={[
              { key: "name", header: "Department", sort: (d) => d.name, cell: (d) => <span className="font-medium">{d.name}</span> },
              { key: "count", header: "Employees", sort: (d) => d.count, className: "text-right tabular", headerClassName: "text-right", cell: (d) => d.count },
              { key: "gross", header: "Monthly gross", sort: (d) => d.gross, className: "text-right tabular", headerClassName: "text-right", cell: (d) => fmtMoney(d.gross) },
              { key: "ctc", header: "Annual CTC", sort: (d) => d.ctc, className: "text-right tabular font-semibold", headerClassName: "text-right", cell: (d) => fmtMoney(d.ctc) },
              { key: "emp", header: "Employer PF/ESI (yr)", sort: (d) => d.employer, className: "text-right tabular", headerClassName: "text-right", cell: (d) => fmtMoney(d.employer) },
              { key: "avg", header: "Average CTC", sort: (d) => d.ctc / d.count, className: "text-right tabular", headerClassName: "text-right", cell: (d) => fmtMoney(d.ctc / d.count) },
              { key: "share", header: "Share", sort: (d) => d.ctc, className: "text-right tabular", headerClassName: "text-right", cell: (d) => `${pct(d.ctc, totalCtc)}%` },
            ]}
          />
        ) : (
          <DataTable
            rows={sortedEmp}
            rowKey={(s) => s.id}
            loading={ss.isLoading}
            empty={{ title: "No salary structures yet", icon: IndianRupee }}
            columns={[
              { key: "emp", header: "Employee", sort: (s) => L.empName(s.employee_id), cell: (s) => <EmployeeCell id={s.employee_id} sub={L.desig(L.emp(s.employee_id)?.designation_id)} /> },
              { key: "dept", header: "Department", sort: (s) => L.dept(empDept(L, s.employee_id)), cell: (s) => L.dept(empDept(L, s.employee_id)) },
              { key: "eff", header: "Effective", sort: (s) => s.effective_from, cell: (s) => fmtDate(s.effective_from) },
              { key: "gross", header: "Monthly gross", sort: (s) => s.gross_monthly, className: "text-right tabular", headerClassName: "text-right", cell: (s) => fmtMoney(s.gross_monthly) },
              { key: "net", header: "Monthly net", sort: (s) => s.net_monthly, className: "text-right tabular", headerClassName: "text-right", cell: (s) => fmtMoney(s.net_monthly) },
              { key: "ctc", header: "Annual CTC", sort: (s) => s.ctc_annual, className: "text-right tabular font-semibold", headerClassName: "text-right", cell: (s) => fmtMoney(s.ctc_annual) },
            ]}
          />
        )}
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 7. Birthdays & anniversaries                                        */
/* ------------------------------------------------------------------ */

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

interface Celebration {
  id: string;
  kind: "Birthday" | "Work anniversary";
  day: number;
  years: number | null;
  empId: string;
}

function CelebrationsReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const today = todayISO();
  const year = Number(today.slice(0, 4));
  const [month, setMonth] = useState(today.slice(5, 7));
  const [dept, setDept] = useState("");

  const people = L.directory.filter((e) => ACTIVE.includes(e.status) && (!dept || e.department_id === dept));
  const birthdays: Celebration[] = people
    .filter((e) => e.birth_day?.slice(0, 2) === month)
    .map((e) => ({ id: `b-${e.id}`, kind: "Birthday" as const, day: Number(e.birth_day!.slice(3, 5)), years: null, empId: e.id }))
    .sort((a, b) => a.day - b.day);
  const anniversaries: Celebration[] = people
    .filter((e) => e.date_of_joining?.slice(5, 7) === month && Number(e.date_of_joining.slice(0, 4)) < year)
    .map((e) => ({ id: `a-${e.id}`, kind: "Work anniversary" as const, day: Number(e.date_of_joining!.slice(8, 10)), years: year - Number(e.date_of_joining!.slice(0, 4)), empId: e.id }))
    .sort((a, b) => a.day - b.day);
  const milestones = anniversaries.filter((a) => a.years! % 5 === 0).length;
  const isToday = (c: Celebration) => month === today.slice(5, 7) && c.day === Number(today.slice(8, 10));
  const todayCount = [...birthdays, ...anniversaries].filter(isToday).length;

  const byMonth = MONTH_NAMES.map((m, i) => {
    const mm = String(i + 1).padStart(2, "0");
    return {
      label: m.slice(0, 3),
      birthdays: people.filter((e) => e.birth_day?.slice(0, 2) === mm).length,
      anniversaries: people.filter((e) => e.date_of_joining?.slice(5, 7) === mm && Number(e.date_of_joining.slice(0, 4)) < year).length,
    };
  });

  const monthName = MONTH_NAMES[Number(month) - 1];
  const all = [...birthdays, ...anniversaries].sort((a, b) => a.day - b.day);
  const spec = (): ExportSpec<Celebration> => ({
    filename: `celebrations-${monthName.toLowerCase()}`,
    title: `Birthdays & work anniversaries - ${monthName}`,
    subtitle: dept ? L.dept(dept) : "All departments",
    cols: [
      { header: "Date", value: (c) => `${c.day} ${monthName}` },
      { header: "Occasion", value: (c) => c.kind },
      { header: "Employee ID", value: (c) => L.emp(c.empId)?.employee_code },
      { header: "Name", value: (c) => L.empName(c.empId) },
      { header: "Department", value: (c) => L.dept(L.emp(c.empId)?.department_id) },
      { header: "Years", value: (c) => c.years ?? "" },
    ],
    rows: all,
    summary: [
      { label: "Birthdays", value: birthdays.length },
      { label: "Work anniversaries", value: anniversaries.length },
      { label: "Milestones (5/10/15 yrs)", value: milestones },
    ],
  });

  const listCols = (anniv: boolean): Column<Celebration>[] => [
    {
      key: "day",
      header: "Date",
      sort: (c) => c.day,
      className: "w-20",
      cell: (c) => (
        <span className={cn("inline-flex min-w-14 flex-col items-center rounded-lg border px-2 py-1 leading-tight", isToday(c) && "border-brand-blue bg-secondary")}>
          <span className="text-base font-semibold tabular">{c.day}</span>
          <span className="text-[10px] text-muted-foreground uppercase">{monthName.slice(0, 3)}</span>
        </span>
      ),
    },
    { key: "emp", header: "Employee", sort: (c) => L.empName(c.empId), cell: (c) => <EmployeeCell id={c.empId} sub={L.dept(L.emp(c.empId)?.department_id)} /> },
    ...(anniv
      ? [
          {
            key: "years",
            header: "Years",
            sort: (c: Celebration) => c.years ?? 0,
            className: "text-right",
            headerClassName: "text-right",
            cell: (c: Celebration) => (
              <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium tabular", c.years! % 5 === 0 ? "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" : "bg-muted")}>
                {c.years! % 5 === 0 && <Award className="size-3" />}
                {c.years} yr{c.years === 1 ? "" : "s"}
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <ReportFrame
      meta={meta}
      exportDisabled={L.loading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          <Field label="Month" className="w-full sm:w-44">
            <SelectField value={month} onChange={setMonth} options={MONTH_NAMES.map((m, i) => ({ value: String(i + 1).padStart(2, "0"), label: m }))} />
          </Field>
          <DeptFilter value={dept} onChange={setDept} />
        </>
      }
    >
      <Stats>
        <StatCard label="Birthdays" value={birthdays.length} icon={Cake} tone="violet" loading={L.loading} hint={monthName} />
        <StatCard label="Work anniversaries" value={anniversaries.length} icon={Gift} tone="blue" loading={L.loading} hint={monthName} />
        <StatCard label="Milestone anniversaries" value={milestones} icon={Award} tone="amber" loading={L.loading} hint="5, 10, 15… years" />
        <StatCard label="Celebrating today" value={todayCount} icon={CheckCircle2} tone="green" loading={L.loading} hint={fmtDate(today)} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title={`Birthdays in ${monthName}`} description={`${birthdays.length} employee(s)`} contentClassName="p-0">
          <DataTable rows={birthdays} rowKey={(c) => c.id} loading={L.loading} columns={listCols(false)} empty={{ title: `No birthdays in ${monthName}`, icon: Cake }} dense />
        </Section>
        <Section title={`Work anniversaries in ${monthName}`} description={`Completing years of service in ${year}`} contentClassName="p-0">
          <DataTable rows={anniversaries} rowKey={(c) => c.id} loading={L.loading} columns={listCols(true)} empty={{ title: `No work anniversaries in ${monthName}`, icon: Gift }} dense />
        </Section>
      </div>
      <ChartCard title="Celebrations through the year" table={{ columns: ["Month", "Birthdays", "Anniversaries"], rows: byMonth.map((m) => [m.label, m.birthdays, m.anniversaries]) }}>
        <ColumnChart data={byMonth} series={[{ key: "birthdays", name: "Birthdays" }, { key: "anniversaries", name: "Work anniversaries" }]} height={220} />
      </ChartCard>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 8. Expenses                                                         */
/* ------------------------------------------------------------------ */

function ExpenseReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const period = usePeriod("fy");
  const { from, to } = period;
  const [dept, setDept] = useState("");
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const q = useRows("expenses", { filters: [f.gte("expense_date", from), f.lte("expense_date", to)], order: [{ col: "expense_date", asc: false }] });
  const rows = q.rows.filter((x) => (!dept || empDept(L, x.employee_id) === dept) && (!status || x.status === status) && (!category || x.category === category));
  type X = (typeof rows)[number];

  const claimed = sum(rows, (x) => x.amount);
  const approvedAmt = sum(rows.filter((x) => x.status === "approved" || x.status === "reimbursed"), (x) => x.amount);
  const reimbursed = sum(rows.filter((x) => x.status === "reimbursed"), (x) => x.amount);
  const pendingRows = rows.filter((x) => x.status === "pending");
  const byCat = toBars(tally(rows, (x) => labelOf(EXPENSE_CATEGORIES, x.category), (x) => x.amount));
  const monthly = monthsBetween(from, to).map((m) => ({ label: fmtMonth(m), amount: sum(rows.filter((x) => x.expense_date.slice(0, 7) === m.slice(0, 7)), (x) => x.amount) }));

  const spec = (): ExportSpec<X> => ({
    filename: "expense-report",
    title: "Expense report",
    subtitle: period.label,
    cols: [
      { header: "Date", value: (x) => fmtDate(x.expense_date) },
      { header: "Employee ID", value: (x) => L.emp(x.employee_id)?.employee_code },
      { header: "Name", value: (x) => L.empName(x.employee_id) },
      { header: "Department", value: (x) => L.dept(empDept(L, x.employee_id)) },
      { header: "Title", value: (x) => x.title },
      { header: "Category", value: (x) => labelOf(EXPENSE_CATEGORIES, x.category) },
      { header: "Amount", value: (x) => x.amount, money: true },
      { header: "Status", value: (x) => labelOf(EXPENSE_STATUSES, x.status) },
    ],
    rows,
    summary: [
      { label: "Claims", value: rows.length },
      { label: "Claimed", value: claimed, money: true },
      { label: "Approved", value: approvedAmt, money: true },
      { label: "Reimbursed", value: reimbursed, money: true },
    ],
  });

  return (
    <ReportFrame
      meta={meta}
      error={q.error}
      retry={() => void q.refetch()}
      exportDisabled={q.isLoading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          {period.control}
          <DeptFilter value={dept} onChange={setDept} />
          <Field label="Category" className="w-full sm:w-44">
            <SelectField value={category} onChange={setCategory} options={EXPENSE_CATEGORIES} allLabel="All categories" />
          </Field>
          <Field label="Status" className="w-full sm:w-40">
            <SelectField value={status} onChange={setStatus} options={EXPENSE_STATUSES} allLabel="All statuses" />
          </Field>
        </>
      }
    >
      <Stats>
        <StatCard label="Total claimed" value={fmtMoney(claimed)} icon={Receipt} tone="blue" loading={q.isLoading} hint={`${rows.length} claims`} />
        <StatCard label="Approved" value={fmtMoney(approvedAmt)} icon={CheckCircle2} tone="green" loading={q.isLoading} hint="Incl. reimbursed" />
        <StatCard label="Reimbursed" value={fmtMoney(reimbursed)} icon={IndianRupee} tone="violet" loading={q.isLoading} />
        <StatCard label="Pending" value={fmtMoney(sum(pendingRows, (x) => x.amount))} icon={Clock} tone="amber" loading={q.isLoading} hint={`${pendingRows.length} claims awaiting approval`} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Spend by category" table={barTable("Category", "Amount", byCat, (n) => fmtMoney(n))}>
          <HBars data={byCat} label="Amount" format={fmtMoneyCompact} />
        </ChartCard>
        <ChartCard title="Monthly claims" table={{ columns: ["Month", "Amount"], rows: monthly.map((m) => [m.label, fmtMoney(m.amount)]) }}>
          <ColumnChart data={rows.length ? monthly : []} series={[{ key: "amount", name: "Claimed" }]} format={fmtMoneyCompact} />
        </ChartCard>
      </div>
      <Section title="Claims" description={`${rows.length} claim(s)`} contentClassName="p-0">
        <DataTable
          rows={rows}
          rowKey={(x) => x.id}
          loading={q.isLoading}
          empty={{ title: "No expense claims in this period", icon: Receipt }}
          columns={[
            { key: "date", header: "Date", sort: (x) => x.expense_date, cell: (x) => <span className="tabular">{fmtDate(x.expense_date)}</span> },
            { key: "emp", header: "Employee", sort: (x) => L.empName(x.employee_id), cell: (x) => <EmployeeCell id={x.employee_id} sub={L.dept(empDept(L, x.employee_id))} /> },
            { key: "title", header: "Claim", sort: (x) => x.title, cell: (x) => <div><p className="font-medium">{x.title}</p><p className="text-xs text-muted-foreground">{labelOf(EXPENSE_CATEGORIES, x.category)}</p></div> },
            { key: "amount", header: "Amount", sort: (x) => x.amount, className: "text-right tabular font-medium", headerClassName: "text-right", cell: (x) => fmtMoney(x.amount) },
            { key: "status", header: "Status", sort: (x) => x.status, cell: (x) => <StatusBadge status={x.status} label={labelOf(EXPENSE_STATUSES, x.status)} /> },
          ]}
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 9. Assets                                                           */
/* ------------------------------------------------------------------ */

function AssetReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const q = useRows("assets", { order: [{ col: "asset_code" }] });
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [custodian, setCustodian] = useState<string | null>(null);
  const rows = q.rows.filter((a) => (!category || a.category === category) && (!status || a.status === status) && (!custodian || a.employee_id === custodian));
  type A = (typeof rows)[number];

  const assigned = rows.filter((a) => a.status === "assigned").length;
  const available = rows.filter((a) => a.status === "available").length;
  const issues = rows.filter((a) => a.status === "under_repair" || a.status === "lost").length;
  const value = sum(rows, (a) => a.purchase_cost ?? 0);
  const byCat = toBars(tally(rows, (a) => labelOf(ASSET_CATEGORIES, a.category)));
  const byStatus = toBars(tally(rows, (a) => labelOf(ASSET_STATUSES, a.status)));

  const spec = (): ExportSpec<A> => ({
    filename: "asset-register",
    title: "Asset register",
    subtitle: `As of ${fmtDate(todayISO())}`,
    landscape: true,
    cols: [
      { header: "Asset code", value: (a) => a.asset_code },
      { header: "Name", value: (a) => a.name },
      { header: "Category", value: (a) => labelOf(ASSET_CATEGORIES, a.category) },
      { header: "Brand / model", value: (a) => [a.brand, a.model].filter(Boolean).join(" ") },
      { header: "Serial no.", value: (a) => a.serial_number },
      { header: "Status", value: (a) => labelOf(ASSET_STATUSES, a.status) },
      { header: "Custodian", value: (a) => (a.employee_id ? L.empName(a.employee_id) : "") },
      { header: "Assigned on", value: (a) => (a.assigned_date ? fmtDate(a.assigned_date) : "") },
      { header: "Purchase cost", value: (a) => a.purchase_cost, money: true },
    ],
    rows,
    summary: [
      { label: "Assets", value: rows.length },
      { label: "Assigned", value: assigned },
      { label: "Available", value: available },
      { label: "Purchase value", value: value, money: true },
    ],
  });

  return (
    <ReportFrame
      meta={meta}
      error={q.error}
      retry={() => void q.refetch()}
      exportDisabled={q.isLoading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          <Field label="Category" className="w-full sm:w-44">
            <SelectField value={category} onChange={setCategory} options={ASSET_CATEGORIES} allLabel="All categories" />
          </Field>
          <Field label="Status" className="w-full sm:w-40">
            <SelectField value={status} onChange={setStatus} options={ASSET_STATUSES} allLabel="All statuses" />
          </Field>
          <Field label="Custodian" className="w-full sm:w-60">
            <EmployeePicker value={custodian} onChange={setCustodian} placeholder="Any employee" allowClear />
          </Field>
        </>
      }
    >
      <Stats>
        <StatCard label="Total assets" value={rows.length} icon={Laptop} tone="blue" loading={q.isLoading} hint={`${fmtMoneyCompact(value)} purchase value`} />
        <StatCard label="Assigned" value={assigned} icon={Users} tone="green" loading={q.isLoading} />
        <StatCard label="Available" value={available} icon={Package} tone="cyan" loading={q.isLoading} />
        <StatCard label="Under repair / lost" value={issues} icon={AlertTriangle} tone={issues ? "red" : "slate"} loading={q.isLoading} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Assets by category" table={barTable("Category", "Assets", byCat)}>
          <HBars data={byCat} label="Assets" />
        </ChartCard>
        <ChartCard title="Assets by status" table={barTable("Status", "Assets", byStatus)}>
          <HBars data={byStatus} label="Assets" />
        </ChartCard>
      </div>
      <Section title="Register" description={`${rows.length} asset(s)`} contentClassName="p-0">
        <DataTable
          rows={rows}
          rowKey={(a) => a.id}
          loading={q.isLoading}
          empty={{ title: "No assets match", icon: Laptop }}
          columns={[
            { key: "asset", header: "Asset", sort: (a) => a.asset_code, cell: (a) => <div><p className="font-medium">{a.name}</p><p className="text-xs text-muted-foreground">{a.asset_code}{a.serial_number && ` · SN ${a.serial_number}`}</p></div> },
            { key: "cat", header: "Category", sort: (a) => a.category, cell: (a) => labelOf(ASSET_CATEGORIES, a.category) },
            { key: "status", header: "Status", sort: (a) => a.status, cell: (a) => <StatusBadge status={a.status} label={labelOf(ASSET_STATUSES, a.status)} /> },
            { key: "cust", header: "Custodian", sort: (a) => (a.employee_id ? L.empName(a.employee_id) : ""), cell: (a) => (a.employee_id ? <EmployeeCell id={a.employee_id} sub={a.assigned_date ? `since ${fmtDate(a.assigned_date)}` : undefined} /> : <span className="text-muted-foreground">—</span>) },
            { key: "cost", header: "Cost", sort: (a) => a.purchase_cost ?? 0, className: "text-right tabular", headerClassName: "text-right", cell: (a) => fmtMoney(a.purchase_cost) },
          ]}
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* 10. Exit                                                            */
/* ------------------------------------------------------------------ */

const TENURE_BANDS: [string, number][] = [
  ["Under 6 months", 0.5],
  ["6–12 months", 1],
  ["1–3 years", 3],
  ["3–5 years", 5],
  ["5+ years", Infinity],
];

function ExitReport({ meta }: { meta: ReportMeta }) {
  const L = useLookups();
  const run = useExporter();
  const period = usePeriod("12m");
  const { from, to } = period;
  const [dept, setDept] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const q = useRows("exit_requests", { filters: [f.gte("resignation_date", from), f.lte("resignation_date", to)], order: [{ col: "resignation_date", asc: false }] });
  const rows = q.rows.filter((x) => (!dept || empDept(L, x.employee_id) === dept) && (!type || x.exit_type === type) && (!status || x.status === status));
  type X = (typeof rows)[number];

  const endOf = (x: X) => x.last_working_day ?? x.requested_last_day ?? x.resignation_date;
  const tenureYrs = (x: X) => {
    const doj = L.emp(x.employee_id)?.date_of_joining;
    return doj ? Math.max(0, yearsBetween(doj, endOf(x))) : null;
  };
  const effective = rows.filter((x) => x.status !== "rejected" && x.status !== "withdrawn" && x.status !== "cancelled");
  const completed = rows.filter((x) => x.status === "completed").length;
  const open = effective.length - completed;
  const tenures = effective.map(tenureYrs).filter((t): t is number => t !== null);
  const avgTenure = tenures.length ? tenures.reduce((a, b) => a + b, 0) / tenures.length : 0;

  const byType = toBars(tally(effective, (x) => labelOf(EXIT_TYPES, x.exit_type)));
  const byTenure = TENURE_BANDS.map(([name], i) => ({
    name,
    value: tenures.filter((t) => t < TENURE_BANDS[i][1] && (i === 0 || t >= TENURE_BANDS[i - 1][1])).length,
  }));
  const reasons = toBars(
    tally(effective, (x) => {
      const r = (x.reason ?? "").trim();
      if (!r) return "Not stated";
      const s = r.length > 36 ? `${r.slice(0, 34)}…` : r;
      return s.charAt(0).toUpperCase() + s.slice(1);
    }),
    8,
  );

  const spec = (): ExportSpec<X> => ({
    filename: "exit-report",
    title: "Exit report",
    subtitle: period.label,
    landscape: true,
    cols: [
      { header: "Employee ID", value: (x) => L.emp(x.employee_id)?.employee_code },
      { header: "Name", value: (x) => L.empName(x.employee_id) },
      { header: "Department", value: (x) => L.dept(empDept(L, x.employee_id)) },
      { header: "Exit type", value: (x) => labelOf(EXIT_TYPES, x.exit_type) },
      { header: "Resigned on", value: (x) => fmtDate(x.resignation_date) },
      { header: "Last working day", value: (x) => (x.last_working_day ? fmtDate(x.last_working_day) : "") },
      { header: "Tenure", value: (x) => tenure(L.emp(x.employee_id)?.date_of_joining, endOf(x)) },
      { header: "Status", value: (x) => labelOf(EXIT_STATUSES, x.status) },
      { header: "Reason", value: (x) => x.reason },
    ],
    rows,
    summary: [
      { label: "Exits", value: effective.length },
      { label: "Completed", value: completed },
      { label: "In progress", value: open },
      { label: "Average tenure", value: `${avgTenure.toFixed(1)} yrs` },
    ],
  });

  return (
    <ReportFrame
      meta={meta}
      error={q.error}
      retry={() => void q.refetch()}
      exportDisabled={q.isLoading}
      onExcel={() => run("excel", spec())}
      onPdf={() => run("pdf", spec())}
      filters={
        <>
          {period.control}
          <DeptFilter value={dept} onChange={setDept} />
          <Field label="Exit type" className="w-full sm:w-40">
            <SelectField value={type} onChange={setType} options={EXIT_TYPES} allLabel="All types" />
          </Field>
          <Field label="Status" className="w-full sm:w-44">
            <SelectField value={status} onChange={setStatus} options={EXIT_STATUSES} allLabel="All statuses" />
          </Field>
        </>
      }
    >
      <Stats>
        <StatCard label="Exits" value={effective.length} icon={DoorOpen} tone="red" loading={q.isLoading} hint="Excludes rejected & withdrawn" />
        <StatCard label="Completed" value={completed} icon={CheckCircle2} tone="green" loading={q.isLoading} />
        <StatCard label="In progress" value={open} icon={Clock} tone="amber" loading={q.isLoading} />
        <StatCard label="Average tenure at exit" value={`${avgTenure.toFixed(1)} yrs`} icon={Hourglass} tone="cyan" loading={q.isLoading} />
      </Stats>
      <div className="grid gap-6 xl:grid-cols-3">
        <ChartCard title="By exit type" table={barTable("Exit type", "Exits", byType)}>
          <HBars data={byType} label="Exits" yWidth={104} />
        </ChartCard>
        <ChartCard title="By tenure at exit" table={barTable("Tenure", "Exits", byTenure)}>
          <HBars data={tenures.length ? byTenure : []} label="Exits" yWidth={104} />
        </ChartCard>
        <ChartCard title="Top reasons" table={barTable("Reason", "Exits", reasons)}>
          <HBars data={reasons} label="Exits" yWidth={140} />
        </ChartCard>
      </div>
      <Section title="Separations" description={`${rows.length} record(s)`} contentClassName="p-0">
        <DataTable
          rows={rows}
          rowKey={(x) => x.id}
          loading={q.isLoading}
          empty={{ title: "No exits in this period", icon: DoorOpen }}
          columns={[
            { key: "emp", header: "Employee", sort: (x) => L.empName(x.employee_id), cell: (x) => <EmployeeCell id={x.employee_id} sub={L.dept(empDept(L, x.employee_id))} /> },
            { key: "type", header: "Type", sort: (x) => x.exit_type, cell: (x) => labelOf(EXIT_TYPES, x.exit_type) },
            { key: "res", header: "Resigned", sort: (x) => x.resignation_date, cell: (x) => <span className="tabular">{fmtDate(x.resignation_date)}</span> },
            { key: "lwd", header: "Last day", sort: (x) => x.last_working_day ?? "", cell: (x) => <span className="tabular">{fmtDate(x.last_working_day ?? x.requested_last_day)}</span> },
            { key: "tenure", header: "Tenure", sort: (x) => tenureYrs(x) ?? 0, cell: (x) => tenure(L.emp(x.employee_id)?.date_of_joining, endOf(x)) },
            { key: "status", header: "Status", sort: (x) => x.status, cell: (x) => <StatusBadge status={x.status} label={labelOf(EXIT_STATUSES, x.status)} /> },
            { key: "reason", header: "Reason", className: "max-w-56 truncate text-muted-foreground", cell: (x) => x.reason || "—" },
          ]}
        />
      </Section>
    </ReportFrame>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const VIEWS: Record<ReportKey, ComponentType<{ meta: ReportMeta }>> = {
  headcount: HeadcountReport,
  movement: MovementReport,
  attendance: AttendanceReport,
  leave: LeaveReport,
  payroll: PayrollReport,
  ctc: CtcReport,
  celebrations: CelebrationsReport,
  expenses: ExpenseReport,
  assets: AssetReport,
  exit: ExitReport,
};

export function ReportsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const list = REPORTS.filter((r) => !r.payroll || can("payroll", "view"));
  const current = list.find((r) => r.key === params.get("r")) ?? list[0];
  const View = VIEWS[current.key];
  const groups = [...new Set(list.map((r) => r.group))];
  const select = (k: ReportKey) =>
    setParams(
      (p) => {
        p.set("r", k);
        return p;
      },
      { replace: true },
    );

  return (
    <div>
      <PageHeader title="Reports & Analytics" description="Live reports across the workforce, time, payroll and operations — filter, chart and export to Excel or PDF." icon={BarChart3} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <nav aria-label="Reports" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:sticky lg:top-20 lg:mx-0 lg:flex-col lg:gap-4 lg:self-start lg:overflow-visible lg:px-0">
          {groups.map((g) => (
            <div key={g} className="flex shrink-0 gap-1 lg:flex-col">
              <p className="hidden px-3 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/80 uppercase lg:block">{g}</p>
              {list
                .filter((r) => r.group === g)
                .map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => select(r.key)}
                    aria-current={current.key === r.key ? "page" : undefined}
                    className={cn(
                      "flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium whitespace-nowrap text-muted-foreground transition hover:bg-muted hover:text-foreground",
                      current.key === r.key && "bg-secondary text-secondary-foreground ring-1 ring-brand-blue/20",
                    )}
                  >
                    <r.icon className="size-4" /> {r.label}
                  </button>
                ))}
            </div>
          ))}
        </nav>
        <div className="min-w-0">
          <View key={current.key} meta={current} />
        </div>
      </div>
    </div>
  );
}
