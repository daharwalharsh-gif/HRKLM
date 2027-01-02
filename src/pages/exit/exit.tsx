import { useEffect, useMemo, useState } from "react";
import {
  Ban,
  Calculator,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Download,
  FileText,
  Loader2,
  LogOut,
  PackageCheck,
  Plus,
  Trash2,
  Undo2,
  UserCheck,
  UserX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, FormDialog, SearchInput, SelectField, type FieldDef } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, InfoGrid, LoadingState, PageHeader, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { Company, Employee, ExitRequest, ExitSettlement } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups, type Lookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, EXIT_STATUSES, EXIT_TYPES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { addDays, diffDays, fmtDate, fmtDateTime, fmtMoney, todayISO, toISODate } from "@/lib/format";
import { downloadFnfPdf } from "@/lib/fnf-pdf";
import { FIRM, downloadLetterheadLetter } from "@/lib/letterhead";
import { exportTablePdf } from "@/lib/pdf";
import {
  cancelExit,
  completeExit,
  computeFnf,
  deleteExit,
  hrApproveExit,
  managerApproveExit,
  rejectExit,
  returnAllAssets,
  saveSettlement,
  submitExit,
  suggestSettlement,
  toggleChecklist,
  withdrawExit,
} from "@/services/exit";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Workflow helpers                                                     */
/* ------------------------------------------------------------------ */

const OPEN: ExitRequest["status"][] = ["submitted", "manager_approved", "hr_approved", "notice_period", "clearance", "settlement"];
const POST_HR: ExitRequest["status"][] = ["hr_approved", "notice_period", "clearance", "settlement"];
const isOpen = (r: ExitRequest) => OPEN.includes(r.status);
const checkDone = (r: ExitRequest, key: string) => !!r.checklist.find((c) => c.key === key)?.done;
const lwdOf = (r: ExitRequest) => r.last_working_day ?? r.requested_last_day;

type StageKey = "resignation" | "manager" | "hr" | "notice" | "handover" | "assets" | "finance" | "settlement" | "deactivation";

const STAGES: { key: StageKey; label: string; match: (r: ExitRequest) => boolean }[] = [
  { key: "resignation", label: "Resignation", match: isOpen },
  { key: "manager", label: "Manager approval", match: (r) => r.status === "submitted" },
  { key: "hr", label: "HR approval", match: (r) => r.status === "manager_approved" },
  { key: "notice", label: "Notice period", match: (r) => r.status === "notice_period" || r.status === "hr_approved" },
  { key: "handover", label: "Handover", match: (r) => POST_HR.includes(r.status) && !checkDone(r, "handover") },
  { key: "assets", label: "Asset clearance", match: (r) => POST_HR.includes(r.status) && !checkDone(r, "assets") },
  { key: "finance", label: "Finance clearance", match: (r) => POST_HR.includes(r.status) && !checkDone(r, "finance") },
  { key: "settlement", label: "F&F settlement", match: (r) => r.status === "settlement" },
  { key: "deactivation", label: "Deactivated", match: (r) => r.status === "completed" },
];

/** Per-request progress through the 9 workflow steps. */
function timeline(r: ExitRequest) {
  const lwd = lwdOf(r);
  const hrDone = !!r.hr_approved_at || POST_HR.includes(r.status) || r.status === "completed";
  const steps: { label: string; done: boolean; at?: string | null; sub?: string }[] = [
    { label: "Resignation submitted", done: true, at: r.created_at, sub: fmtDate(r.resignation_date) },
    { label: "Manager approval", done: !!r.manager_approved_at || r.status !== "submitted", at: r.manager_approved_at },
    { label: "HR approval", done: hrDone, at: r.hr_approved_at },
    { label: "Notice period", done: hrDone && (r.status === "completed" || r.status === "settlement" || (!!lwd && lwd <= todayISO())), sub: lwd ? `Last day ${fmtDate(lwd)}` : undefined },
    { label: "Handover", done: checkDone(r, "handover") },
    { label: "Asset clearance", done: checkDone(r, "assets") },
    { label: "Finance clearance", done: checkDone(r, "finance") },
    { label: "Full & final settlement", done: !!r.settlement && (r.status === "settlement" || r.status === "completed"), sub: r.settlement ? fmtMoney(r.settlement.net_payable) : undefined },
    { label: "Employee deactivated", done: r.status === "completed", at: r.completed_at },
  ];
  const current = isOpen(r) ? steps.findIndex((s) => !s.done) : -1;
  return { steps, current };
}

