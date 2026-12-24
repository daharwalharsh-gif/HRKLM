/**
 * EL Register and EL Encashment tabs of Leave Management: the company's leave sheet
 * (Sheet1 register, Sheet2 encashment) kept live from attendance, approved leave and imports.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Banknote, BookOpenCheck, CheckCircle2, ChevronLeft, ChevronRight, FileSpreadsheet, Loader2, RefreshCw, RotateCcw, Save, Scale, TrendingUp, Undo2, Upload, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, FileInput, SearchInput, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, PageHeader, Section, StatCard } from "@/components/common/page";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useElRegister } from "@/hooks/use-el";
import { useLookups } from "@/hooks/use-lookups";
import { MONTH_LABELS, encashment, fix, paidDays, type ElMonth } from "@/lib/el";
import { buildEncashSheet, buildRegisterSheet, cardNo, downloadWorkbook } from "@/lib/el-export";
import { parseElRegister, type ElImportParse } from "@/lib/el-import";
import { fmtDate, fmtMoney, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { currentGross, encash, importRegister, matchCards, revertMonth, saveMonth, syncBalances, type RegisterEntry } from "@/services/el";

const YEAR = Number(todayISO().slice(0, 4));
const YEARS = [YEAR - 2, YEAR - 1, YEAR, YEAR + 1].map((y) => ({ value: String(y), label: String(y) }));
const PAGE = 50;
const SALARY_LABEL: Record<string, string> = { monthly: "SALARY", piece_rate: "PCR", daily: "DAILY" };

/** Days with at most one decimal, no trailing ".0". */
const n = (v: number | null | undefined) => (v == null ? "" : Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10));
const monthName = (m: number, year: number) => `${MONTH_LABELS[m - 1]}'${String(year).slice(2)}`;

const SOURCE_STYLE: Record<ElMonth["source"], string> = {
  computed: "",
  import: "bg-sky-50/70 dark:bg-sky-950/30",
  manual: "bg-amber-50/80 dark:bg-amber-950/30",
};

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5"><span className="size-3 rounded-sm border bg-card" /> From attendance & approved leave</span>
      <span className="inline-flex items-center gap-1.5"><span className={cn("size-3 rounded-sm border", SOURCE_STYLE.import)} /> Imported from the sheet</span>
      <span className="inline-flex items-center gap-1.5"><span className={cn("size-3 rounded-sm border", SOURCE_STYLE.manual)} /> Manual override</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* EL Register (Sheet1)                                                */
/* ------------------------------------------------------------------ */

