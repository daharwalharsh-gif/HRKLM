import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeft, BadgeCheck, Banknote, Calculator, CalendarCheck2, Check, CircleDollarSign, Download, Eye, FileDown, Landmark, Lock, LockOpen,
  ChevronRight, MoreHorizontal, Pencil, Plus, ReceiptIndianRupee, Trash2, UserCheck, UserMinus, Users, Wallet, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { EmployeePicker, Field, SearchInput, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f } from "@/data";
import type { Company, PayLine, Payroll, Payslip } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRow, useRows } from "@/hooks/use-data";
import { useLookups, type Lookups } from "@/hooks/use-lookups";
import { PAYROLL_STATUSES, labelOf, payrollMethod, sheetRules } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { amountInWords, fmtDateTime, fmtMoney, fmtMonth, fmtNumber, monthEnd } from "@/lib/format";
import { downloadPayslip, exportTablePdf, rs } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { adjustPayslip, approveRun, approveSingles, deleteRun, lockAttendance, markPaid, processEmployee, processRun, unlockAttendance, type ProcessResult } from "@/services/payroll";
import { CalcSteps, SalarySheet, SheetRulesCard, previewRow } from "./salary-sheet";

/* ------------------------------------------------------------------ */
/* Shared: workflow pipeline                                           */
/* ------------------------------------------------------------------ */

export const PAYROLL_STEPS = [
  { label: "Attendance Lock", icon: Lock },
  { label: "Fetch Employee Salary", icon: Users },
  { label: "Calculate Payable Days", icon: CalendarCheck2 },
  { label: "Calculate Allowances", icon: Plus },
  { label: "Calculate Deductions", icon: UserMinus },
  { label: "Payroll Approval", icon: BadgeCheck },
  { label: "Generate Payslip", icon: ReceiptIndianRupee },
];

/** Number of workflow steps completed by a run. */
export function completedSteps(run: Pick<Payroll, "status" | "attendance_locked"> | null | undefined): number {
  if (!run) return 0;
  if (run.status === "approved" || run.status === "paid") return 7;
  if (run.status === "processed") return 5;
  return run.attendance_locked ? 1 : 0;
}

/** How one step shows on a run page: its state, a short note and what a click on it does. */
export interface StepView {
  state?: "done" | "current" | "todo";
  note?: string | null;
  /** What clicking the step does (shown as its tooltip). */
  hint?: string;
  onClick?: () => void;
}