function Timeline({ r }: { r: ExitRequest }) {
  const { steps, current } = timeline(r);
  const stopped = r.status === "rejected" || r.status === "withdrawn" || r.status === "cancelled";
  return (
    <ol className="relative space-y-0">
      {steps.map((s, i) => {
        const isCur = i === current;
        return (
          <li key={s.label} className="relative flex gap-3 pb-4 last:pb-0">
            {i < steps.length - 1 && <span className={cn("absolute top-6 left-[11px] h-[calc(100%-20px)] w-px", s.done ? "bg-emerald-400" : "bg-border")} />}
            <span
              className={cn(
                "relative z-10 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 bg-background",
                s.done && "border-emerald-500 bg-emerald-500 text-white",
                isCur && "border-brand-blue",
                !s.done && !isCur && "border-border",
              )}
            >
              {s.done ? <CheckCircle2 className="size-3.5" /> : isCur ? <span className="size-2 animate-pulse rounded-full bg-brand-blue" /> : <Circle className="size-2 fill-muted text-muted" />}
            </span>
            <div className="min-w-0 pt-0.5">
              <p className={cn("text-sm", s.done ? "font-medium" : isCur ? "font-semibold text-brand-blue" : stopped ? "text-muted-foreground/60" : "text-muted-foreground")}>
                {s.label}
                {isCur && <span className="ml-2 rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">Current</span>}
              </p>
              {(s.sub || (s.done && s.at)) && (
                <p className="text-xs text-muted-foreground">
                  {s.sub}
                  {s.sub && s.done && s.at ? " · " : ""}
                  {s.done && s.at ? fmtDateTime(s.at) : ""}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function ChecklistProgress({ r }: { r: ExitRequest }) {
  const done = r.checklist.filter((c) => c.done).length;
  return (
    <div className="flex items-center gap-2">
      <Progress value={(done / Math.max(1, r.checklist.length)) * 100} className="h-1.5 w-16" />
      <span className="text-xs text-muted-foreground tabular">
        {done}/{r.checklist.length}
      </span>
    </div>
  );
}

function pronouns(e: Employee) {
  if (e.gender === "female") return { title: "Ms.", subj: "She", poss: "her", obj: "her", has: "has" };
  if (e.gender === "male") return { title: "Mr.", subj: "He", poss: "his", obj: "him", has: "has" };
  return { title: "", subj: "They", poss: "their", obj: "them", has: "have" };
}

/** Experience / relieving letter on the K.L. Mahajan & Sons letterhead. */
async function downloadExitLetter(kind: "experience" | "relieving", r: ExitRequest, L: Lookups) {
  const e = await db.get("employees", r.employee_id);
  if (!e) throw new Error("Employee not found");
  const p = pronouns(e);
  const name = `${p.title} ${e.full_name}`.trim();
  const desig = L.desig(e.designation_id);
  const dept = L.dept(e.department_id);
  const last = fmtDate(e.date_of_exit ?? lwdOf(r), "long");
  const body =
    kind === "experience"
      ? [
          `This is to certify that ${name} (Employee ID ${e.employee_code}) was employed with ${FIRM} as ${desig} in the ${dept} department from ${fmtDate(e.date_of_joining, "long")} to ${last}.`,
          `During ${p.poss} tenure, ${p.subj.toLowerCase()} discharged ${p.poss} duties sincerely and diligently. We found ${p.obj} hardworking and honest.`,
          `We wish ${p.obj} every success in future endeavours.`,
        ]
      : [
          `This is to confirm that ${name} (Employee ID ${e.employee_code}), ${desig}, ${dept}, has been relieved from the services of ${FIRM} with effect from the close of business on ${last}, consequent to ${p.poss} ${labelOf(EXIT_TYPES, r.exit_type).toLowerCase()} dated ${fmtDate(r.resignation_date, "long")}.`,
          `${p.subj} ${p.has} completed all exit formalities, including work handover and clearance of company assets and dues.`,
        ];
  const title = kind === "experience" ? "Experience Letter" : "Relieving Letter";
  await downloadLetterheadLetter({
    title,
    ref: `KLM/HR/${kind === "experience" ? "EXP" : "REL"}/${e.employee_code}/${todayISO().slice(0, 4)}`,
    date: fmtDate(todayISO(), "long"),
    to: kind === "experience" ? ["TO WHOMSOEVER IT MAY CONCERN"] : ["To,", name, `Employee ID: ${e.employee_code}`, `${desig}, ${dept}`],
    body,
    filename: `${title.replace(/\s+/g, "-")}-${e.employee_code}-${toISODate(new Date())}.pdf`,
  });
}

/** Full & final statement (PDF) in the company's F&F sheet format, on the letterhead. */
async function downloadFnF(r: ExitRequest, s: ExitSettlement, company: Company | null, L: Lookups) {
  if (!company) throw new Error("Company settings are not loaded yet. Try again.");
  const e = await db.get("employees", r.employee_id);
  if (!e) throw new Error("Employee not found");
  const lwd = r.status === "completed" ? e.date_of_exit ?? lwdOf(r) : lwdOf(r);
  const { workings } = await computeFnf(r, company);
  const amount = (k: SettlementKey) => Number(s[k]) || 0;
  await downloadFnfPdf({
    employee: { code: e.employee_code, name: e.full_name, father: e.father_name, designation: L.desig(e.designation_id), department: L.dept(e.department_id), joined: e.date_of_joining },
    dates: { making: todayISO(), lwd_as_per_resignation: r.requested_last_day ?? lwd, resigned: r.resignation_date, leaving: lwd },
    workings,
    amounts: {
      pending_salary: amount("pending_salary"),
      leave_encashment: amount("leave_encashment"),
      gratuity: amount("gratuity"),
      bonus: amount("bonus"),
      other_earnings: amount("other_earnings"),
      notice_recovery: amount("notice_recovery"),
      other_deductions: amount("other_deductions"),
      net_payable: Math.round(netOf(s)),
    },
    exit_type: labelOf(EXIT_TYPES, r.exit_type),
    final: r.status === "completed",
    filename: `FnF-Statement-${e.employee_code}-${toISODate(new Date())}.pdf`,
  });
}

/* ------------------------------------------------------------------ */
/* Admin page                                                           */
/* ------------------------------------------------------------------ */

export function ExitPage() {
  const { can, employee } = useAuth();
  const L = useLookups();
  const isManager = !!employee && L.directory.some((d) => d.reporting_manager_id === employee.id);
  if (L.loading && !can("exit", "view")) return <LoadingState />;
  if (!can("exit", "view") && !isManager) return <MyExitPage />;
  return <ExitAdmin />;
}

/** Finished exits (completed, cancelled, rejected, withdrawn) can be deleted; a completed one is undone. */
const deletable = (r: ExitRequest) => ["completed", "cancelled", "rejected", "withdrawn"].includes(r.status);

function useDeleteExit(onDone?: () => void) {
  const actor = useActor();
  const confirm = useConfirm();
  const L = useLookups();
  const del = useAction((r: ExitRequest) => deleteExit(actor, r), {
    success: (x) => (x.undone ? "Exit deleted – employee is active again; you can start the exit again" : "Exit request deleted"),
    onSuccess: () => onDone?.(),
  });
  const ask = async (r: ExitRequest) => {
    const name = L.empName(r.employee_id);
    const ok = await confirm(
      r.status === "completed"
        ? {
            title: `Delete ${name}'s completed exit?`,
            description: `The exit is undone so you can do it again: ${name} becomes Active again (exit date cleared, login turned back on), the saved F&F is removed and any payslip paid in it goes back to approved. Start a new exit afterwards.`,
            destructive: true,
            confirmText: "Delete & undo exit",
          }
        : { title: `Delete this ${r.status} exit request?`, description: `The request for ${name} is removed from the list. Nothing else changes.`, destructive: true, confirmText: "Delete" },
    );
    if (ok) del.mutate(r);
  };
  return { ask, pending: del.isPending };
}

function ExitAdmin() {
  const { can } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const delExit = useDeleteExit();
  const q = useRows("exit_requests", { order: [{ col: "created_at", asc: false }] });
  const [stage, setStage] = useState<StageKey | null>(null);
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [period, setPeriod] = useState<Period>(ANY_PERIOD);
  const [initOpen, setInitOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const initiate = useAction(
    async (v: Record<string, any>) => {
      const employee = await db.get("employees", v.employee_id);
      if (!employee) throw new Error("Employee not found");
      return submitExit(actor, {
        employee,
        exit_type: v.exit_type,
        resignation_date: v.resignation_date,
        requested_last_day: v.requested_last_day || null,
        reason: v.reason || null,
      });
    },
    { success: "Exit request created – approvers notified" },
  );

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    const st = STAGES.find((s) => s.key === stage);
    return q.rows.filter((r) => {
      if (st && !st.match(r)) return false;
      if (status && r.status !== status) return false;
      if (type && r.exit_type !== type) return false;
      if (!inPeriod(r.resignation_date, period)) return false;
      if (t && !`${L.empName(r.employee_id)} ${L.emp(r.employee_id)?.employee_code ?? ""}`.toLowerCase().includes(t)) return false;
      return true;
    });
  }, [q.rows, stage, status, type, search, period, L]);

  const req = q.rows.find((r) => r.id === selected) ?? null;

  const fields: FieldDef[] = [
    {
      name: "employee_id",
      label: "Employee",
      type: "employee",
      required: true,
      span: 2,
      employeeFilter: (e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status) && !q.rows.some((r) => r.employee_id === e.id && isOpen(r)),
    },
    { name: "exit_type", label: "Exit type", type: "select", required: true, options: EXIT_TYPES },
    { name: "resignation_date", label: "Resignation / notice date", type: "date", required: true },
    { name: "requested_last_day", label: "Requested last working day", type: "date", hint: "Final date is set at HR approval." },
    { name: "reason", label: "Reason", type: "textarea", span: 2 },
  ];

  const exportRows = () =>
    rows.map((r) => ({
      "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
      Employee: L.empName(r.employee_id),
      Department: L.dept(L.emp(r.employee_id)?.department_id),
      Type: labelOf(EXIT_TYPES, r.exit_type),
      "Resignation date": fmtDate(r.resignation_date),
      "Last working day": fmtDate(lwdOf(r)),
      Clearance: `${r.checklist.filter((c) => c.done).length}/${r.checklist.length}`,
      Status: labelOf(EXIT_STATUSES, r.status),
      "F&F net": r.settlement?.net_payable ?? "",
      Reason: r.reason ?? "",
    }));

  const columns: Column<ExitRequest>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id) },
    { key: "type", header: "Type", cell: (r) => labelOf(EXIT_TYPES, r.exit_type), sort: (r) => r.exit_type },
    { key: "date", header: "Resigned", cell: (r) => fmtDate(r.resignation_date), sort: (r) => r.resignation_date },
    {
      key: "lwd",
      header: "Last working day",
      cell: (r) => {
        const d = lwdOf(r);
        if (!d) return <span className="text-muted-foreground">—</span>;
        const left = diffDays(todayISO(), d);
        return (
          <div>
            <p>{fmtDate(d)}</p>
            <p className="text-xs text-muted-foreground">{!r.last_working_day ? "requested" : isOpen(r) ? (left > 0 ? `${left} day(s) left` : left === 0 ? "today" : "passed") : ""}</p>
          </div>
        );
      },
      sort: (r) => lwdOf(r),
    },
    { key: "clear", header: "Clearance", cell: (r) => <ChecklistProgress r={r} />, sort: (r) => r.checklist.filter((c) => c.done).length },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(EXIT_STATUSES, r.status)} />, sort: (r) => r.status },
    { key: "fnf", header: "F&F net", className: "text-right", headerClassName: "text-right", cell: (r) => (r.settlement ? <span className="tabular">{fmtMoney(r.settlement.net_payable)}</span> : <span className="text-muted-foreground">—</span>), sort: (r) => r.settlement?.net_payable ?? -1 },
    ...(can("exit", "delete")
      ? [
          {
            key: "del",
            header: <span className="sr-only">Delete</span>,
            className: "w-12 text-right",
            cell: (r: ExitRequest) =>
              deletable(r) ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete exit request of ${L.empName(r.employee_id)}`}
                  title={r.status === "completed" ? "Delete (undo the exit)" : "Delete"}
                  className="text-destructive hover:text-destructive"
                  disabled={delExit.pending}
                  onClick={(e) => {
                    e.stopPropagation();
                    delExit.ask(r);
                  }}
                >
                  <Trash2 />
                </Button>
              ) : null,
          } satisfies Column<ExitRequest>,
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Exit Management"
        description="Resignation → approvals → notice → clearance → full & final → deactivation."
        icon={LogOut}
        actions={
          <>
            <ExportMenu
              entity="exit_requests"
              onExcel={() => exportExcel(`exits-${todayISO()}`, [{ name: "Exit requests", rows: exportRows() }])}
              onPdf={() => {
                const r = exportRows();
                exportTablePdf({ filename: `exits-${todayISO()}`, title: "Exit Requests", subtitle: stage ? STAGES.find((s) => s.key === stage)?.label : "All requests", company: actor.company, columns: Object.keys(r[0] ?? { Employee: "" }), rows: r.map((x) => Object.values(x)), landscape: true });
              }}
            />
            {can("exit", "add") && (
              <Button onClick={() => setInitOpen(true)}>
                <Plus /> Initiate exit
              </Button>
            )}
          </>
        }
      />

      {/* Workflow pipeline */}
      <div className="mb-5 overflow-x-auto pb-1">
        <div className="flex min-w-max gap-2">
          {STAGES.map((s, i) => {
            const count = q.rows.filter(s.match).length;
            const active = stage === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setStage(active ? null : s.key)}
                className={cn(
                  "group relative flex w-[132px] flex-col items-start rounded-xl border bg-card p-3 text-left shadow-xs transition hover:border-brand-blue/50 hover:shadow-sm",
                  active && "border-brand-blue ring-2 ring-brand-blue/20",
                )}
                aria-pressed={active}
              >
                <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">Step {i + 1}</span>
                <span className="mt-0.5 text-xs leading-tight font-medium">{s.label}</span>
                {q.isLoading ? (
                  <Skeleton className="mt-2 h-6 w-8" />
                ) : (
                  <span className={cn("mt-1.5 text-2xl font-semibold tabular", count === 0 && "text-muted-foreground/50", s.key === "deactivation" && count > 0 && "text-slate-500")}>{count}</span>
                )}
                {i < STAGES.length - 1 && <span className="absolute top-1/2 -right-2 z-10 h-px w-2 bg-border" />}
              </button>
            );
          })}
        </div>
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:flex-wrap lg:items-center">
          <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" className="lg:w-64" />
          <SelectField value={status} onChange={setStatus} options={EXIT_STATUSES} allLabel="All statuses" className="lg:w-44" />
          <SelectField value={type} onChange={setType} options={EXIT_TYPES} allLabel="All exit types" className="lg:w-44" />
          <PeriodFilter value={period} onChange={setPeriod} noun="Resigned" />
          {(stage || status || type || search) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setStage(null);
                setStatus("");
                setType("");
                setSearch("");
              }}
            >
              Clear filters
            </Button>
          )}
          {stage && <span className="text-xs text-muted-foreground lg:ml-auto">Stage: {STAGES.find((s) => s.key === stage)?.label}</span>}
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          onRowClick={(r) => setSelected(r.id)}
          empty={{ title: "No exit requests", description: stage || status || type || search ? "Nothing matches the current filters." : "Resignations submitted by employees appear here.", icon: LogOut }}
        />
      </Card>

      <FormDialog
        open={initOpen}
        onOpenChange={setInitOpen}
        title="Initiate exit"
        description="Starts the exit workflow. The reporting manager and HR are notified."
        fields={fields}
        initial={{ exit_type: "resignation", resignation_date: todayISO() }}
        submitText="Create exit request"
        onSubmit={async (v) => {
          await initiate.mutateAsync(v);
          setInitOpen(false);
        }}
      />
      <ExitSheet req={req} onClose={() => setSelected(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Detail sheet                                                         */
/* ------------------------------------------------------------------ */

type SettlementKey = Exclude<keyof ExitSettlement, "bonus_note" | "leave_note" | "salary_note" | "salary_payslips" | "net_payable">;

const SETTLEMENT_FIELDS: { key: SettlementKey; label: string; deduction?: boolean }[] = [
  { key: "pending_salary", label: "Pending salary" },
  { key: "leave_encashment", label: "Leave encashment" },
  { key: "gratuity", label: "Gratuity" },
  { key: "bonus", label: "Bonus" },
  { key: "other_earnings", label: "Other earnings" },
  { key: "notice_recovery", label: "Notice period recovery", deduction: true },
  { key: "other_deductions", label: "Other deductions", deduction: true },
];

const netOf = (s: ExitSettlement) => SETTLEMENT_FIELDS.reduce((a, x) => a + (x.deduction ? -1 : 1) * (Number(s[x.key]) || 0), 0);

function ExitSheet({ req, onClose }: { req: ExitRequest | null; onClose: () => void }) {
  const { can, employee, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const [hrOpen, setHrOpen] = useState(false);
  const [lwd, setLwd] = useState("");
  const [letterBusy, setLetterBusy] = useState<string | null>(null);

  const emp = req ? L.emp(req.employee_id) : undefined;
  const isMgr = !!emp && !!employee && emp.reporting_manager_id === employee.id;
  const canEdit = can("exit", "edit");
  const canMgr = isMgr || can("exit", "approve");
  const inClearance = !!req && POST_HR.includes(req.status);

  const assets = useRows("assets", { filters: [f.eq("employee_id", req?.employee_id ?? "__none__")] }, !!req && (inClearance || req.status === "completed"));
  const expenses = useRows("expenses", { filters: [f.eq("employee_id", req?.employee_id ?? "__none__"), f.eq("status", "pending")] }, !!req && inClearance);

  const mgrApprove = useAction((r: ExitRequest) => managerApproveExit(actor, r), { success: "Approved – sent to HR" });
  const hrApprove = useAction((v: { r: ExitRequest; lwd: string }) => hrApproveExit(actor, v.r, v.lwd), { success: "HR approved – notice period started" });
  const reject = useAction((v: { r: ExitRequest; remarks: string }) => rejectExit(actor, v.r, v.remarks), { success: "Exit request rejected" });
  const toggle = useAction((v: { r: ExitRequest; key: string; done: boolean }) => toggleChecklist(actor, v.r, v.key, v.done), { success: (_, v) => (v.done ? "Marked complete" : "Marked pending") });
  const returnAssets = useAction((id: string) => returnAllAssets(id), { success: (n) => `${n} asset(s) returned to inventory` });
  const complete = useAction((r: ExitRequest) => completeExit(actor, r), { success: "Exit completed – employee deactivated" });
  const cancel = useAction((v: { r: ExitRequest; reason: string }) => cancelExit(actor, v.r, v.reason), { success: "Exit cancelled – employee is active again" });
  const delExit = useDeleteExit(onClose);

  useEffect(() => {
    if (req) setLwd(req.last_working_day ?? addDays(req.resignation_date, req.notice_period_days));
  }, [req?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = mgrApprove.isPending || hrApprove.isPending || reject.isPending || complete.isPending || cancel.isPending;
  const allChecked = !!req && req.checklist.every((c) => c.done);

  const onReject = async () => {
    if (!req) return;
    const remarks = await confirm({ title: "Reject exit request?", description: "The employee is notified with your remarks.", destructive: true, confirmText: "Reject", withInput: { label: "Remarks", placeholder: "Reason for rejection", required: true } });
    if (typeof remarks === "string" && remarks.trim()) reject.mutate({ r: req, remarks: remarks.trim() });
  };

  const onCancel = async () => {
    if (!req) return;
    const reason = await confirm({
      title: "Cancel this exit?",
      description: `The exit stops here and ${L.empName(req.employee_id)} goes back to Active. You can start a new exit for them again. Checklist ticks and the settlement stay on this cancelled request for reference; assets already marked returned stay returned.`,
      destructive: true,
      confirmText: "Cancel exit",
      withInput: { label: "Reason", placeholder: "Why the exit is being cancelled", required: true },
    });
    if (typeof reason === "string" && reason.trim()) cancel.mutate({ r: req, reason: reason.trim() });
  };

  const fnf = async () => {
    if (!req?.settlement) return;
    setLetterBusy("fnf");
    try {
      await downloadFnF(req, req.settlement, company, L);
      toast.success("F&F statement downloaded");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLetterBusy(null);
    }
  };

  const onComplete = async () => {
    if (!req) return;
    const ok = await confirm({
      title: "Complete exit & deactivate?",
      description: `${L.empName(req.employee_id)} will be marked as exited on ${fmtDate(lwdOf(req) ?? addDays(req.resignation_date, req.notice_period_days))} and their login will be disabled. This cannot be undone from here.`,
      destructive: true,
      confirmText: "Complete & deactivate",
    });
    if (ok) complete.mutate(req);
  };

  const letter = async (kind: "experience" | "relieving") => {
    if (!req) return;
    setLetterBusy(kind);
    try {
      await downloadExitLetter(kind, req, L);
      toast.success(`${kind === "experience" ? "Experience" : "Relieving"} letter downloaded`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLetterBusy(null);
    }
  };

  return (
    <Sheet open={!!req} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        {req && (
          <>
            <SheetHeader className="border-b pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={req.status} label={labelOf(EXIT_STATUSES, req.status)} />
                <span className="text-xs text-muted-foreground">{labelOf(EXIT_TYPES, req.exit_type)}</span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <SheetTitle>{L.empName(req.employee_id)}</SheetTitle>
                  <SheetDescription>
                    {emp?.employee_code} · {L.desig(emp?.designation_id)} · {L.dept(emp?.department_id)}
                  </SheetDescription>
                </div>
                {canEdit && isOpen(req) && (
                  <Button size="sm" variant="outline" className="mr-8 shrink-0 text-red-600 hover:text-red-700" disabled={busy} onClick={onCancel}>
                    {cancel.isPending ? <Loader2 className="animate-spin" /> : <Ban />} Cancel exit
                  </Button>
                )}
                {can("exit", "delete") && deletable(req) && (
                  <Button size="sm" variant="outline" className="mr-8 shrink-0 text-red-600 hover:text-red-700" disabled={busy || delExit.pending} onClick={() => delExit.ask(req)}>
                    {delExit.pending ? <Loader2 className="animate-spin" /> : <Trash2 />} {req.status === "completed" ? "Delete (undo exit)" : "Delete"}
                  </Button>
                )}
              </div>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-6">
              {/* Actions */}
              {(req.status === "submitted" || req.status === "manager_approved") && (canMgr || canEdit) && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/20 dark:bg-amber-500/5">
                  <p className="mr-auto text-sm font-medium">{req.status === "submitted" ? "Awaiting manager approval" : "Awaiting HR approval"}</p>
                  {req.status === "submitted" && canMgr && (
                    <Button size="sm" variant={canEdit ? "outline" : "default"} disabled={busy} onClick={() => mgrApprove.mutate(req)}>
                      {mgrApprove.isPending ? <Loader2 className="animate-spin" /> : <UserCheck />} Manager approve
                    </Button>
                  )}
                  {canEdit && (
                    <Button size="sm" disabled={busy} onClick={() => setHrOpen(true)}>
                      <CheckCircle2 /> HR approve
                    </Button>
                  )}
                  <Button size="sm" variant="outline" className="text-red-600 hover:text-red-700" disabled={busy} onClick={onReject}>
                    <XCircle /> Reject
                  </Button>
                </div>
              )}
              {(req.status === "rejected" || req.status === "withdrawn" || req.status === "cancelled") && (
                <p className="rounded-lg bg-muted px-3 py-2 text-sm">
                  {req.status === "rejected" ? "Rejected" : req.status === "cancelled" ? "Cancelled by HR" : "Withdrawn by the employee"}
                  {req.remarks ? ` – ${req.remarks}` : ""}
                </p>
              )}

              <InfoGrid
                cols={3}
                items={[
                  { label: "Resignation date", value: fmtDate(req.resignation_date) },
                  { label: "Requested last day", value: fmtDate(req.requested_last_day) },
                  { label: "Last working day", value: req.last_working_day ? <span className="font-semibold">{fmtDate(req.last_working_day)}</span> : "Set at HR approval" },
                  { label: "Notice period", value: `${req.notice_period_days} days` },
                  { label: "Reporting manager", value: L.empName(emp?.reporting_manager_id) },
                  { label: "Joined", value: fmtDate(emp?.date_of_joining) },
                  { label: "Reason", value: req.reason || "—", full: true },
                ]}
              />

              <div className="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)]">
                <div>
                  <p className="mb-3 text-xs font-semibold text-muted-foreground uppercase">Workflow</p>
                  <Timeline r={req} />
                </div>

                <div className="space-y-5">
                  {/* Checklist */}
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <p className="text-xs font-semibold text-muted-foreground uppercase">Clearance checklist</p>
                      <ChecklistProgress r={req} />
                    </div>
                    {!inClearance && req.status !== "completed" && <p className="mb-2 text-xs text-muted-foreground">Clearance opens after HR approval.</p>}
                    <ul className="divide-y rounded-xl border">
                      {req.checklist.map((c) => (
                        <li key={c.key} className="flex items-start gap-3 p-3">
                          <Checkbox
                            id={`ck-${c.key}`}
                            checked={c.done}
                            disabled={!canEdit || !inClearance || toggle.isPending}
                            onCheckedChange={(v) => toggle.mutate({ r: req, key: c.key, done: v === true })}
                            className="mt-0.5"
                          />
                          <label htmlFor={`ck-${c.key}`} className="min-w-0 flex-1 cursor-pointer text-sm">
                            <span className={cn(c.done && "text-muted-foreground line-through")}>{c.label}</span>
                            {c.done && (
                              <span className="block text-xs text-muted-foreground">
                                {c.by} · {fmtDateTime(c.at)}
                              </span>
                            )}
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Assets & expenses */}
                  {(inClearance || req.status === "completed") && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-muted-foreground uppercase">Assets held</p>
                          {canEdit && assets.rows.length > 0 && (
                            <Button size="xs" variant="outline" disabled={returnAssets.isPending} onClick={() => returnAssets.mutate(req.employee_id)}>
                              {returnAssets.isPending ? <Loader2 className="animate-spin" /> : <PackageCheck />} Mark all returned
                            </Button>
                          )}
                        </div>
                        {assets.isLoading ? (
                          <Skeleton className="h-10" />
                        ) : assets.error ? (
                          <p className="text-xs text-muted-foreground">Asset records not accessible.</p>
                        ) : assets.rows.length ? (
                          <ul className="space-y-1 text-sm">
                            {assets.rows.map((a) => (
                              <li key={a.id} className="flex justify-between gap-2">
                                <span className="truncate">{a.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">{a.asset_code}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="flex items-center gap-1.5 text-sm text-emerald-600">
                            <CheckCircle2 className="size-4" /> No assets assigned
                          </p>
                        )}
                      </div>
                      <div className="rounded-xl border p-3">
                        <p className="mb-2 text-xs font-semibold text-muted-foreground uppercase">Pending expense claims</p>
                        {req.status === "completed" ? (
                          <p className="text-sm text-muted-foreground">—</p>
                        ) : expenses.isLoading ? (
                          <Skeleton className="h-10" />
                        ) : expenses.error ? (
                          <p className="text-xs text-muted-foreground">Expense records not accessible.</p>
                        ) : expenses.rows.length ? (
                          <ul className="space-y-1 text-sm">
                            {expenses.rows.map((x) => (
                              <li key={x.id} className="flex justify-between gap-2">
                                <span className="truncate">{x.title}</span>
                                <span className="shrink-0 tabular">{fmtMoney(x.amount)}</span>
                              </li>
                            ))}
                            <li className="pt-1 text-xs text-amber-600">Approve or reject these in Expenses before finance clearance.</li>
                          </ul>
                        ) : (
                          <p className="flex items-center gap-1.5 text-sm text-emerald-600">
                            <CheckCircle2 className="size-4" /> None pending
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Settlement */}
              {(inClearance || req.status === "completed" || (req.status === "cancelled" && !!req.settlement)) && <SettlementPanel req={req} editable={canEdit && inClearance} />}

              {/* Complete */}
              {canEdit && inClearance && (
                <div className="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50/40 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-red-500/20 dark:bg-red-500/5">
                  <p className="text-sm">
                    {!allChecked ? "Complete every clearance item to finish the exit." : !req.settlement ? "Save the full & final settlement to finish the exit." : "Everything is cleared. Finish the exit to deactivate the employee."}
                  </p>
                  <Button variant="destructive" disabled={!allChecked || !req.settlement || busy} onClick={onComplete}>
                    {complete.isPending ? <Loader2 className="animate-spin" /> : <UserX />} Complete exit & deactivate
                  </Button>
                </div>
              )}

              {req.status === "completed" && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border p-3">
                  <p className="mr-auto text-sm">
                    Exit completed {fmtDateTime(req.completed_at)}
                  </p>
                  {req.settlement && (
                    <Button size="sm" disabled={!!letterBusy} onClick={fnf}>
                      {letterBusy === "fnf" ? <Loader2 className="animate-spin" /> : <Download />} F&F statement (PDF)
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={!!letterBusy} onClick={() => letter("experience")}>
                    {letterBusy === "experience" ? <Loader2 className="animate-spin" /> : <FileText />} Experience letter
                  </Button>
                  <Button size="sm" variant="outline" disabled={!!letterBusy} onClick={() => letter("relieving")}>
                    {letterBusy === "relieving" ? <Loader2 className="animate-spin" /> : <FileText />} Relieving letter
                  </Button>
                </div>
              )}
            </div>

            {/* HR approval dialog */}
            <Dialog open={hrOpen} onOpenChange={setHrOpen}>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>HR approval</DialogTitle>
                  <DialogDescription>Confirm the last working day. The employee moves to notice period and is notified.</DialogDescription>
                </DialogHeader>
                <Field label="Last working day" required hint={`Notice period ${req.notice_period_days} days → ${fmtDate(addDays(req.resignation_date, req.notice_period_days))}${req.requested_last_day ? ` · requested ${fmtDate(req.requested_last_day)}` : ""}`}>
                  <Input type="date" value={lwd} min={req.resignation_date} onChange={(e) => setLwd(e.target.value)} />
                </Field>
                {req.requested_last_day && req.requested_last_day !== lwd && (
                  <Button variant="link" size="sm" className="h-auto justify-start p-0" onClick={() => setLwd(req.requested_last_day!)}>
                    Use requested date ({fmtDate(req.requested_last_day)})
                  </Button>
                )}
                <DialogFooter>
                  <Button variant="outline" onClick={() => setHrOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    disabled={!lwd || lwd < req.resignation_date || hrApprove.isPending}
                    onClick={() => hrApprove.mutateAsync({ r: req, lwd }).then(() => setHrOpen(false), () => undefined)}
                  >
                    {hrApprove.isPending && <Loader2 className="animate-spin" />} Approve
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SettlementPanel({ req, editable }: { req: ExitRequest; editable: boolean }) {
  const { company } = useAuth();
  const L = useLookups();
  const [s, setS] = useState<ExitSettlement | null>(req.settlement);
  const [interview, setInterview] = useState(req.exit_interview ?? "");
  const [calc, setCalc] = useState(false);
  const save = useAction((v: { s: ExitSettlement; i: string | null }) => saveSettlement(req, v.s, v.i), { success: "Settlement saved" });
  const [pdfBusy, setPdfBusy] = useState(false);

  const suggest = async () => {
    setCalc(true);
    try {
      if (!company) throw new Error("Company not loaded");
      setS(await suggestSettlement(req, company));
    } catch (e) {
      toast.error(`Couldn't calculate: ${(e as Error).message}`);
      setS((x) => x ?? { pending_salary: 0, leave_encashment: 0, gratuity: 0, bonus: 0, other_earnings: 0, notice_recovery: 0, other_deductions: 0, net_payable: 0 });
    } finally {
      setCalc(false);
    }
  };

  useEffect(() => {
    setS(req.settlement);
    setInterview(req.exit_interview ?? "");
    if (!req.settlement && editable) void suggest();
  }, [req.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const net = s ? netOf(s) : 0;
  const dirty = JSON.stringify(s) !== JSON.stringify(req.settlement) || interview !== (req.exit_interview ?? "");

  const statement = async () => {
    if (!req.settlement) return;
    setPdfBusy(true);
    try {
      await downloadFnF(req, req.settlement, company, L);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <Section
      title="Full & final settlement"
      description={req.settlement ? "Saved" : "Suggested from salary, leave balance and notice served – adjust as needed."}
      actions={
        <div className="flex gap-1.5">
          {editable && (
            <Button size="sm" variant="ghost" disabled={calc} onClick={suggest}>
              {calc ? <Loader2 className="animate-spin" /> : <Calculator />} Recalculate
            </Button>
          )}
          {req.settlement && (
            <Button size="sm" variant="outline" disabled={pdfBusy} onClick={statement}>
              {pdfBusy ? <Loader2 className="animate-spin" /> : <Download />} {req.status === "completed" ? "F&F statement (PDF)" : "Draft statement (PDF)"}
            </Button>
          )}
        </div>
      }
    >
      {calc && !s ? (
        <Skeleton className="h-40" />
      ) : !s ? (
        <EmptyState icon={Calculator} title="No settlement yet" description={editable ? "Click Recalculate to prepare one." : undefined} className="py-6" />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {SETTLEMENT_FIELDS.map((x) => (
              <Field key={x.key} label={<span className={cn(x.deduction && "text-red-600")}>{x.deduction ? "− " : "+ "}{x.label}</span>}>
                <Input
                  type="number"
                  min={0}
                  value={s[x.key]}
                  disabled={!editable}
                  onChange={(e) => setS({ ...s, [x.key]: Math.max(0, Number(e.target.value) || 0) })}
                  className="tabular"
                />
              </Field>
            ))}
            <div className="flex flex-col justify-end rounded-xl bg-primary/5 p-3 dark:bg-white/5">
              <p className="text-xs text-muted-foreground">Net payable</p>
              <p className={cn("text-2xl font-semibold tabular", net < 0 && "text-red-600")}>{fmtMoney(net)}</p>
            </div>
          </div>
          {s.salary_note && <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{s.salary_note}</p>}
          {s.leave_note && <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{s.leave_note}</p>}
          {s.bonus_note && <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{s.bonus_note}</p>}
          <Field label="Exit interview notes">
            <Textarea rows={3} value={interview} disabled={!editable} onChange={(e) => setInterview(e.target.value)} placeholder="Reason for leaving, feedback on manager / role / pay, would rehire…" />
          </Field>
          {editable && (
            <div className="flex justify-end">
              <Button disabled={!dirty || save.isPending} onClick={() => save.mutate({ s: { ...s, net_payable: Math.round(net) }, i: interview || null })}>
                {save.isPending ? <Loader2 className="animate-spin" /> : <ClipboardCheck />} Save settlement
              </Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Self-service                                                         */
/* ------------------------------------------------------------------ */

export function MyExitPage() {
  const { employee } = useAuth();
  const actor = useActor();
  const confirm = useConfirm();
  const q = useRows("exit_requests", { filters: [f.eq("employee_id", employee?.id ?? "__none__")], order: [{ col: "created_at", asc: false }] }, !!employee);
  const active = q.rows.find(isOpen) ?? null;
  const past = q.rows.filter((r) => !isOpen(r));

  const [date, setDate] = useState(todayISO());
  const [last, setLast] = useState(addDays(todayISO(), 30));
  const [reason, setReason] = useState("");

  const submit = useAction(
    () => submitExit(actor, { employee: employee!, exit_type: "resignation", resignation_date: date, requested_last_day: last || null, reason: reason.trim() || null }),
    { success: "Resignation submitted to your manager and HR", onSuccess: () => setReason("") },
  );
  const withdraw = useAction((r: ExitRequest) => withdrawExit(r), { success: "Resignation withdrawn" });

  if (!employee) {
    return (
      <div>
        <PageHeader title="My Exit" icon={LogOut} />
        <Card className="py-0 shadow-xs">
          <EmptyState icon={LogOut} title="No employee profile" description="Your login isn't linked to an employee record. Contact HR." />
        </Card>
      </div>
    );
  }

  const onSubmit = async () => {
    if (!reason.trim()) return toast.error("Please share a reason for leaving.");
    if (last && last < date) return toast.error("Requested last day can't be before the resignation date.");
    const ok = await confirm({ title: "Submit resignation?", description: "Your reporting manager and HR will be notified. You can withdraw only until it is approved.", confirmText: "Submit resignation" });
    if (ok) submit.mutate(undefined);
  };

  return (
    <div>
      <PageHeader title="My Exit" description="Submit your resignation and track clearance and settlement." icon={LogOut} />
      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <LoadingState />
      ) : (
        <div className="space-y-5">
          {active ? (
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
              <Section
                title={
                  <span className="flex items-center gap-2">
                    {labelOf(EXIT_TYPES, active.exit_type)} <StatusBadge status={active.status} label={labelOf(EXIT_STATUSES, active.status)} />
                  </span>
                }
                description={`Submitted ${fmtDate(active.resignation_date)}`}
                actions={
                  active.status === "submitted" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={withdraw.isPending}
                      onClick={async () => {
                        if (await confirm({ title: "Withdraw your resignation?", description: "The request will be cancelled and you remain employed.", confirmText: "Withdraw" })) withdraw.mutate(active);
                      }}
                    >
                      {withdraw.isPending ? <Loader2 className="animate-spin" /> : <Undo2 />} Withdraw
                    </Button>
                  ) : undefined
                }
              >
                <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Last working day</p>
                    <p className="mt-1 font-semibold">{active.last_working_day ? fmtDate(active.last_working_day) : "Pending approval"}</p>
                    {active.last_working_day && diffDays(todayISO(), active.last_working_day) >= 0 && <p className="text-xs text-muted-foreground">{diffDays(todayISO(), active.last_working_day)} day(s) left</p>}
                  </div>
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Requested last day</p>
                    <p className="mt-1 font-semibold">{fmtDate(active.requested_last_day)}</p>
                  </div>
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Notice period</p>
                    <p className="mt-1 font-semibold">{active.notice_period_days} days</p>
                  </div>
                </div>
                <Timeline r={active} />
              </Section>
              <Section title="Clearance" description="Updated by HR, IT and Finance">
                <div className="mb-3">
                  <ChecklistProgress r={active} />
                </div>
                <ul className="space-y-2.5">
                  {active.checklist.map((c) => (
                    <li key={c.key} className="flex items-start gap-2 text-sm">
                      {c.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/50" />}
                      <span className={cn(!c.done && "text-muted-foreground")}>{c.label}</span>
                    </li>
                  ))}
                </ul>
                {active.settlement && active.status === "settlement" && (
                  <div className="mt-4 rounded-xl bg-primary/5 p-3 dark:bg-white/5">
                    <p className="text-xs text-muted-foreground">Full & final (net payable)</p>
                    <p className="text-xl font-semibold tabular">{fmtMoney(active.settlement.net_payable)}</p>
                  </div>
                )}
              </Section>
            </div>
          ) : (
            <Section title="Submit resignation" description="Your reporting manager and HR will review it. The final last working day is confirmed at HR approval.">
              <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
                <Field label="Resignation date" required>
                  <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
                <Field label="Requested last working day" hint="Usually resignation date + notice period">
                  <Input type="date" value={last} min={date} onChange={(e) => setLast(e.target.value)} />
                </Field>
                <Field label="Reason for leaving" required className="sm:col-span-2">
                  <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Share your reason – this stays between you, your manager and HR." />
                </Field>
                <div className="sm:col-span-2">
                  <Button variant="destructive" disabled={submit.isPending} onClick={onSubmit}>
                    {submit.isPending ? <Loader2 className="animate-spin" /> : <LogOut />} Submit resignation
                  </Button>
                </div>
              </div>
            </Section>
          )}

          {past.length > 0 && (
            <Section title="History">
              <ul className="divide-y">
                {past.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm">
                    <span className="font-medium">{labelOf(EXIT_TYPES, r.exit_type)}</span>
                    <span className="text-muted-foreground">{fmtDate(r.resignation_date)}</span>
                    <StatusBadge status={r.status} label={labelOf(EXIT_STATUSES, r.status)} />
                    {r.remarks && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Ban className="size-3" /> {r.remarks}
                      </span>
                    )}
                    {r.status === "completed" && r.settlement && <span className="ml-auto tabular">F&F {fmtMoney(r.settlement.net_payable)}</span>}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}
    </div>
  );
}