/** Stand-alone page (sidebar → EL Register): the whole register and the encashment list. */
export function ElRegisterPage() {
  const [tab, setTab] = useState("register");
  return (
    <div>
      <PageHeader icon={BookOpenCheck} title="EL Register" description="Earned leave for every employee, month by month, as in the company leave sheet." />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-2">
          <TabsTrigger value="register">
            <BookOpenCheck /> EL Register
          </TabsTrigger>
          <TabsTrigger value="encash">
            <Banknote /> EL Encashment
          </TabsTrigger>
        </TabsList>
        <TabsContent value="register">
          <ElRegisterTab />
        </TabsContent>
        <TabsContent value="encash">
          <ElEncashmentTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export function ElRegisterTab() {
  const { can, company } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const [year, setYear] = useState(String(YEAR));
  const [dept, setDept] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  // Summary fits the whole year on one screen; Detailed mirrors the sheet (WD / EL / CL / Paid per month).
  const [view, setView] = useState<"summary" | "detail">(() => {
    try {
      return localStorage.getItem("hrms-el-view") === "detail" ? "detail" : "summary";
    } catch {
      return "summary";
    }
  });
  const pickView = (v: "summary" | "detail") => {
    setView(v);
    try {
      localStorage.setItem("hrms-el-view", v);
    } catch {
      /* ignore */
    }
  };
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{ entry: RegisterEntry; month: ElMonth } | null>(null);
  const [importing, setImporting] = useState(false);
  const canEdit = can("leave", "edit");
  const y = Number(year);
  const q = useElRegister(y);
  const policy = q.data?.policy;

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return (q.data?.rows ?? []).filter((r) => {
      if (dept && r.employee.department_id !== dept) return false;
      if (status === "current" && r.el.left) return false;
      if (status === "left" && !r.el.left) return false;
      if (status === "negative" && r.el.balance >= 0) return false;
      return !t || r.employee.full_name.toLowerCase().includes(t) || r.employee.employee_code.toLowerCase().includes(t);
    });
  }, [q.data, dept, status, search]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const visible = rows.slice(cur * PAGE, cur * PAGE + PAGE);
  const sum = (k: "opening" | "twd" | "enjoyed" | "earned" | "balance" | "bal_from_opening") => fix(rows.reduce((a, r) => a + r.el[k], 0));

  const sync = useAction(() => syncBalances(company!, y), { success: (r) => `EL and CL balances recalculated for ${r.employees} employee(s)` });

  const exportSheet = () => {
    if (!q.data || !company) return;
    downloadWorkbook(`el-register-${y}`, [
      {
        name: "Sheet1",
        sheet: buildRegisterSheet(
          y,
          rows.map((r) => ({
            card: cardNo(r.employee.employee_code, company.employee_code_prefix),
            name: r.employee.full_name,
            father: r.employee.father_name,
            doj: r.employee.date_of_joining,
            salary: SALARY_LABEL[r.employee.salary_type] ?? String(r.employee.salary_type ?? "").toUpperCase(),
            el: r.el,
          })),
          q.data.policy,
        ),
      },
    ]);
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Employees" value={rows.length} icon={Users} tone="blue" loading={q.isLoading} hint={`${rows.filter((r) => r.el.left).length} left`} />
        <StatCard label="EL earned" value={n(sum("earned"))} icon={TrendingUp} tone="green" loading={q.isLoading} hint={`${n(sum("twd"))} days worked`} />
        <StatCard label="Balance EL" value={n(sum("balance"))} icon={Scale} tone="violet" loading={q.isLoading} hint={`${n(sum("enjoyed"))} enjoyed`} />
        <StatCard label="Negative balances" value={rows.filter((r) => r.el.balance < 0).length} icon={AlertTriangle} tone="amber" loading={q.isLoading} onClick={() => { setStatus("negative"); setPage(0); }} />
      </div>

      <Section
        title={`EL register · ${y}`}
        description={
          policy
            ? `EL earned = total worked days ÷ ${policy.el_days_per_earned} (rounded; none below ${policy.el_min_days}). Balance EL = opening − enjoyed + earned. Figures as of ${fmtDate(q.data!.asOf)}.`
            : "Monthly worked days, EL and CL per employee."
        }
        contentClassName="p-0"
        actions={
          <>
            {canEdit && (
              <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                <Upload /> Import register
              </Button>
            )}
            <ExportMenu entity="EL register" disabled={!rows.length} onExcel={exportSheet} />
            {canEdit && (
              <Button
                size="sm"
                disabled={sync.isPending || q.isLoading}
                onClick={async () => {
                  if (await confirm({ title: `Recalculate ${y} balances?`, description: "Writes each employee's opening, earned and enjoyed EL, and CL used, from this register into their leave balances.", confirmText: "Recalculate & sync" }))
                    await sync.mutateAsync(undefined);
                }}
              >
                {sync.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Recalculate & sync
              </Button>
            )}
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Year"><SelectField value={year} onChange={(v) => { setYear(v); setPage(0); }} options={YEARS} /></Field>
          <Field label="Department"><SelectField value={dept} onChange={(v) => { setDept(v); setPage(0); }} options={L.deptOptions} allLabel="All departments" /></Field>
          <Field label="Show">
            <SelectField
              value={status}
              onChange={(v) => { setStatus(v); setPage(0); }}
              allLabel="Everyone"
              options={[{ value: "current", label: "Current employees" }, { value: "left", label: "Left" }, { value: "negative", label: "Negative balance" }]}
            />
          </Field>
          <Field label="Search"><SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0); }} placeholder="Name or card no" /></Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
          <Legend />
          <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs" role="group" aria-label="Register layout">
            {([["summary", "Summary · fits screen"], ["detail", "Detailed · WD / EL / CL / Paid"]] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={view === k}
                onClick={() => pickView(k)}
                className={cn("rounded-md px-2.5 py-1 font-medium transition", view === k ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {q.error ? (
          <ErrorState error={q.error} retry={() => q.refetch()} className="m-4" />
        ) : q.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Building the register…</div>
        ) : !rows.length ? (
          <EmptyState icon={FileSpreadsheet} title={`No EL register entries for ${y}`} description={canEdit ? "Import the leave sheet, or record attendance and approved leave." : undefined} />
        ) : (
          <RegisterTable
            compact={view === "summary"}
            year={y}
            rows={visible}
            canEdit={canEdit}
            onCell={(entry, month) => setEditing({ entry, month })}
            totals={{ opening: sum("opening"), enjoyed: sum("enjoyed"), balOpen: sum("bal_from_opening"), twd: sum("twd"), earned: sum("earned"), balance: sum("balance") }}
          />
        )}
        {rows.length > PAGE && (
          <div className="flex items-center justify-between gap-3 border-t px-4 py-3 text-sm">
            <p className="text-muted-foreground">
              Showing <span className="font-medium text-foreground">{cur * PAGE + 1}</span>–<span className="font-medium text-foreground">{Math.min(rows.length, cur * PAGE + PAGE)}</span> of <span className="font-medium text-foreground">{rows.length}</span>
            </p>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" className="size-8" disabled={cur === 0} onClick={() => setPage(cur - 1)} aria-label="Previous page"><ChevronLeft /></Button>
              <span className="px-2 tabular">{cur + 1} / {pages}</span>
              <Button variant="outline" size="icon" className="size-8" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)} aria-label="Next page"><ChevronRight /></Button>
            </div>
          </div>
        )}
      </Section>

      <MonthDialog year={y} value={editing} onClose={() => setEditing(null)} />
      <ElImportDialog open={importing} onOpenChange={setImporting} />
    </div>
  );
}

type RegisterTableProps = { year: number; rows: RegisterEntry[]; canEdit: boolean; onCell: (e: RegisterEntry, m: ElMonth) => void; totals: Record<"opening" | "enjoyed" | "balOpen" | "twd" | "earned" | "balance", number> };

function RegisterTable({ compact, ...props }: RegisterTableProps & { compact: boolean }) {
  return compact ? <SummaryTable {...props} /> : <DetailTable {...props} />;
}

/**
 * The whole year on one screen: one cell per month (paid days, with EL / CL used marked
 * underneath), fixed percentage columns so the table always fits its card.
 */
function SummaryTable({ year, rows, canEdit, onCell, totals }: RegisterTableProps) {
  const L = useLookups();
  // Cells clip instead of spilling, so the table never needs sideways scrolling.
  const th = "overflow-hidden text-ellipsis border-b border-r px-1 py-1.5 text-[0.68rem] leading-tight font-semibold text-muted-foreground";
  const td = "overflow-hidden text-ellipsis border-b border-r px-1 py-1 text-right tabular";
  const tail: [string, string][] = [["Enjoyed", "EL enjoyed"], ["Bal open", "EL balance from opening"], ["TWD", "Total worked days"], ["Earned", "EL earned"], ["Bal EL", "Balance EL"], ["Bal CL", "Balance CL"]];
  const months = MONTH_LABELS.map((_, i) => i + 1);
  return (
    <div className="scrollbar-thin max-h-[70vh] overflow-auto">
      <table className="w-full min-w-[56rem] table-fixed border-separate border-spacing-0 text-[0.8rem]">
        <colgroup>
          <col style={{ width: "4%" }} />
          <col style={{ width: "13.6%" }} />
          <col style={{ width: "4.5%" }} />
          <col style={{ width: "6.5%" }} />
          {months.map((m) => (
            <col key={m} style={{ width: "3.6%" }} />
          ))}
          {tail.map(([h]) => (
            <col key={h} style={{ width: "4.7%" }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 z-20 bg-muted">
          <tr>
            <th className={cn(th, "text-left")} title="Card no / Employee ID">Card</th>
            <th className={cn(th, "text-left")}>Name</th>
            <th className={cn(th, "text-right")} title={`${year} opening EL`}>Open EL</th>
            <th className={cn(th, "text-left")} title="Date of joining · date 240 working days complete">DOJ · 240</th>
            {months.map((m) => (
              <th key={m} className={cn(th, "text-right text-foreground")} title={`${monthName(m, year)}: paid days (WD + EL + CL)`}>
                {MONTH_LABELS[m - 1]}
              </th>
            ))}
            {tail.map(([h, full]) => (
              <th key={h} className={cn(th, "text-right")} title={full}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const e = r.employee;
            const el = r.el;
            return (
              <tr key={e.id} className="hover:[&>td]:bg-muted/40">
                <td className={cn(td, "text-left font-mono text-[0.72rem]")}>{e.employee_code}</td>
                <td className={cn(td, "text-left")}>
                  <p className="truncate font-medium" title={e.full_name}>{e.full_name}</p>
                  <p className="truncate text-[0.68rem] text-muted-foreground">{L.dept(e.department_id)}</p>
                </td>
                <td className={cn(td, el.opening < 0 && "text-destructive")} title={r.encashed ? `${n(r.encashed)} day(s) encashed` : undefined}>
                  {n(el.opening)}
                </td>
                <td className={cn(td, "text-left text-[0.72rem]")}>
                  <p className="truncate">{fmtDate(e.date_of_joining)}</p>
                  {el.completes_240 && (
                    <p className={cn("truncate text-[0.66rem]", el.eligible_240 ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")} title={el.eligible_240 ? "Completed 240 days" : "Not yet 240 days"}>
                      240: {fmtDate(el.completes_240)}
                    </p>
                  )}
                </td>
                {el.months.map((m) => {
                  if (m.future) return <td key={m.month} className={cn(td, "text-muted-foreground/40")}>·</td>;
                  const click = canEdit ? () => onCell(r, m) : undefined;
                  const marks = [m.used_el ? `E${n(m.used_el)}` : "", m.used_cl ? `C${n(m.used_cl)}` : ""].filter(Boolean).join(" ");
                  return (
                    <td
                      key={m.month}
                      className={cn(td, SOURCE_STYLE[m.source], click && "cursor-pointer hover:bg-secondary")}
                      onClick={click}
                      title={`${monthName(m.month, year)} · WD ${n(m.worked_days)} · EL ${n(m.used_el)} · CL ${n(m.used_cl)} · Paid ${n(paidDays(m))}${click ? " · click to edit" : ""}`}
                      tabIndex={click ? 0 : undefined}
                      role={click ? "button" : undefined}
                      onKeyDown={click ? (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), click()) : undefined}
                    >
                      <span className={cn("font-medium", paidDays(m) === 0 && "text-muted-foreground/50")}>{n(paidDays(m))}</span>
                      {marks && <span className="block truncate text-[0.62rem] leading-none text-violet-700 dark:text-violet-300">{marks}</span>}
                    </td>
                  );
                })}
                <td className={td}>{n(el.enjoyed)}</td>
                <td className={cn(td, el.bal_from_opening < 0 && "text-destructive")}>{n(el.bal_from_opening)}</td>
                <td className={td}>{n(el.twd)}</td>
                <td className={cn(td, "font-medium text-emerald-700 dark:text-emerald-400")}>{n(el.earned)}</td>
                <td className={cn(td, "font-semibold", el.balance < 0 ? "text-destructive" : "text-brand-blue")}>{n(el.balance)}</td>
                <td className={td} title={el.cl_adjust ? `Includes a CL adjustment of ${n(el.cl_adjust)} from the sheet` : undefined}>
                  {el.cl_balance === null ? <span className="text-[0.68rem] text-muted-foreground">Left</span> : <span className={cn(el.cl_balance < 0 && "text-destructive")}>{n(el.cl_balance)}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="sticky bottom-0 z-10 bg-muted text-[0.72rem] font-semibold">
          <tr>
            <td className={td} />
            <td className={cn(td, "text-left")}>Total</td>
            <td className={td}>{n(totals.opening)}</td>
            <td className={td} colSpan={13} />
            <td className={td}>{n(totals.enjoyed)}</td>
            <td className={td}>{n(totals.balOpen)}</td>
            <td className={td}>{n(totals.twd)}</td>
            <td className={td}>{n(totals.earned)}</td>
            <td className={cn(td, totals.balance < 0 && "text-destructive")}>{n(totals.balance)}</td>
            <td className={td} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** The sheet layout: WD / EL / CL / Paid per month (scrolls sideways on smaller screens). */
function DetailTable({ year, rows, canEdit, onCell, totals }: RegisterTableProps) {
  const L = useLookups();
  const th = "border-b border-r px-2 py-1.5 text-[11px] font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase";
  const td = "border-b border-r px-2 py-1.5 text-right tabular whitespace-nowrap";
  const stickyA = "sticky left-0 z-10 w-[76px] min-w-[76px] bg-card";
  const stickyB = "sticky left-[76px] z-10 w-[200px] min-w-[200px] bg-card shadow-[1px_0_0_var(--border)]";
  const zero = (v: number) => <span className={cn(v === 0 && "text-muted-foreground/50")}>{n(v)}</span>;
  const tail = ["Comp 240 days", "EL enjoyed", "Bal from opening", "TWD", "EL earned", "Balance EL", "Balance CL"];

  return (
    <div className="scrollbar-thin max-h-[70vh] overflow-auto">
      <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
        <thead className="sticky top-0 z-20 bg-muted">
          <tr>
            <th rowSpan={2} className={cn(th, stickyA, "bg-muted text-left")}>Card no</th>
            <th rowSpan={2} className={cn(th, stickyB, "bg-muted text-left")}>Name</th>
            <th rowSpan={2} className={cn(th, "text-right")}>{year}<br />Opening EL</th>
            <th rowSpan={2} className={cn(th, "text-left")}>DOJ</th>
            {MONTH_LABELS.map((_, i) => (
              <th key={i} colSpan={4} className={cn(th, "text-center text-foreground")}>{monthName(i + 1, year)}</th>
            ))}
            {tail.map((h) => (
              <th key={h} rowSpan={2} className={cn(th, "max-w-[84px] text-right whitespace-normal")}>{h}</th>
            ))}
          </tr>
          <tr>
            {MONTH_LABELS.flatMap((_, i) =>
              ["WD", "EL", "CL", "Paid"].map((s) => (
                <th key={`${i}-${s}`} className={cn(th, "text-right font-medium normal-case")}>{s}</th>
              )),
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const e = r.employee;
            const el = r.el;
            return (
              <tr key={e.id} className="group hover:[&>td]:bg-muted/40">
                <td className={cn(td, stickyA, "text-left font-mono text-xs")}>{e.employee_code}</td>
                <td className={cn(td, stickyB, "text-left")}>
                  <p className="max-w-[190px] truncate font-medium">{e.full_name}</p>
                  <p className="max-w-[190px] truncate text-[11px] text-muted-foreground">{[e.father_name, L.dept(e.department_id)].filter((x) => x && x !== "—").join(" · ") || "—"}</p>
                </td>
                <td className={cn(td, el.opening < 0 && "text-destructive")} title={r.encashed ? `${n(r.encashed)} day(s) encashed` : r.openingFrom === "previous_year" ? `Closing balance of ${year - 1}` : undefined}>
                  {n(el.opening)}
                  {r.encashed > 0 && <span className="ml-1 text-[10px] text-muted-foreground">enc</span>}
                </td>
                <td className={cn(td, "text-left text-xs")}>{fmtDate(e.date_of_joining)}</td>
                {el.months.flatMap((m) => {
                  const cls = cn(td, SOURCE_STYLE[m.source], m.future && "text-muted-foreground/40", canEdit && !m.future && "cursor-pointer hover:bg-secondary");
                  const click = canEdit && !m.future ? () => onCell(r, m) : undefined;
                  const title = canEdit && !m.future ? `${monthName(m.month, year)} · ${m.source === "computed" ? "computed" : m.source} · click to ${m.source === "computed" ? "override" : "edit or revert"}` : undefined;
                  if (m.future) return [0, 1, 2, 3].map((k) => <td key={`${m.month}-${k}`} className={cls}>·</td>);
                  return [
                    <td
                      key={`${m.month}-wd`}
                      className={cls}
                      onClick={click}
                      title={title}
                      tabIndex={click ? 0 : undefined}
                      role={click ? "button" : undefined}
                      aria-label={click ? `${e.full_name}, ${monthName(m.month, year)}: edit` : undefined}
                      onKeyDown={click ? (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), click()) : undefined}
                    >
                      {zero(m.worked_days)}
                    </td>,
                    <td key={`${m.month}-el`} className={cls} onClick={click} title={title}>{zero(m.used_el)}</td>,
                    <td key={`${m.month}-cl`} className={cls} onClick={click} title={title}>{zero(m.used_cl)}</td>,
                    <td key={`${m.month}-pd`} className={cn(cls, "font-medium")} onClick={click} title={title}>{zero(paidDays(m))}</td>,
                  ];
                })}
                <td className={cn(td, "text-left text-xs")}>
                  {el.completes_240 ? (
                    <span className={cn(el.eligible_240 ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")} title={el.eligible_240 ? "Completed 240 days" : "Not yet 240 days"}>
                      {fmtDate(el.completes_240)}
                    </span>
                  ) : "—"}
                </td>
                <td className={td}>{n(el.enjoyed)}</td>
                <td className={cn(td, el.bal_from_opening < 0 && "text-destructive")}>{n(el.bal_from_opening)}</td>
                <td className={td}>{n(el.twd)}</td>
                <td className={cn(td, "font-medium text-emerald-700 dark:text-emerald-400")}>{n(el.earned)}</td>
                <td className={cn(td, "font-semibold", el.balance < 0 ? "text-destructive" : "text-brand-blue")}>{n(el.balance)}</td>
                <td className={td} title={el.cl_adjust ? `Includes a CL adjustment of ${n(el.cl_adjust)} from the sheet` : undefined}>
                  {el.cl_balance === null ? <Badge variant="secondary" className="font-normal">Left</Badge> : <span className={cn(el.cl_balance < 0 && "text-destructive")}>{n(el.cl_balance)}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="sticky bottom-0 z-10 bg-muted font-semibold">
          <tr>
            <td className={cn(td, stickyA, "bg-muted text-left")} />
            <td className={cn(td, stickyB, "bg-muted text-left")}>Total (filtered)</td>
            <td className={td}>{n(totals.opening)}</td>
            <td className={td} colSpan={1 + 48 + 1} />
            <td className={td}>{n(totals.enjoyed)}</td>
            <td className={td}>{n(totals.balOpen)}</td>
            <td className={td}>{n(totals.twd)}</td>
            <td className={td}>{n(totals.earned)}</td>
            <td className={cn(td, totals.balance < 0 && "text-destructive")}>{n(totals.balance)}</td>
            <td className={td} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Month override / revert                                             */
/* ------------------------------------------------------------------ */

function MonthDialog({ year, value, onClose }: { year: number; value: { entry: RegisterEntry; month: ElMonth } | null; onClose: () => void }) {
  const confirm = useConfirm();
  const [form, setForm] = useState({ wd: "", el: "", cl: "", paid: "", remarks: "" });
  const [key, setKey] = useState("");
  const k = value ? `${value.entry.employee.id}|${value.month.month}|${value.month.register_id}` : "";
  if (k !== key) {
    setKey(k);
    if (value) {
      const m = value.month;
      setForm({ wd: n(m.worked_days), el: n(m.used_el), cl: n(m.used_cl), paid: m.paid_days == null ? "" : n(m.paid_days), remarks: "" });
    }
  }
  const save = useAction(
    () =>
      saveMonth(value!.entry.employee.id, year, value!.month.month, {
        worked_days: Number(form.wd || 0),
        used_el: Number(form.el || 0),
        used_cl: Number(form.cl || 0),
        paid_days: form.paid.trim() === "" ? null : Number(form.paid),
        remarks: form.remarks,
      }),
    { success: "Month saved – the register uses these figures now", onSuccess: onClose },
  );
  const revert = useAction(() => revertMonth(value!.month.register_id!), { success: "Reverted to attendance & approved leave", onSuccess: onClose });
  const m = value?.month;
  const sourceText = m?.source === "import" ? "Imported from the leave sheet" : m?.source === "manual" ? "Manual override" : "Computed from attendance and approved leave";
  const set = (f: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((s) => ({ ...s, [f]: e.target.value }));
  const total = Number(form.wd || 0) + Number(form.el || 0) + Number(form.cl || 0);

  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{value ? `${value.entry.employee.full_name} · ${monthName(value.month.month, year)}` : "Month"}</DialogTitle>
          <DialogDescription>{sourceText}. Saving stores these figures as a manual override for this month.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <div className="grid grid-cols-3 gap-3">
            <Field label="Worked days (WD)"><Input type="number" inputMode="decimal" step={0.5} min={0} max={31} value={form.wd} onChange={set("wd")} required /></Field>
            <Field label="Used EL"><Input type="number" inputMode="decimal" step={0.5} min={0} max={31} value={form.el} onChange={set("el")} /></Field>
            <Field label="Used CL"><Input type="number" inputMode="decimal" step={0.5} min={0} max={31} value={form.cl} onChange={set("cl")} /></Field>
          </div>
          <Field label="Paid days" hint={`Leave blank to use WD + EL + CL (${n(total)}).`}>
            <Input type="number" inputMode="decimal" step={0.5} min={0} value={form.paid} onChange={set("paid")} placeholder={n(total)} />
          </Field>
          <Field label="Remarks"><Textarea rows={2} value={form.remarks} onChange={set("remarks")} placeholder="Why the figures were changed" /></Field>
          <DialogFooter className="gap-2 sm:justify-between">
            {m?.register_id ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                disabled={revert.isPending}
                onClick={async () => {
                  if (await confirm({ title: "Revert this month?", description: "The stored figures are removed and the month is computed from attendance and approved leave again.", confirmText: "Revert", destructive: true }))
                    await revert.mutateAsync(undefined);
                }}
              >
                <Undo2 /> Revert to computed
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save month</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Import the leave sheet                                              */
/* ------------------------------------------------------------------ */

function ElImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const actor = useActor();
  const L = useLookups();
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ElImportParse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [opts, setOpts] = useState({ opening: true, monthly: true, clBalance: true, sync: true });
  const [months, setMonths] = useState<Set<number>>(new Set());
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof importRegister>> | null>(null);

  const reset = () => {
    setFile(null);
    setParsed(null);
    setParseError(null);
    setResult(null);
    setProgress(0);
  };
  const close = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };
  const pick = async (f: File | null) => {
    reset();
    setFile(f);
    if (!f) return;
    try {
      const p = parseElRegister(await f.arrayBuffer());
      setParsed(p);
      setMonths(new Set(p.monthsWithData));
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "Could not read the file.");
    }
  };
  const match = useMemo(() => (parsed ? matchCards(parsed, actor.company, L.directory) : null), [parsed, actor.company, L.directory]);
  const run = useAction(
    () => importRegister(actor, parsed!, { opening: opts.opening, months: opts.monthly ? [...months].sort((a, b) => a - b) : [], clBalance: opts.clBalance, sync: opts.sync }, (d, t) => setProgress(t ? Math.round((d / t) * 100) : 100)),
    { success: (r) => `EL register ${r.year} imported for ${r.matched} employee(s)`, onSuccess: (r) => setResult(r) },
  );
  const blocked = !parsed || parsed.errors.length > 0 || !match?.matched.length || (!opts.opening && !(opts.monthly && months.size) && !opts.clBalance);

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import EL register</DialogTitle>
          <DialogDescription>Upload the leave sheet (Card No, opening EL, DOJ and JAN…DEC month groups with WD / USED EL / USED CL / Paid Day).</DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
              <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" />
              <div className="text-sm">
                <p className="font-medium">Imported {result.year} for {result.matched} employee(s)</p>
                <p className="text-muted-foreground">
                  {result.monthRows} month row(s), {result.balanceRows} balance update(s){result.synced ? `, balances recalculated for ${result.synced.employees} employee(s)` : ""}.
                </p>
              </div>
            </div>
            {result.unmatched.length > 0 && <UnmatchedList cards={result.unmatched} />}
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <FileInput value={file} onChange={(f) => void pick(f as File | null)} accept=".xlsx,.xls,.csv" label="Choose the leave sheet" />
            {parseError && <p className="text-sm text-destructive">{parseError}</p>}
            {parsed && (
              <>
                {parsed.errors.length > 0 && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <p className="font-medium text-destructive">The sheet can't be imported</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{parsed.errors.slice(0, 8).map((e) => <li key={e}>{e}</li>)}</ul>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Stat label="Year" value={parsed.year ?? "—"} />
                  <Stat label="Rows" value={parsed.rows.length} />
                  <Stat label="Matched" value={match?.matched.length ?? 0} tone="text-emerald-700 dark:text-emerald-400" />
                  <Stat label="Not matched" value={match?.unmatched.length ?? 0} tone={match?.unmatched.length ? "text-amber-700 dark:text-amber-400" : undefined} />
                </div>
                {match && match.unmatched.length > 0 && <UnmatchedList cards={match.unmatched} />}
                {parsed.warnings.length > 0 && (
                  <details className="rounded-lg border p-3 text-xs">
                    <summary className="cursor-pointer font-medium">{parsed.warnings.length} warning(s)</summary>
                    <ul className="mt-2 list-disc space-y-0.5 pl-5">{parsed.warnings.slice(0, 30).map((w) => <li key={w}>{w}</li>)}</ul>
                  </details>
                )}

                <div className="space-y-3 rounded-lg border p-3">
                  <OptionRow label={`Import opening EL for ${parsed.year ?? "the year"}`} hint="Sets each employee's opening EL (negative values are kept)." checked={opts.opening} onChange={(v) => setOpts((o) => ({ ...o, opening: v }))} />
                  <OptionRow label="Import monthly figures" hint="Stored months override attendance-based figures; revert any month later." checked={opts.monthly} onChange={(v) => setOpts((o) => ({ ...o, monthly: v }))} />
                  {opts.monthly && (
                    <div className="flex flex-wrap gap-1.5 pl-1">
                      {parsed.months.map((m) => {
                        const on = months.has(m);
                        const has = parsed.monthsWithData.includes(m);
                        return (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setMonths((s) => { const x = new Set(s); if (x.has(m)) x.delete(m); else x.add(m); return x; })}
                            className={cn("rounded-md border px-2 py-1 text-xs font-medium", on ? "border-brand-blue bg-brand-blue text-white" : "bg-card text-muted-foreground hover:bg-secondary", !has && !on && "opacity-60")}
                            aria-pressed={on}
                            title={has ? "Has data" : "No figures in the sheet"}
                          >
                            {MONTH_LABELS[m - 1]}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <OptionRow label="Keep the sheet's CL balance" hint="BAL CL is typed in the sheet; the difference from quota − used CL is kept as an adjustment." checked={opts.clBalance} onChange={(v) => setOpts((o) => ({ ...o, clBalance: v }))} />
                  <OptionRow label="Recalculate balances after import" hint="Writes opening / earned / enjoyed EL and CL used into leave balances." checked={opts.sync} onChange={(v) => setOpts((o) => ({ ...o, sync: v }))} />
                </div>
                {run.isPending && <Progress value={progress} className="h-1.5" />}
              </>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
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

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border bg-muted/20 px-3 py-2">
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className={cn("text-lg font-semibold tabular", tone)}>{value}</p>
    </div>
  );
}

function OptionRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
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

function UnmatchedList({ cards }: { cards: string[] }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
      <p className="font-medium">{cards.length} card number(s) have no matching employee</p>
      <p className="mt-1 max-h-24 overflow-y-auto font-mono text-xs break-words text-muted-foreground">{cards.join(", ")}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* EL Encashment (Sheet2)                                              */
/* ------------------------------------------------------------------ */

interface EncashRow {
  entry: RegisterEntry;
  /** Opening before any encashment this year. */
  opening: number;
  hold: number;
  excess: number;
  gross: number | null;
  amount: number | null;
  done: boolean;
}

export function ElEncashmentTab() {
  const { can, canSeeSalary, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const [year, setYear] = useState(String(YEAR));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const y = Number(year);
  const q = useElRegister(y);
  const policy = q.data?.policy;
  const canEncash = can("leave", "approve") || can("payroll", "edit");

  const candidates = useMemo(
    () => (q.data && policy ? q.data.rows.filter((r) => fix(r.opening + r.encashed) > policy.el_hold_limit) : []),
    [q.data, policy],
  );
  const ids = candidates.map((r) => r.employee.id);
  const gross = useQuery({ queryKey: ["salary_structures", "el-gross", ids], queryFn: () => currentGross(ids), enabled: canSeeSalary && ids.length > 0 });

  const rows: EncashRow[] = useMemo(() => {
    if (!policy) return [];
    return candidates.map((entry) => {
      const opening = fix(entry.opening + entry.encashed);
      const g = canSeeSalary ? gross.data?.get(entry.employee.id) ?? null : null;
      const calc = encashment(opening, g, policy);
      return { entry, opening, hold: calc.hold, excess: calc.excess, gross: g, amount: calc.amount, done: entry.encashed > 0 && entry.opening <= policy.el_hold_limit };
    });
  }, [candidates, gross.data, canSeeSalary, policy]);
  const pending = rows.filter((r) => !r.done);
  const totalExcess = fix(rows.reduce((a, r) => a + r.excess, 0));
  const totalAmount = rows.reduce((a, r) => a + (r.amount ?? 0), 0);

  const run = useAction((list: string[]) => encash(actor, list, y), {
    success: (r) => `${r.days} EL day(s) encashed for ${r.people} employee(s)`,
    onSuccess: () => setSelected(new Set()),
  });

  const doEncash = async () => {
    if (!policy) return;
    const list = selected.size ? pending.filter((r) => selected.has(r.entry.employee.id)) : pending;
    if (!list.length) return;
    const days = fix(list.reduce((a, r) => a + r.excess, 0));
    const amount = canSeeSalary ? list.reduce((a, r) => a + (r.amount ?? 0), 0) : null;
    if (
      await confirm({
        title: `Encash ${days} EL day(s) for ${list.length} employee(s)?`,
        description: `Opening EL above ${policy.el_hold_limit} days is paid out${amount !== null ? ` (${fmtMoney(amount, true)} in total)` : ""} and each opening EL is held at ${policy.el_hold_limit}. This is recorded in the audit log.`,
        confirmText: `Encash & hold at ${policy.el_hold_limit}`,
      })
    )
      await run.mutateAsync(list.map((r) => r.entry.employee.id));
  };

  const columns: Column<EncashRow>[] = [
    { key: "sr", header: "Sr.", cell: (r) => <span className="text-muted-foreground tabular">{rows.indexOf(r) + 1}</span> },
    { key: "card", header: "Card no", cell: (r) => <span className="font-mono text-xs">{r.entry.employee.employee_code}</span>, sort: (r) => r.entry.employee.employee_code },
    { key: "name", header: "Name", cell: (r) => <span className="font-medium">{r.entry.employee.full_name}</span>, sort: (r) => r.entry.employee.full_name },
    { key: "father", header: "Father / Husband", cell: (r) => <span className="text-muted-foreground">{r.entry.employee.father_name ?? "—"}</span> },
    { key: "dept", header: "Department", cell: (r) => L.dept(r.entry.employee.department_id), sort: (r) => L.dept(r.entry.employee.department_id) },
    { key: "gross", header: "Gross salary", className: "text-right tabular", headerClassName: "text-right", hidden: !canSeeSalary, cell: (r) => (r.gross === null ? "—" : fmtMoney(r.gross)) },
    { key: "opening", header: `Opening EL ${y}`, className: "text-right tabular", headerClassName: "text-right", cell: (r) => n(r.opening), sort: (r) => r.opening },
    { key: "hold", header: `Hold EL (${policy?.el_hold_limit ?? ""})`, className: "text-right tabular", headerClassName: "text-right", cell: (r) => n(r.hold) },
    { key: "excess", header: "Excess EL", className: "text-right tabular font-semibold", headerClassName: "text-right", cell: (r) => n(r.excess), sort: (r) => r.excess },
    { key: "amount", header: "Amount", className: "text-right tabular font-semibold", headerClassName: "text-right", hidden: !canSeeSalary, cell: (r) => (r.amount === null ? "—" : fmtMoney(r.amount, true)), sort: (r) => r.amount ?? 0 },
    { key: "status", header: "Status", cell: (r) => (r.done ? <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Encashed</Badge> : <Badge variant="outline">Pending</Badge>) },
  ];

  const exportSheet = () => {
    if (!policy || !company) return;
    downloadWorkbook(`el-encashment-${y}`, [
      {
        name: `EL ENCASHMENT ${y - 1}-${String(y).slice(2)}`,
        sheet: buildEncashSheet(
          y,
          rows.map((r) => ({
            card: cardNo(r.entry.employee.employee_code, company.employee_code_prefix),
            name: r.entry.employee.full_name,
            father: r.entry.employee.father_name,
            department: L.dept(r.entry.employee.department_id),
            gross: r.gross,
            opening: r.opening,
            hold: r.hold,
            excess: r.excess,
            amount: r.amount,
          })),
          policy,
        ),
      },
    ]);
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Above hold limit" value={rows.length} icon={Users} tone="blue" loading={q.isLoading} hint={policy ? `Opening EL > ${policy.el_hold_limit}` : undefined} />
        <StatCard label="Pending encashment" value={pending.length} icon={AlertTriangle} tone="amber" loading={q.isLoading} />
        <StatCard label="Excess EL days" value={n(totalExcess)} icon={Scale} tone="violet" loading={q.isLoading} />
        <StatCard label="Amount" value={canSeeSalary ? fmtMoney(totalAmount) : "Hidden"} icon={Banknote} tone="green" loading={q.isLoading || (canSeeSalary && gross.isLoading && ids.length > 0)} hint={policy ? `Gross × excess ÷ ${policy.el_encash_divisor}` : undefined} />
      </div>
      <Section
        title={`EL encashment · ${y - 1}-${String(y).slice(2)}`}
        description={policy ? `Excess = opening EL ${y} − hold (${policy.el_hold_limit}); amount = monthly gross × excess ÷ ${policy.el_encash_divisor}.${canSeeSalary ? "" : " Amounts are visible to payroll users only."}` : undefined}
        contentClassName="p-0"
        actions={
          <>
            <SelectField value={year} onChange={(v) => { setYear(v); setSelected(new Set()); }} options={YEARS} className="w-[100px]" size="sm" />
            <ExportMenu entity="EL encashment" disabled={!rows.length} onExcel={exportSheet} />
            {canEncash && (
              <Button size="sm" disabled={!pending.length || run.isPending} onClick={() => void doEncash()}>
                {run.isPending ? <Loader2 className="animate-spin" /> : <RotateCcw />} Encash & hold at {policy?.el_hold_limit ?? 30}{selected.size ? ` (${selected.size})` : ""}
              </Button>
            )}
          </>
        }
      >
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.entry.employee.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          selectable={canEncash && pending.length > 0}
          selected={selected}
          onSelectedChange={(s) => setSelected(new Set([...s].filter((id) => pending.some((p) => p.entry.employee.id === id))))}
          empty={{ title: `Nobody is above the hold limit for ${y}`, description: policy ? `Employees whose opening EL exceeds ${policy.el_hold_limit} days appear here.` : undefined, icon: Banknote }}
          footer={
            rows.length > 0 && (
              <div className="flex flex-wrap items-center justify-end gap-x-8 gap-y-1 border-t bg-muted/40 px-4 py-2.5 text-sm font-semibold">
                <span>TOTAL</span>
                <span className="tabular">Excess {n(totalExcess)} day(s)</span>
                {canSeeSalary && <span className="tabular">{fmtMoney(totalAmount, true)}</span>}
              </div>
            )
          }
        />
      </Section>
    </div>
  );
}