export function PayrollPipeline({
  run,
  compact,
  view,
  disabled,
}: {
  run: Pick<Payroll, "status" | "attendance_locked"> | null | undefined;
  compact?: boolean;
  /** Per-step state and click action; without it the steps follow the run's status. */
  view?: StepView[];
  disabled?: boolean;
}) {
  const done = completedSteps(run);
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" aria-label="Payroll workflow progress">
      {PAYROLL_STEPS.map((s, i) => {
        const v = view?.[i];
        const state = v?.state ?? (i < done ? "done" : i === done && run ? "current" : "todo");
        const act = v?.onClick && !disabled ? v.onClick : undefined;
        return (
          <li
            key={s.label}
            role={act ? "button" : undefined}
            tabIndex={act ? 0 : undefined}
            title={act ? v?.hint : undefined}
            aria-label={act ? `Step ${i + 1}: ${s.label} — ${v?.hint ?? ""}` : undefined}
            onClick={act}
            onKeyDown={act ? (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), act()) : undefined}
            className={cn(
              "relative flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition",
              state === "done" && "border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/5",
              state === "current" && "border-brand-blue/40 bg-secondary shadow-sm ring-2 ring-brand-blue/15",
              state === "todo" && "bg-card",
              act && "cursor-pointer outline-none hover:-translate-y-0.5 hover:border-brand-blue hover:shadow-md focus-visible:ring-2 focus-visible:ring-brand-blue",
            )}
          >
            <span
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                state === "done" && "bg-emerald-600 text-white",
                state === "current" && "bg-brand-blue text-white",
                state === "todo" && "bg-muted text-muted-foreground",
              )}
            >
              {state === "done" ? <Check className="size-3.5" /> : <s.icon className="size-3.5" />}
            </span>
            <span className="min-w-0">
              {!compact && <span className="block text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">Step {i + 1}</span>}
              <span className={cn("block text-xs leading-tight font-medium", state === "todo" && "text-muted-foreground")}>{s.label}</span>
              {v?.note && <span className="mt-0.5 block text-[10px] leading-tight text-muted-foreground">{v.note}</span>}
              {act && state !== "done" && <span className="mt-0.5 flex items-center gap-0.5 text-[10px] font-semibold text-brand-blue">Click to continue <ChevronRight className="size-3" /></span>}
              {act && state === "done" && <span className="mt-0.5 block text-[10px] font-medium text-emerald-700 dark:text-emerald-400">Click to open</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------------ */
/* Shared: payslip detail + PDF                                        */
/* ------------------------------------------------------------------ */

export async function downloadSlipPdf(slip: Payslip, company: Company | null, L: Lookups) {
  const emp = await db.get("employees", slip.employee_id);
  if (!emp) throw new Error("Employee record not accessible");
  const fin = await db
    .list("employee_financials", { filters: [f.eq("employee_id", emp.id)] })
    .then((r) => r.rows[0] ?? null)
    .catch(() => null);
  downloadPayslip({
    company,
    employee: emp,
    financials: fin,
    payslip: slip,
    department: L.dept(emp.department_id),
    designation: L.desig(emp.designation_id),
    branch: L.branch(emp.branch_id),
  });
}

function Lines({ title, lines, total, totalLabel, tone }: { title: string; lines: PayLine[]; total: number; totalLabel: string; tone: "green" | "red" }) {
  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex items-center justify-between border-b bg-muted/50 px-4 py-2">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</p>
        <p className="text-xs text-muted-foreground">Amount</p>
      </div>
      <ul className="divide-y">
        {lines.length ? (
          lines.map((l) => (
            <li key={l.code + l.name} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
              <span className="min-w-0 truncate">
                {l.name}
                {l.code.startsWith("X_") && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">manual</span>}
              </span>
              <span className="tabular">{fmtMoney(l.amount)}</span>
            </li>
          ))
        ) : (
          <li className="px-4 py-3 text-sm text-muted-foreground">None</li>
        )}
      </ul>
      <div className={cn("flex items-center justify-between border-t px-4 py-2.5 text-sm font-semibold", tone === "green" ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
        <span>{totalLabel}</span>
        <span className="tabular">{fmtMoney(total)}</span>
      </div>
    </div>
  );
}

export function PayslipDetail({ slip }: { slip: Payslip }) {
  const { company } = useAuth();
  const sheet = slip.calc ? previewRow(slip.calc, {}, sheetRules(company?.settings)) : null;
  const days: [string, number][] = [
    ["Days in month", slip.days_in_month],
    ["Payable days", slip.payable_days],
    ["Present", slip.present_days],
    ["Paid leave", slip.paid_leave_days],
    ["LOP days", slip.lop_days],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {days.map(([k, v]) => (
          <div key={k} className="rounded-lg border bg-card px-3 py-2 text-center">
            <p className="text-[10.5px] font-medium text-muted-foreground uppercase">{k}</p>
            <p className={cn("text-lg font-semibold tabular", k === "LOP days" && v > 0 && "text-red-600")}>{fmtNumber(v)}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Lines title="Earnings" lines={slip.earnings ?? []} total={slip.gross_earnings} totalLabel="Gross earnings" tone="green" />
        <Lines title="Deductions" lines={slip.deductions ?? []} total={slip.total_deductions} totalLabel="Total deductions" tone="red" />
      </div>
      <div className="bg-hero rounded-xl p-4 text-white">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <p className="text-xs font-semibold tracking-wide text-blue-100 uppercase">Net pay</p>
          <p className="text-2xl font-semibold tabular">{fmtMoney(slip.net_pay)}</p>
        </div>
        <p className="mt-1 text-xs text-blue-100/80">{amountInWords(slip.net_pay)}</p>
      </div>
      <p className="text-xs text-muted-foreground">
        Employer contributions (not part of take-home): PF {fmtMoney(slip.employer_pf)} · ESI {fmtMoney(slip.employer_esi)}
      </p>
      {slip.remarks && <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm">{slip.remarks}</p>}
      {sheet && slip.calc && (
        <details className="rounded-lg border p-3" open>
          <summary className="cursor-pointer text-sm font-semibold">How it's calculated</summary>
          <div className="mt-3">
            <CalcSteps steps={sheet.r.steps} result={sheet.r} calc={sheet.v} />
          </div>
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Adjustments                                                         */
/* ------------------------------------------------------------------ */

const EARNING_PRESETS = ["Piece-rate production", "Incentive", "Arrears", "Overtime"];
const DEDUCTION_PRESETS = ["Advance recovery", "Canteen", "Fine"];
type EditLine = { name: string; amount: string };

function LineEditor({ title, lines, onChange, presets }: { title: string; lines: EditLine[]; onChange: (l: EditLine[]) => void; presets: string[] }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">{title}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...lines, { name: "", amount: "" }])}>
          <Plus /> Add line
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onChange([...lines.filter((l) => l.name || l.amount), { name: p, amount: "" }])}
            className="rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground transition hover:border-brand-blue hover:text-brand-blue"
          >
            + {p}
          </button>
        ))}
      </div>
      {lines.length === 0 && <p className="text-xs text-muted-foreground">No manual lines.</p>}
      {lines.map((l, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            value={l.name}
            placeholder="Description"
            aria-label={`${title} line ${i + 1} description`}
            onChange={(e) => onChange(lines.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))}
          />
          <Input
            value={l.amount}
            type="number"
            min={0}
            step="any"
            placeholder="₹"
            aria-label={`${title} line ${i + 1} amount`}
            className="w-32"
            onChange={(e) => onChange(lines.map((x, k) => (k === i ? { ...x, amount: e.target.value } : x)))}
          />
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => onChange(lines.filter((_, k) => k !== i))} aria-label="Remove line">
            <X />
          </Button>
        </div>
      ))}
    </div>
  );
}

function AdjustDialog({ run, slip, onClose }: { run: Payroll; slip: Payslip | null; onClose: () => void }) {
  const actor = useActor();
  const L = useLookups();
  const init = (prefix: string, list: PayLine[] | undefined): EditLine[] => (list ?? []).filter((l) => l.code.startsWith(prefix)).map((l) => ({ name: l.name, amount: String(l.amount) }));
  const [earn, setEarn] = useState<EditLine[]>([]);
  const [ded, setDed] = useState<EditLine[]>([]);
  const [remarks, setRemarks] = useState("");
  const [key, setKey] = useState<string | null>(null);
  if (slip && key !== slip.id) {
    setKey(slip.id);
    setEarn(init("X_E", slip.earnings));
    setDed(init("X_D", slip.deductions));
    setRemarks(slip.remarks ?? "");
  }
  const act = useAction(
    () =>
      adjustPayslip(
        actor,
        run,
        slip!,
        earn.map((l) => ({ code: "", name: l.name.trim(), amount: Number(l.amount) || 0 })),
        ded.map((l) => ({ code: "", name: l.name.trim(), amount: Number(l.amount) || 0 })),
        remarks.trim() || null,
      ),
    { success: "Payslip recalculated", onSuccess: onClose },
  );
  const invalid = [...earn, ...ded].some((l) => (l.name.trim() && !(Number(l.amount) > 0)) || (!l.name.trim() && Number(l.amount) > 0));
  return (
    <Dialog open={!!slip} onOpenChange={(o) => !o && !act.isPending && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Adjust payslip</DialogTitle>
          <DialogDescription>
            {L.empName(slip?.employee_id)} · {fmtMonth(run.month, true)}. Manual lines are kept when payroll is re-processed; statutory deductions are recalculated.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-2">
          <LineEditor title="Extra earnings" lines={earn} onChange={setEarn} presets={EARNING_PRESETS} />
          <LineEditor title="Extra deductions" lines={ded} onChange={setDed} presets={DEDUCTION_PRESETS} />
        </div>
        <Field label="Remarks">
          <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} placeholder="e.g. 1,240 pcs @ ₹3.50 for style KL-2214" />
        </Field>
        {invalid && <p className="text-xs text-destructive">Each line needs both a description and an amount greater than zero.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={act.isPending}>
            Cancel
          </Button>
          <Button onClick={() => act.mutate(undefined)} disabled={act.isPending || invalid}>
            <Calculator /> Recalculate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Run page                                                            */
/* ------------------------------------------------------------------ */

function ActionButton({ children, ...p }: React.ComponentProps<typeof Button> & { children: ReactNode }) {
  return <Button {...p}>{children}</Button>;
}

export function PayrollRunPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const runQ = useRow("payroll", id);
  const run = runQ.data ?? null;
  const slipsQ = useRows("payslips", { filters: [f.eq("payroll_id", id ?? "")] }, !!id);

  const [search, setSearch] = useState("");
  const [dept, setDept] = useState("");
  const [view, setView] = useState<Payslip | null>(null);
  const [adjust, setAdjust] = useState<Payslip | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [oneOpen, setOneOpen] = useState(false);
  const [oneEmp, setOneEmp] = useState<string | null>(null);

  const lockA = useAction((r: Payroll) => lockAttendance(r), { success: "Attendance locked for payroll" });
  const unlockA = useAction((r: Payroll) => unlockAttendance(r), { success: "Attendance unlocked" });
  // From a workflow step the month may not be locked yet: lock it first.
  const processA = useAction(async (r: Payroll) => processRun(actor, r.attendance_locked ? r : await lockAttendance(r)), {
    success: (r) => `Payroll processed for ${r.processed} employee(s)${r.kept.length ? ` · ${r.kept.length} run on their own left as they are` : ""}`,
    onSuccess: (r) => setResult(r),
  });
  const approveA = useAction((r: Payroll) => approveRun(actor, r), { success: "Payroll approved – payslips published to employees" });
  const singlesA = useAction((r: Payroll) => approveSingles(r), { success: (r) => `${r.approved} payslip(s) approved – published to the employee` });
  const paidA = useAction((r: Payroll) => markPaid(r), { success: "Payroll marked as paid" });
  const deleteA = useAction((r: Payroll) => deleteRun(r), { success: "Payroll run deleted", onSuccess: () => nav("/payroll") });
  const oneA = useAction((x: { r: Payroll; id: string }) => processEmployee(actor, x.r, x.id, { alone: true }), {
    success: (r) => `Payroll processed for ${r.employee.full_name} (${r.employee.employee_code}) · ${fmtNumber(r.slip.payable_days)} paid day(s)`,
    onSuccess: (r) => {
      setOneOpen(false);
      setOneEmp(null);
      setView(r.slip);
    },
  });

  const slips = slipsQ.rows;
  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    return slips
      .filter((s) => {
        const e = L.emp(s.employee_id);
        if (dept && e?.department_id !== dept) return false;
        if (t && !(`${e?.full_name ?? ""} ${e?.employee_code ?? ""}`.toLowerCase().includes(t))) return false;
        return true;
      })
      .sort((a, b) => (L.emp(a.employee_id)?.employee_code ?? "").localeCompare(L.emp(b.employee_id)?.employee_code ?? "", undefined, { numeric: true }));
  }, [slips, search, dept, L]);

  if (runQ.isLoading) return <LoadingState />;
  if (runQ.error) return <ErrorState error={runQ.error} retry={() => runQ.refetch()} />;
  if (!run)
    return (
      <EmptyState
        title="Payroll run not found"
        description="It may have been deleted."
        action={
          <Button asChild variant="outline">
            <Link to="/payroll">Back to payroll</Link>
          </Button>
        }
        className="py-24"
      />
    );

  const editable = run.status === "draft" || run.status === "processed";
  const sheetMode = payrollMethod(company?.settings) === "sheet";
  // Runs paid before the salary sheet (payslips without its calculation) open on the payslips.
  const shownTab = tab ?? (sheetMode && (editable || slips.some((s) => s.calc)) ? "sheet" : "slips");
  const busy = lockA.isPending || unlockA.isPending || processA.isPending || approveA.isPending || paidA.isPending || deleteA.isPending || oneA.isPending || singlesA.isPending;
  const monthLast = monthEnd(run.month);
  const oneHasSlip = !!oneEmp && slips.some((s) => s.employee_id === oneEmp);
  const monthName = fmtMonth(run.month, true);
  const lopTotal = slips.reduce((a, s) => a + Number(s.lop_days || 0), 0);
  // Payslips run for one employee on their own: processing all employees leaves them as they are.
  const alone = slips.filter((s) => s.processed_alone);
  const aloneNames = alone.map((s) => {
    const e = L.emp(s.employee_id);
    return e ? `${e.full_name} (${e.employee_code})` : "1 employee";
  });
  const aloneList = aloneNames.length > 3 ? `${aloneNames.slice(0, 3).join(", ")} and ${aloneNames.length - 3} more` : aloneNames.join(", ");
  const onlySingles = run?.status === "draft" && slips.length > 0 && alone.length === slips.length;
  const pending = alone.filter((s) => s.status !== "approved" && s.status !== "paid");
  const who = alone.length === 1 ? aloneNames[0] : `${alone.length} employees`;

  const doLock = async () => {
    if (await confirm({ title: `Lock attendance for ${monthName}?`, description: "Attendance records for the month become read-only so payable days can't change while payroll is processed. You can unlock until payroll is approved.", confirmText: "Lock attendance" }))
      lockA.mutate(run);
  };
  const doUnlock = async () => {
    if (await confirm({ title: "Unlock attendance?", description: "Attendance becomes editable again. Re-process payroll after making corrections.", confirmText: "Unlock" })) unlockA.mutate(run);
  };
  const doProcess = async () => {
    const keptNote = alone.length ? ` ${alone.length} employee(s) run on their own (${aloneList}) are left as they are — to recalculate one of them use Process one employee.` : "";
    const ok = await confirm(
      run.status === "processed"
        ? { title: "Re-process payroll for all employees?", description: `Payslips are recalculated from current attendance and salary data. Manual adjustments are kept.${keptNote}`, confirmText: "Re-process" }
        : run.attendance_locked
          ? { title: `Process payroll for all employees · ${monthName}?`, description: `Payslips are made for every active employee of the month.${keptNote}`, confirmText: "Process all employees" }
          : { title: `Lock attendance and process all employees · ${monthName}?`, description: `The month's attendance becomes read-only, then payslips are made for every active employee.${keptNote}`, confirmText: "Process all employees" },
    );
    if (ok) processA.mutate(run);
  };
  const doApproveSingles = async () => {
    if (
      await confirm({
        title: `Approve the payslip of ${pending.length === 1 ? aloneNames[alone.indexOf(pending[0])] : `${pending.length} employees`}?`,
        description: `Net pay ${fmtMoney(pending.reduce((a, s) => a + s.net_pay, 0))}. The payslip is published to the employee (My Payslips) and can no longer change. Everyone else's ${monthName} payroll stays open — run it with Process all employees.`,
        confirmText: "Approve payslip",
      })
    )
      singlesA.mutate(run);
  };
  const openSlips = () => {
    setTab("slips");
    if (alone.length === 1) download(alone[0]);
  };

  const doApprove = async () => {
    if (await confirm({ title: `Approve payroll for ${monthName}?`, description: `${slips.length} payslip(s), net payout ${fmtMoney(run.total_net)}. Payslips will be published to employees and can no longer be edited.`, confirmText: "Approve payroll" }))
      approveA.mutate(run);
  };
  const doPaid = async () => {
    if (await confirm({ title: "Mark payroll as paid?", description: "Records the salary disbursement and marks linked expense claims as reimbursed.", confirmText: "Mark as paid" })) paidA.mutate(run);
  };
  const doDelete = async () => {
    if (await confirm({ title: "Delete this payroll run?", description: "All draft payslips for the month are removed and attendance is unlocked.", confirmText: "Delete run", destructive: true })) deleteA.mutate(run);
  };

  // What each workflow step shows and does when clicked.
  const canEdit = editable && can("payroll", "edit");
  const stepView: StepView[] = PAYROLL_STEPS.map(() => ({}));
  if (onlySingles) {
    // A single-employee run: the steps follow that employee; the rest of the month is not run yet.
    stepView[0] = run.attendance_locked ? { state: "done" } : { state: "todo", note: "Only to process all employees" };
    for (const i of [1, 2, 3, 4]) stepView[i] = { state: "done", note: i === 1 ? `Done for ${who}` : null };
    stepView[5] = pending.length
      ? { state: "current", note: `For ${who}`, hint: `Approve the payslip of ${who}`, onClick: can("payroll", "approve") ? doApproveSingles : undefined }
      : { state: "done", note: `Approved: ${who}` };
    stepView[6] = pending.length ? { state: "todo" } : { state: "done", note: "Published to the employee", hint: alone.length === 1 ? "Download the payslip" : "Open the payslips", onClick: openSlips };
  } else {
    if (canEdit && run.status === "draft") {
      if (!run.attendance_locked) stepView[0] = { hint: "Lock attendance for the month", onClick: doLock };
      for (const i of [1, 2, 3, 4]) stepView[i] = { hint: run.attendance_locked ? "Process payroll for all employees" : "Lock attendance and process all employees", onClick: doProcess };
    }
    if (run.status === "processed" && can("payroll", "approve")) stepView[5] = { hint: "Approve the payroll", onClick: doApprove };
    if (run.status === "approved" || run.status === "paid") stepView[6] = { hint: "Open the payslips", onClick: () => setTab("slips") };
  }

  const rowsForExport = () => filtered.map((s) => ({ s, e: L.emp(s.employee_id) }));

  const exportRegisterExcel = () => {
    const earnCols = [...new Map(slips.flatMap((s) => s.earnings ?? []).map((l) => [l.name, l.name])).keys()];
    const dedCols = [...new Map(slips.flatMap((s) => s.deductions ?? []).map((l) => [l.name, l.name])).keys()];
    exportExcel(`Payroll-register-${run.month.slice(0, 7)}`, [
      {
        name: `Register ${run.month.slice(0, 7)}`,
        rows: rowsForExport().map(({ s, e }) => {
          const row: Record<string, string | number | null> = {
            "Employee ID": e?.employee_code ?? "",
            Name: e?.full_name ?? "",
            Department: L.dept(e?.department_id),
            Designation: L.desig(e?.designation_id),
            "Days in month": s.days_in_month,
            "Payable days": s.payable_days,
            "LOP days": s.lop_days,
          };
          for (const c of earnCols) row[c] = (s.earnings ?? []).find((l) => l.name === c)?.amount ?? 0;
          row["Gross earnings"] = s.gross_earnings;
          for (const c of dedCols) row[`(-) ${c}`] = (s.deductions ?? []).find((l) => l.name === c)?.amount ?? 0;
          row["Total deductions"] = s.total_deductions;
          row["Net pay"] = s.net_pay;
          row["Employer PF"] = s.employer_pf;
          row["Employer ESI"] = s.employer_esi;
          row.Status = s.status;
          return row;
        }),
      },
    ]);
  };

  const exportRegisterPdf = () =>
    exportTablePdf({
      filename: `Payroll-register-${run.month.slice(0, 7)}`,
      title: "PAYROLL REGISTER",
      subtitle: monthName,
      company,
      landscape: true,
      columns: ["Emp ID", "Name", "Department", "Payable", "LOP", "Gross", "Deductions", "Net pay", "Employer PF", "Employer ESI"],
      rows: rowsForExport().map(({ s, e }) => [
        e?.employee_code ?? "",
        e?.full_name ?? "",
        L.dept(e?.department_id),
        s.payable_days,
        s.lop_days,
        rs(s.gross_earnings),
        rs(s.total_deductions),
        rs(s.net_pay),
        rs(s.employer_pf),
        rs(s.employer_esi),
      ]),
      summary: [
        ["Employees", String(run.employee_count)],
        ["Gross", rs(run.total_gross)],
        ["Deductions", rs(run.total_deductions)],
        ["Net payout", rs(run.total_net)],
      ],
    });

  const exportBank = async () => {
    try {
      const { rows: fins } = await db.list("employee_financials");
      const byEmp = new Map(fins.map((x) => [x.employee_id, x]));
      const rows = rowsForExport()
        .filter(({ s }) => byEmp.has(s.employee_id) && s.net_pay > 0 && !s.paid_in_fnf)
        .map(({ s, e }) => {
          const fin = byEmp.get(s.employee_id)!;
          return {
            "Employee ID": e?.employee_code ?? "",
            Name: fin.account_holder_name || e?.full_name || "",
            "Bank name": fin.bank_name ?? "",
            "Account number": fin.bank_account_number ?? "",
            IFSC: fin.bank_ifsc ?? "",
            "Net pay": s.net_pay,
            "Payment mode": labelOf([{ value: "bank_transfer", label: "Bank transfer" }, { value: "cash", label: "Cash" }, { value: "cheque", label: "Cheque" }, { value: "upi", label: "UPI" }], fin.payment_mode),
            Narration: `Salary ${fmtMonth(run.month)}`,
          };
        });
      const fnf = filtered.filter((s) => s.paid_in_fnf).length;
      const missing = filtered.length - rows.length - fnf;
      exportExcel(`Bank-statement-${run.month.slice(0, 7)}`, [{ name: "Bank transfer", rows }]);
      if (fnf > 0) toast.info(`${fnf} employee(s) left out – salary paid in their full & final settlement.`);
      if (missing > 0) toast.warning(`${missing} employee(s) skipped – bank details not available or zero net pay.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const downloadAll = async () => {
    if (!filtered.length) return;
    if (!(await confirm({ title: `Download ${filtered.length} payslip PDF(s)?`, description: "Each payslip downloads as a separate file. Your browser may ask permission to download multiple files.", confirmText: "Download" })))
      return;
    setBulk({ done: 0, total: filtered.length });
    let failed = 0;
    for (let i = 0; i < filtered.length; i++) {
      try {
        await downloadSlipPdf(filtered[i], company, L);
      } catch {
        failed++;
      }
      setBulk({ done: i + 1, total: filtered.length });
      await new Promise((r) => setTimeout(r, 350));
    }
    setBulk(null);
    if (failed) toast.error(`${failed} payslip(s) could not be generated`);
    else toast.success("All payslips downloaded");
  };

  const download = (s: Payslip) => downloadSlipPdf(s, company, L).catch((e) => toast.error((e as Error).message));

  const columns: Column<Payslip>[] = [
    { key: "emp", header: "Employee", cell: (s) => <EmployeeCell id={s.employee_id} />, sort: (s) => L.empName(s.employee_id) },
    { key: "dept", header: "Department", cell: (s) => <span className="text-sm text-muted-foreground">{L.dept(L.emp(s.employee_id)?.department_id)}</span>, sort: (s) => L.dept(L.emp(s.employee_id)?.department_id) },
    { key: "payable", header: "Payable", cell: (s) => <span className="tabular">{fmtNumber(s.payable_days)} / {s.days_in_month}</span>, sort: (s) => s.payable_days },
    { key: "lop", header: "LOP", cell: (s) => <span className={cn("tabular", s.lop_days > 0 && "font-medium text-red-600")}>{fmtNumber(s.lop_days)}</span>, sort: (s) => s.lop_days },
    { key: "gross", header: "Gross", cell: (s) => <span className="tabular">{fmtMoney(s.gross_earnings)}</span>, sort: (s) => s.gross_earnings, className: "text-right", headerClassName: "text-right" },
    { key: "ded", header: "Deductions", cell: (s) => <span className="tabular text-muted-foreground">{fmtMoney(s.total_deductions)}</span>, sort: (s) => s.total_deductions, className: "text-right", headerClassName: "text-right" },
    { key: "net", header: "Net pay", cell: (s) => <span className="font-semibold tabular">{fmtMoney(s.net_pay)}</span>, sort: (s) => s.net_pay, className: "text-right", headerClassName: "text-right" },
    {
      key: "status",
      header: "Status",
      cell: (s) => (
        <span className="flex items-center gap-1.5">
          <StatusBadge status={s.status} label={labelOf(PAYROLL_STATUSES, s.status)} />
          {s.paid_in_fnf && (
            <span title="Paid in the employee's full & final settlement; left out of the bank transfer" className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
              Paid in F&F
            </span>
          )}
          {s.processed_alone && (
            <span title="Run for this employee on their own: processing all employees leaves this payslip as it is" className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800 dark:bg-blue-500/15 dark:text-blue-300">
              Single run
            </span>
          )}
          {(s.earnings ?? []).concat(s.deductions ?? []).some((l) => l.code.startsWith("X_")) && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">Adjusted</span>
          )}
        </span>
      ),
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "w-12 text-right",
      cell: (s) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
            <Button variant="ghost" size="icon-sm" aria-label="Payslip actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onClick={() => setView(s)}>
              <Eye /> View payslip
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => download(s)}>
              <FileDown /> Download PDF
            </DropdownMenuItem>
            {editable && can("payroll", "edit") && s.status !== "approved" && s.status !== "paid" && (
              <DropdownMenuItem onClick={() => oneA.mutate({ r: run, id: s.employee_id })} disabled={busy}>
                <Calculator /> Recalculate this employee
              </DropdownMenuItem>
            )}
            {editable && !sheetMode && can("payroll", "edit") && s.status !== "approved" && s.status !== "paid" && (
              <DropdownMenuItem onClick={() => setAdjust(s)}>
                <Pencil /> Adjust earnings / deductions
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  const viewEmp = L.emp(view?.employee_id);

  return (
    <div>
      <Button asChild variant="ghost" size="sm" className="mb-3 -ml-2 text-muted-foreground">
        <Link to="/payroll">
          <ArrowLeft /> All payroll runs
        </Link>
      </Button>
      <PageHeader
        title={`Payroll · ${monthName}`}
        icon={Wallet}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={run.status} label={labelOf(PAYROLL_STATUSES, run.status)} />
            <span className={cn("inline-flex items-center gap-1 text-xs", run.attendance_locked ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
              {run.attendance_locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              {run.attendance_locked ? `Attendance locked ${run.locked_at ? fmtDateTime(run.locked_at) : ""}` : "Attendance not locked"}
            </span>
          </span>
        }
        actions={
          <>
            {editable && can("payroll", "edit") && (
              <ActionButton variant="outline" onClick={() => setOneOpen(true)} disabled={busy}>
                <UserCheck /> Process one employee
              </ActionButton>
            )}
            {editable && can("payroll", "edit") && !run.attendance_locked && (
              <ActionButton onClick={doLock} disabled={busy}>
                <Lock /> Lock attendance
              </ActionButton>
            )}
            {editable && can("payroll", "edit") && run.attendance_locked && (
              <ActionButton variant="outline" onClick={doUnlock} disabled={busy}>
                <LockOpen /> Unlock
              </ActionButton>
            )}
            {editable && can("payroll", "edit") && run.attendance_locked && (
              <ActionButton variant={run.status === "processed" ? "outline" : "default"} onClick={doProcess} disabled={busy}>
                <Calculator /> {run.status === "processed" ? "Re-process" : "Process all employees"}
              </ActionButton>
            )}
            {run.status === "processed" && can("payroll", "approve") && (
              <ActionButton onClick={doApprove} disabled={busy} className="bg-emerald-600 text-white hover:bg-emerald-600/90">
                <BadgeCheck /> Approve
              </ActionButton>
            )}
            {run.status === "approved" && can("payroll", "edit") && (
              <ActionButton onClick={doPaid} disabled={busy}>
                <Banknote /> Mark as paid
              </ActionButton>
            )}
            {slips.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" disabled={busy || !!bulk}>
                    <Download /> {bulk ? `Downloading ${bulk.done}/${bulk.total}` : "Export"}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {can("payroll", "export") && (
                    <>
                      <DropdownMenuItem onClick={exportRegisterExcel}>
                        <FileDown className="text-emerald-600" /> Payroll register (Excel)
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={exportRegisterPdf}>
                        <FileDown className="text-red-600" /> Payroll register (PDF)
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={exportBank}>
                        <Landmark /> Bank transfer statement (Excel)
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem onClick={downloadAll}>
                    <ReceiptIndianRupee /> Download all payslips (PDF)
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {editable && can("payroll", "delete") && (
              <Button variant="ghost" size="icon" onClick={doDelete} disabled={busy} aria-label="Delete payroll run" className="text-destructive hover:text-destructive">
                <Trash2 />
              </Button>
            )}
          </>
        }
      />

      <Section className="mb-6" title="Workflow progress" description="Attendance Lock → Fetch Employee Salary → Payable Days → Allowances → Deductions → Approval → Payslip">
        <PayrollPipeline run={run} view={stepView} disabled={busy} />
        {onlySingles && (
          <div className="mt-3 flex flex-wrap items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
            <UserCheck className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              Payroll has been run for <b>{alone.length} employee(s) only</b>: {aloneList}. The steps above show {alone.length === 1 ? "this employee" : "these employees"}:{" "}
              {pending.length ? "Step 6 approves the payslip." : "the payslip is approved and published to the employee."} Nobody else is processed yet — to run everyone else use
              Process all employees; {alone.length === 1 ? "this employee is" : "these employees are"} left as they are.
            </span>
            {pending.length > 0 && can("payroll", "approve") && (
              <ActionButton size="sm" onClick={doApproveSingles} disabled={busy} className="bg-emerald-600 text-white hover:bg-emerald-600/90">
                <BadgeCheck /> Approve payslip
              </ActionButton>
            )}
          </div>
        )}
        {run.status === "draft" && !run.attendance_locked && (
          <p className="mt-3 text-sm text-muted-foreground">
            {onlySingles ? "For everyone else: l" : "Next: l"}ock attendance for {monthName} so payable days are final, then process all employees.{onlySingles ? "" : " To pay a single employee now, use Process one employee."}
          </p>
        )}
        {run.status === "draft" && run.attendance_locked && <p className="mt-3 text-sm text-muted-foreground">{onlySingles ? "For everyone else: p" : "Next: p"}rocess payroll to calculate payable days, allowances and deductions for every active employee{alone.length ? ` (the ${alone.length} run on their own stay as they are)` : ""}.</p>}
        {run.status === "processed" && alone.length > 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            {alone.length} employee(s) were run on their own ({aloneList}): Re-process leaves them as they are; use Process one employee to recalculate one.
          </p>
        )}
        {run.status === "processed" && (
          <p className="mt-3 text-sm text-muted-foreground">
            {sheetMode ? "Check the salary sheet (days, production, advance, arrear), then approve to publish payslips." : "Review payslips, add manual adjustments (piece-rate, incentives, recoveries) and approve to publish payslips."}
          </p>
        )}
        {run.status === "approved" && <p className="mt-3 text-sm text-muted-foreground">Payslips are published to employees. Export the bank statement and mark the run as paid once salaries are disbursed.</p>}
        {run.status === "paid" && <p className="mt-3 text-sm text-emerald-700 dark:text-emerald-400">Salaries disbursed {run.paid_at ? `on ${fmtDateTime(run.paid_at)}` : ""}.</p>}
      </Section>

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Employees" value={fmtNumber(run.employee_count)} icon={Users} tone="blue" />
        <StatCard label="Gross earnings" value={fmtMoney(run.total_gross)} icon={CircleDollarSign} tone="navy" />
        <StatCard label="Deductions" value={fmtMoney(run.total_deductions)} icon={UserMinus} tone="red" />
        <StatCard label="Net payout" value={fmtMoney(run.total_net)} icon={Wallet} tone="green" />
        <StatCard label="Employer cost" value={fmtMoney(run.total_employer_cost)} icon={Landmark} tone="violet" hint="Gross + employer PF/ESI" />
        <StatCard label="LOP days" value={fmtNumber(lopTotal)} icon={CalendarCheck2} tone="amber" hint="Loss of pay, all employees" />
      </div>

      <Tabs value={shownTab} onValueChange={setTab}>
        {sheetMode && (
          <TabsList className="mb-2">
            <TabsTrigger value="sheet">Salary sheet</TabsTrigger>
            <TabsTrigger value="slips">Payslips</TabsTrigger>
            <TabsTrigger value="rules">How it's calculated</TabsTrigger>
          </TabsList>
        )}
        {sheetMode && (
          <TabsContent value="sheet">
            <SalarySheet run={run} slips={slips} loading={slipsQ.isLoading} editable={editable && can("payroll", "edit")} />
          </TabsContent>
        )}
        {sheetMode && (
          <TabsContent value="rules">
            <SheetRulesCard month={run.month} />
          </TabsContent>
        )}
        <TabsContent value="slips">
      <Section
        title="Payslips"
        description={run.processed_at ? `Last processed ${fmtDateTime(run.processed_at)}` : "Not processed yet"}
        contentClassName="p-0"
        actions={
          <div className="hidden items-center gap-2 md:flex">
            <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" className="w-56" />
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" className="w-44" />
          </div>
        }
      >
        <div className="flex flex-col gap-2 border-b p-3 md:hidden">
          <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" />
          <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(s) => s.id}
          loading={slipsQ.isLoading}
          error={slipsQ.error}
          onRetry={() => slipsQ.refetch()}
          onRowClick={setView}
          empty={
            slips.length
              ? { title: "No payslips match the filters" }
              : {
                  title: "No payslips yet",
                  description: run.attendance_locked ? "Process payroll to generate payslips for all active employees, or process one employee." : "Lock attendance, then process payroll to generate payslips — or process one employee now.",
                  icon: ReceiptIndianRupee,
                }
          }
          footer={
            filtered.length > 0 && (
              <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 border-t bg-muted/30 px-4 py-2.5 text-sm">
                <span className="text-muted-foreground">
                  {filtered.length} employee(s) · Gross <span className="font-medium text-foreground tabular">{fmtMoney(filtered.reduce((a, s) => a + s.gross_earnings, 0))}</span>
                </span>
                <span className="text-muted-foreground">
                  Net <span className="font-semibold text-foreground tabular">{fmtMoney(filtered.reduce((a, s) => a + s.net_pay, 0))}</span>
                </span>
              </div>
            )
          }
        />
      </Section>
        </TabsContent>
      </Tabs>

      <Sheet open={!!view} onOpenChange={(o) => !o && setView(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-3">
              {viewEmp && <EmployeeAvatar name={viewEmp.full_name} photo={viewEmp.photo_url} size={36} />}
              <span>
                {viewEmp?.full_name ?? "Payslip"}
                <span className="block text-xs font-normal text-muted-foreground">
                  {viewEmp?.employee_code} · {L.desig(viewEmp?.designation_id)} · {L.dept(viewEmp?.department_id)}
                </span>
              </span>
            </SheetTitle>
            <SheetDescription>Payslip for {monthName}</SheetDescription>
          </SheetHeader>
          {view && (
            <div className="px-4 pb-6">
              <PayslipDetail slip={view} />
              <div className="mt-5 flex flex-wrap gap-2">
                <Button onClick={() => download(view)}>
                  <FileDown /> Download PDF
                </Button>
                {editable && !sheetMode && can("payroll", "edit") && view.status !== "approved" && view.status !== "paid" && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setAdjust(view);
                      setView(null);
                    }}
                  >
                    <Pencil /> Adjust
                  </Button>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <AdjustDialog run={run} slip={adjust} onClose={() => setAdjust(null)} />

      <Dialog open={oneOpen} onOpenChange={(o) => !oneA.isPending && setOneOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (oneEmp) oneA.mutate({ r: run, id: oneEmp });
            }}
          >
            <DialogHeader className="mb-4">
              <DialogTitle>Process one employee</DialogTitle>
              <DialogDescription>
                Calculates {monthName} payroll for a single employee from their attendance and salary now. The rest of the month is not locked or changed, and their paid days show in the Bonus sheet for {monthName}.
              </DialogDescription>
            </DialogHeader>
            <Field label="Employee" required>
              <EmployeePicker value={oneEmp} onChange={setOneEmp} placeholder="Choose an employee" filter={(e) => e.status !== "inactive" && (e.date_of_joining ?? "") <= monthLast} />
            </Field>
            {oneHasSlip && <p className="mt-2 text-xs text-muted-foreground">This employee already has a payslip in this run: it is recalculated, keeping typed inputs and adjustments.</p>}
            <p className="mt-3 text-xs text-muted-foreground">To approve and publish payslips, lock attendance and process the whole month.</p>
            <DialogFooter className="mt-6">
              <Button type="button" variant="outline" onClick={() => setOneOpen(false)} disabled={oneA.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={!oneEmp || oneA.isPending}>
                {oneA.isPending ? <Calculator className="animate-pulse" /> : <Calculator />} {oneHasSlip ? "Recalculate" : "Process payroll"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!result} onOpenChange={(o) => !o && setResult(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Payroll processed</DialogTitle>
            <DialogDescription>
              {result?.processed} payslip(s) calculated for {monthName}. Net payout {fmtMoney(result?.run.total_net)}.
            </DialogDescription>
          </DialogHeader>
          {result && result.kept.length > 0 && (
            <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
              {result.kept.length} employee(s) run on their own earlier were left as they are: {result.kept.slice(0, 5).join(", ")}
              {result.kept.length > 5 ? ` and ${result.kept.length - 5} more` : ""}.
            </p>
          )}
          {result && result.skipped.length > 0 ? (
            <div className="space-y-2">
              <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{result.skipped.length} employee(s) skipped</p>
              <ul className="scrollbar-thin max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">
                {result.skipped.map((s) => (
                  <li key={s.name} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="truncate">{s.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{s.reason}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Set a salary structure from Payroll → Salary structures (or the employee profile), then re-process.</p>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
              <Check className="size-4" /> Every active employee has a payslip.
            </p>
          )}
          <DialogFooter>
            {result && result.skipped.length > 0 && (
              <Button variant="outline" asChild>
                <Link to="/payroll?tab=structures">Open salary structures</Link>
              </Button>
            )}
            <Button onClick={() => setResult(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
