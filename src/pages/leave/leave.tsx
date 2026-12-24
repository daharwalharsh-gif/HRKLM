import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  Banknote, BookOpenCheck, CalendarDays, CalendarPlus, Check, ChevronLeft, ChevronRight, ClipboardCheck, Inbox, ListFilter, Loader2, Paperclip, PartyPopper, Pencil, Plane, Settings2, Sparkles, Wallet, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, FileInput, FormDialog, SearchInput, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f } from "@/data";
import type { Employee, LeaveBalance, LeaveRequest } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { countLeaveDays, weeklyOffsFor } from "@/lib/attendance";
import { LEAVE_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { addMonths, eachDay, fmtDate, fmtDateTime, fmtMonth, monthEnd, monthStart, timeAgo, todayISO, weekday } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { allocateYear, applyLeave, cancelLeave, hrApprove, managerApprove, rejectLeave } from "@/services/leave";
import { ElCard } from "@/components/common/el-card";
import { ElEncashmentTab, ElRegisterTab } from "./el-register";

const YEAR = Number(todayISO().slice(0, 4));
const yearOptions = [YEAR - 1, YEAR, YEAR + 1].map((y) => ({ value: String(y), label: String(y) }));

function LeaveTypeChip({ id }: { id: string }) {
  const L = useLookups();
  const t = L.leaveType(id);
  if (!t) return <span>—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap">
      <span className="size-2 rounded-full" style={{ background: t.color ?? "#2563eb" }} />
      {t.name}
    </span>
  );
}

function DateRange({ r }: { r: LeaveRequest }) {
  return (
    <div className="whitespace-nowrap">
      <p className="text-sm">
        {fmtDate(r.from_date)}
        {r.to_date !== r.from_date && <> – {fmtDate(r.to_date)}</>}
      </p>
      <p className="text-xs text-muted-foreground">
        {r.days} day{r.days === 1 ? "" : "s"}
        {r.half_day && " · half day"}
      </p>
    </div>
  );
}

function timeline(r: LeaveRequest): string {
  const parts = [`Applied ${timeAgo(r.created_at)}`];
  if (r.manager_action_at && r.status !== "rejected") parts.push(`manager ✓ ${fmtDate(r.manager_action_at.slice(0, 10))}`);
  if (r.status === "approved" && r.hr_action_at) parts.push(`HR ✓ ${fmtDate(r.hr_action_at.slice(0, 10))}`);
  if (r.status === "rejected") parts.push(`rejected${r.hr_remarks || r.manager_remarks ? `: ${r.hr_remarks || r.manager_remarks}` : ""}`);
  if (r.status === "cancelled") parts.push("cancelled");
  return parts.join(" → ");
}

/* ------------------------------------------------------------------ */
/* Apply leave dialog (self + on behalf)                               */
/* ------------------------------------------------------------------ */

function ApplyLeaveDialog({ open, onOpenChange, employee, onBehalf }: { open: boolean; onOpenChange: (o: boolean) => void; employee?: Employee | null; onBehalf?: boolean }) {
  const actor = useActor();
  const L = useLookups();
  const [empId, setEmpId] = useState<string | null>(employee?.id ?? null);
  const [emp, setEmp] = useState<Employee | null>(employee ?? null);
  const [type, setType] = useState("");
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [half, setHalf] = useState(false);
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmpId(employee?.id ?? null);
    setEmp(employee ?? null);
    setType("");
    setFrom(todayISO());
    setTo(todayISO());
    setHalf(false);
    setReason("");
    setFile(null);
    setErr(null);
  }, [open, employee]);

  useEffect(() => {
    if (!onBehalf) return;
    if (!empId) return setEmp(null);
    let alive = true;
    db.get("employees", empId).then((e) => alive && setEmp(e));
    return () => {
      alive = false;
    };
  }, [empId, onBehalf]);

  const balances = useRows("leave_balances", { filters: [f.eq("employee_id", emp?.id ?? "__none__"), f.eq("year", Number(from.slice(0, 4)))] }, !!emp);
  const types = L.leaveTypes.filter((t) => t.is_active && (!emp || t.applicable_gender === "all" || t.applicable_gender === emp.gender));
  const lt = L.leaveType(type);
  const offs = emp ? weeklyOffsFor(L.shift(emp.shift_id), actor.company.settings) : actor.company.settings.weekly_offs;
  const days = from && to ? countLeaveDays(from, half ? from : to, offs, L.holidaySet, half) : 0;
  const bal = balances.rows.find((b) => b.leave_type_id === type);
  const available = bal ? bal.allocated + bal.carried_forward - bal.used : null;

  const apply = useAction(
    () => applyLeave(actor, { employee: emp!, leave_type_id: type, from_date: from, to_date: half ? from : to, half_day: half, reason: reason.trim() || null, attachment: file }),
    { success: (r) => (r.status === "pending" ? "Leave applied – sent to your manager" : "Leave applied – sent to HR for approval"), onSuccess: () => onOpenChange(false) },
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emp) return setErr("Select an employee");
    if (!type) return setErr("Select a leave type");
    if (to < from && !half) return setErr("'To' date must be on or after 'From' date");
    if (!reason.trim()) return setErr("Please add a reason");
    setErr(null);
    await apply.mutateAsync(undefined).catch(() => undefined);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !apply.isPending && onOpenChange(o)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} noValidate>
          <DialogHeader className="mb-4">
            <DialogTitle>{onBehalf ? "Apply leave on behalf" : "Apply for leave"}</DialogTitle>
            <DialogDescription>Weekly offs and holidays are excluded automatically.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {onBehalf && (
              <Field label="Employee" required className="sm:col-span-2">
                <EmployeePicker value={empId} onChange={setEmpId} filter={(e) => ["active", "probation", "on_notice"].includes(e.status)} />
              </Field>
            )}
            <Field label="Leave type" required className="sm:col-span-2" hint={lt ? (lt.annual_quota > 0 ? `Available: ${available ?? "—"} day(s)` : lt.is_paid ? "No balance limit" : "Unpaid leave (loss of pay)") : undefined}>
              <SelectField value={type} onChange={setType} options={types.map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} placeholder="Choose leave type" />
            </Field>
            <Field label="From" required>
              <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} />
            </Field>
            <Field label="To" required>
              <Input type="date" value={half ? from : to} min={from} disabled={half} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch checked={half} onCheckedChange={setHalf} /> Half day
            </label>
            <div className={cn("flex items-center justify-between rounded-lg border px-3 py-2.5 sm:col-span-2", available !== null && lt?.annual_quota && days > available ? "border-red-300 bg-red-50 dark:bg-red-500/10" : "bg-secondary/60")}>
              <span className="text-sm text-muted-foreground">Working days requested</span>
              <span className="text-lg font-semibold tabular">{days}</span>
            </div>
            <Field label="Reason" required className="sm:col-span-2">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Reason for leave" />
            </Field>
            <Field label={`Attachment${lt?.requires_document ? " (required)" : " (optional)"}`} className="sm:col-span-2">
              <FileInput value={file} onChange={(v) => setFile(v as File | null)} accept=".pdf,.jpg,.jpeg,.png" label="Medical certificate / supporting document" compact />
            </Field>
          </div>
          {err && <p className="mt-4 text-sm text-destructive">{err}</p>}
          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={apply.isPending}>Cancel</Button>
            <Button type="submit" disabled={apply.isPending || days <= 0}>
              {apply.isPending ? <Loader2 className="animate-spin" /> : <Plane />} Submit request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* My leave (self service)                                             */
/* ------------------------------------------------------------------ */

export function MyLeavePage() {
  const { employee } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(String(YEAR));
  const me = employee!;

  const balances = useRows("leave_balances", { filters: [f.eq("employee_id", me.id), f.eq("year", Number(year))] });
  const reqs = useRows("leave_requests", { filters: [f.eq("employee_id", me.id)], order: [{ col: "created_at", asc: false }] });
  const cancel = useAction((r: LeaveRequest) => cancelLeave(actor, r), { success: "Leave request cancelled" });

  const upcomingHolidays = L.holidays.filter((h) => h.date >= todayISO()).slice(0, 6);
  const unpaid = L.leaveTypes.filter((t) => t.is_active && t.annual_quota <= 0);

  const columns: Column<LeaveRequest>[] = [
    { key: "type", header: "Type", cell: (r) => <LeaveTypeChip id={r.leave_type_id} /> },
    { key: "dates", header: "Dates", cell: (r) => <DateRange r={r} />, sort: (r) => r.from_date },
    { key: "reason", header: "Reason", cell: (r) => <span className="line-clamp-2 max-w-[220px] text-sm text-muted-foreground">{r.reason ?? "—"}</span> },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(LEAVE_STATUSES, r.status)} /> },
    { key: "timeline", header: "Progress", cell: (r) => <span className="text-xs text-muted-foreground">{timeline(r)}</span> },
    {
      key: "act",
      header: "",
      className: "text-right",
      cell: (r) =>
        ["pending", "manager_approved"].includes(r.status) ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={async () => {
              if (await confirm({ title: "Cancel this leave request?", description: `${fmtDate(r.from_date)} – ${fmtDate(r.to_date)}`, confirmText: "Cancel request", destructive: true })) await cancel.mutateAsync(r);
            }}
          >
            <X /> Cancel
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Plane}
        title="My Leave"
        description="Balances, applications and their approval status."
        actions={
          <>
            <SelectField value={year} onChange={setYear} options={yearOptions} className="w-[110px]" />
            <Button onClick={() => setOpen(true)} className="bg-gradient-to-r from-[#172554] to-[#2563eb] text-white">
              <CalendarPlus /> Apply leave
            </Button>
          </>
        }
      />

      {balances.error ? (
        <ErrorState error={balances.error} retry={() => balances.refetch()} />
      ) : balances.isLoading ? (
        <LoadingState />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {balances.rows.map((b) => {
            const t = L.leaveType(b.leave_type_id);
            const total = b.allocated + b.carried_forward;
            const avail = total - b.used;
            return (
              <div key={b.id} className="card-hover rounded-xl border bg-card p-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">{t?.name ?? "Leave"}</p>
                  <span className="rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white" style={{ background: t?.color ?? "#2563eb" }}>{t?.code}</span>
                </div>
                <p className="mt-3 text-3xl font-semibold tracking-tight tabular">{avail}<span className="ml-1 text-sm font-normal text-muted-foreground">/ {total} available</span></p>
                <Progress value={total ? (b.used / total) * 100 : 0} className="mt-3 h-1.5" />
                <p className="mt-1.5 text-xs text-muted-foreground">{b.used} used{b.carried_forward ? ` · ${b.carried_forward} carried forward` : ""}</p>
              </div>
            );
          })}
          {unpaid.map((t) => (
            <div key={t.id} className="rounded-xl border border-dashed bg-card p-4">
              <p className="text-sm font-medium">{t.name}</p>
              <p className="mt-3 text-sm text-muted-foreground">{t.is_paid ? "No limit" : "Unpaid – deducted as loss of pay"}</p>
            </div>
          ))}
          {!balances.rows.length && !unpaid.length && <EmptyState title="No leave balance allocated yet" description="HR allocates leave at the start of each year." className="sm:col-span-full" />}
        </div>
      )}

      <ElCard employeeId={me.id} year={Number(year)} className="mt-6" />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Section title="My leave requests" contentClassName="p-0">
          <DataTable columns={columns} rows={reqs.rows} rowKey={(r) => r.id} loading={reqs.isLoading} error={reqs.error} onRetry={() => reqs.refetch()} pageSize={10} empty={{ title: "You haven't applied for leave yet", icon: Plane, action: <Button size="sm" onClick={() => setOpen(true)}><CalendarPlus /> Apply leave</Button> }} />
        </Section>
        <Section title="Upcoming holidays" actions={<Button asChild variant="ghost" size="sm"><Link to="/me/holidays">View all</Link></Button>}>
          {upcomingHolidays.length ? (
            <ul className="space-y-3">
              {upcomingHolidays.map((h) => (
                <li key={h.id} className="flex items-center gap-3">
                  <div className="flex size-11 shrink-0 flex-col items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
                    <span className="text-[10px] font-semibold uppercase">{fmtMonth(h.date).slice(0, 3)}</span>
                    <span className="text-base leading-none font-semibold">{Number(h.date.slice(8))}</span>
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{h.name}</p>
                    <p className="text-xs text-muted-foreground">{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekday(h.date)]}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={PartyPopper} title="No upcoming holidays" className="py-6" />
          )}
        </Section>
      </div>

      <ApplyLeaveDialog open={open} onOpenChange={setOpen} employee={me} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Leave management (HR / managers)                                    */
/* ------------------------------------------------------------------ */

export function LeavePage() {
  const { can, employee } = useAuth();
  const L = useLookups();
  const hasReports = !!employee && L.directory.some((d) => d.reporting_manager_id === employee.id);
  if (!can("leave", "view") && !hasReports) return <MyLeavePage />;
  return <LeaveAdmin />;
}

function LeaveAdmin() {
  const auth = useAuth();
  const { can, employee, role } = auth;
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const [tab, setTab] = useState("approvals");
  const [behalf, setBehalf] = useState(false);
  const reqs = useRows("leave_requests", { order: [{ col: "created_at", asc: false }] });

  const me = employee?.id;
  const canApprove = can("leave", "approve");
  const scope = role?.scope;
  const isMyReport = (eid: string) => !!me && L.emp(eid)?.reporting_manager_id === me;

  const managerQueue = reqs.rows.filter((r) => r.status === "pending" && r.employee_id !== me && (isMyReport(r.employee_id) || (canApprove && scope === "department")));
  const mq = new Set(managerQueue.map((r) => r.id));
  const hrQueue = canApprove && scope === "company" ? reqs.rows.filter((r) => r.employee_id !== me && !mq.has(r.id) && (r.status === "manager_approved" || r.status === "pending")) : [];

  const today = todayISO();
  const onLeaveToday = reqs.rows.filter((r) => r.status === "approved" && r.from_date <= today && r.to_date >= today).length;
  const approvedThisMonth = reqs.rows.filter((r) => r.status === "approved" && r.from_date.slice(0, 7) === today.slice(0, 7)).reduce((a, r) => a + r.days, 0);

  const mApprove = useAction((a: { r: LeaveRequest; remarks: string | null }) => managerApprove(actor, a.r, a.remarks), { success: (r) => (r.status === "approved" ? "Leave approved" : "Approved – forwarded to HR") });
  const hApprove = useAction((a: { r: LeaveRequest; remarks: string | null }) => hrApprove(actor, a.r, a.remarks), { success: "Leave approved – balance and attendance updated" });
  const reject = useAction((a: { r: LeaveRequest; remarks: string; asManager: boolean }) => rejectLeave(actor, a.r, a.remarks, a.asManager), { success: "Leave request rejected" });
  const cancel = useAction((r: LeaveRequest) => cancelLeave(actor, r), { success: "Leave cancelled – balance restored" });

  const approve = async (r: LeaveRequest, stage: "manager" | "hr") => {
    const remarks = await confirm({
      title: stage === "manager" ? "Approve leave request?" : "Give final approval?",
      description: `${L.empName(r.employee_id)} · ${r.days} day(s) ${L.leaveType(r.leave_type_id)?.name ?? ""} from ${fmtDate(r.from_date)}`,
      withInput: { label: "Remarks (optional)", placeholder: "Enjoy your time off!" },
      confirmText: "Approve",
    });
    if (remarks === null) return;
    const text = typeof remarks === "string" && remarks ? remarks : null;
    if (stage === "manager") await mApprove.mutateAsync({ r, remarks: text });
    else await hApprove.mutateAsync({ r, remarks: text });
  };
  const doReject = async (r: LeaveRequest, asManager: boolean) => {
    const remarks = await confirm({ title: "Reject leave request?", description: `${L.empName(r.employee_id)} · ${fmtDate(r.from_date)} – ${fmtDate(r.to_date)}`, withInput: { label: "Reason for rejection", required: true }, confirmText: "Reject", destructive: true });
    if (typeof remarks === "string" && remarks) await reject.mutateAsync({ r, remarks, asManager });
  };

  return (
    <div>
      <PageHeader
        icon={Plane}
        title="Leave Management"
        description="Two-level approvals with automatic balance and attendance updates."
        actions={
          <>
            {can("settings", "view") && (
              <Button asChild variant="outline">
                <Link to="/settings"><Settings2 /> Leave types</Link>
              </Button>
            )}
            {(can("leave", "add") || canApprove) && (
              <Button onClick={() => setBehalf(true)}>
                <CalendarPlus /> Apply on behalf
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Awaiting manager" value={reqs.rows.filter((r) => r.status === "pending").length} icon={Inbox} tone="amber" loading={reqs.isLoading} onClick={() => setTab("approvals")} />
        <StatCard label="Awaiting HR" value={reqs.rows.filter((r) => r.status === "manager_approved").length} icon={ClipboardCheck} tone="blue" loading={reqs.isLoading} onClick={() => setTab("approvals")} />
        <StatCard label="On leave today" value={onLeaveToday} icon={Plane} tone="violet" loading={reqs.isLoading} onClick={() => setTab("calendar")} />
        <StatCard label="Days approved (month)" value={approvedThisMonth} icon={CalendarDays} tone="green" loading={reqs.isLoading} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-2 flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit">
          <TabsTrigger value="approvals">
            <ClipboardCheck /> Approvals
            {managerQueue.length + hrQueue.length > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white">{managerQueue.length + hrQueue.length}</span>}
          </TabsTrigger>
          <TabsTrigger value="all"><ListFilter /> All requests</TabsTrigger>
          <TabsTrigger value="balances"><Wallet /> Balances</TabsTrigger>
          <TabsTrigger value="calendar"><CalendarDays /> Calendar</TabsTrigger>
          {can("leave", "view") && <TabsTrigger value="el"><BookOpenCheck /> EL Register</TabsTrigger>}
          {can("leave", "view") && <TabsTrigger value="encash"><Banknote /> EL Encashment</TabsTrigger>}
        </TabsList>

        <TabsContent value="approvals" className="space-y-5">
          {reqs.error ? (
            <ErrorState error={reqs.error} retry={() => reqs.refetch()} />
          ) : reqs.isLoading ? (
            <LoadingState />
          ) : (
            <>
              {(managerQueue.length > 0 || hrQueue.length === 0) && (
                <ApprovalList
                  title="Awaiting your approval (manager)"
                  description="Requests from your team. Approving forwards them to HR when HR approval is required."
                  rows={managerQueue}
                  onApprove={(r) => approve(r, "manager")}
                  onReject={(r) => doReject(r, true)}
                  busy={mApprove.isPending || reject.isPending}
                />
              )}
              {canApprove && scope === "company" && (
                <ApprovalList
                  title="HR approval queue"
                  description="Manager-approved requests need final HR approval. Pending ones can be approved directly by HR."
                  rows={hrQueue}
                  onApprove={(r) => approve(r, "hr")}
                  onReject={(r) => doReject(r, false)}
                  busy={hApprove.isPending || reject.isPending}
                  hr
                />
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="all">
          <AllRequests rows={reqs.rows} loading={reqs.isLoading} error={reqs.error} canCancel={can("leave", "edit") || canApprove} onCancel={async (r) => {
            if (await confirm({ title: "Cancel this leave?", description: r.status === "approved" ? "The leave balance will be restored and attendance entries removed." : undefined, confirmText: "Cancel leave", destructive: true })) await cancel.mutateAsync(r);
          }} />
        </TabsContent>

        <TabsContent value="balances">
          <Balances canEdit={can("leave", "edit")} canAllocate={can("leave", "edit") || can("leave", "add")} />
        </TabsContent>

        <TabsContent value="calendar">
          <LeaveCalendar rows={reqs.rows} />
        </TabsContent>

        {can("leave", "view") && (
          <TabsContent value="el">
            <ElRegisterTab />
          </TabsContent>
        )}
        {can("leave", "view") && (
          <TabsContent value="encash">
            <ElEncashmentTab />
          </TabsContent>
        )}
      </Tabs>

      <ApplyLeaveDialog open={behalf} onOpenChange={setBehalf} onBehalf />
    </div>
  );
}

function ApprovalList({ title, description, rows, onApprove, onReject, busy, hr }: { title: string; description: string; rows: LeaveRequest[]; onApprove: (r: LeaveRequest) => void; onReject: (r: LeaveRequest) => void; busy: boolean; hr?: boolean }) {
  const L = useLookups();
  return (
    <Section title={<span className="flex items-center gap-2">{title}<span className="rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">{rows.length}</span></span>} description={description} contentClassName="p-0">
      {!rows.length ? (
        <EmptyState icon={Sparkles} title="All caught up" description="No requests are waiting here." className="py-10" />
      ) : (
        <ul className="divide-y">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center">
              <div className="min-w-0 md:w-[240px]">
                <EmployeeCell id={r.employee_id} sub={`${L.emp(r.employee_id)?.employee_code ?? ""} · ${L.dept(L.emp(r.employee_id)?.department_id)}`} />
              </div>
              <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
                <div><p className="text-[11px] text-muted-foreground uppercase">Type</p><LeaveTypeChip id={r.leave_type_id} /></div>
                <div><p className="text-[11px] text-muted-foreground uppercase">Dates</p><DateRange r={r} /></div>
                <div className="col-span-2">
                  <p className="text-[11px] text-muted-foreground uppercase">Reason</p>
                  <p className="line-clamp-2 text-sm">{r.reason ?? "—"}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StatusBadge status={r.status} label={labelOf(LEAVE_STATUSES, r.status)} />
                    {r.manager_remarks && hr && <span>Manager: “{r.manager_remarks}”</span>}
                    {r.attachment_path && (
                      <button type="button" className="inline-flex items-center gap-1 text-brand-blue hover:underline" onClick={() => db.storage.url("documents", r.attachment_path!).then((u) => window.open(u, "_blank", "noopener"))}>
                        <Paperclip className="size-3" /> Attachment
                      </button>
                    )}
                    <span>{timeAgo(r.created_at)}</span>
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => onReject(r)} disabled={busy}><X /> Reject</Button>
                <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => onApprove(r)} disabled={busy}><Check /> {hr && r.status === "pending" ? "Approve (HR)" : "Approve"}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function AllRequests({ rows, loading, error, canCancel, onCancel }: { rows: LeaveRequest[]; loading: boolean; error: unknown; canCancel: boolean; onCancel: (r: LeaveRequest) => void }) {
  const L = useLookups();
  const { company } = useAuth();
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [dept, setDept] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    return rows.filter((r) => {
      const e = L.emp(r.employee_id);
      if (status && r.status !== status) return false;
      if (type && r.leave_type_id !== type) return false;
      if (dept && e?.department_id !== dept) return false;
      if (from && r.to_date < from) return false;
      if (to && r.from_date > to) return false;
      if (t && !(e?.full_name.toLowerCase().includes(t) || e?.employee_code.toLowerCase().includes(t))) return false;
      return true;
    });
  }, [rows, status, type, dept, from, to, search, L]);

  const columns: Column<LeaveRequest>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id) },
    { key: "type", header: "Type", cell: (r) => <LeaveTypeChip id={r.leave_type_id} />, sort: (r) => L.leaveType(r.leave_type_id)?.name },
    { key: "dates", header: "Dates", cell: (r) => <DateRange r={r} />, sort: (r) => r.from_date },
    { key: "reason", header: "Reason", cell: (r) => <span className="line-clamp-2 max-w-[200px] text-sm text-muted-foreground">{r.reason ?? "—"}</span> },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(LEAVE_STATUSES, r.status)} />, sort: (r) => r.status },
    { key: "applied", header: "Applied", cell: (r) => <span className="text-xs whitespace-nowrap text-muted-foreground">{fmtDateTime(r.created_at)}</span>, sort: (r) => r.created_at },
    {
      key: "act",
      header: "",
      className: "text-right",
      hidden: !canCancel,
      cell: (r) =>
        ["pending", "manager_approved", "approved"].includes(r.status) ? (
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => onCancel(r)}><X /> Cancel</Button>
        ) : null,
    },
  ];

  const exportRows = () =>
    filtered.map((r) => ({
      "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
      Name: L.empName(r.employee_id),
      Department: L.dept(L.emp(r.employee_id)?.department_id),
      "Leave type": L.leaveType(r.leave_type_id)?.name ?? "",
      From: r.from_date,
      To: r.to_date,
      Days: r.days,
      Status: labelOf(LEAVE_STATUSES, r.status),
      Reason: r.reason ?? "",
      Applied: r.created_at.slice(0, 10),
    }));

  return (
    <Section
      title="All leave requests"
      description={`${filtered.length} of ${rows.length}`}
      contentClassName="p-0"
      actions={
        <ExportMenu
          entity="leave requests"
          disabled={!filtered.length}
          onExcel={() => exportExcel(`leave-requests-${todayISO()}`, [{ name: "Leave", rows: exportRows() }])}
          onPdf={() =>
            exportTablePdf({
              filename: `leave-requests-${todayISO()}`,
              title: "LEAVE REPORT",
              subtitle: from || to ? `${from ? fmtDate(from) : "…"} – ${to ? fmtDate(to) : "…"}` : "All requests",
              company,
              landscape: true,
              columns: ["ID", "Name", "Department", "Type", "From", "To", "Days", "Status"],
              rows: filtered.map((r) => [L.emp(r.employee_id)?.employee_code ?? "", L.empName(r.employee_id), L.dept(L.emp(r.employee_id)?.department_id), L.leaveType(r.leave_type_id)?.code ?? "", fmtDate(r.from_date), fmtDate(r.to_date), r.days, labelOf(LEAVE_STATUSES, r.status)]),
            })
          }
        />
      }
    >
      <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-3 xl:grid-cols-6">
        <Field label="Search"><SearchInput value={search} onChange={setSearch} placeholder="Name or ID" /></Field>
        <Field label="Status"><SelectField value={status} onChange={setStatus} options={LEAVE_STATUSES} allLabel="All statuses" /></Field>
        <Field label="Leave type"><SelectField value={type} onChange={setType} options={L.leaveTypeOptions} allLabel="All types" /></Field>
        <Field label="Department"><SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" /></Field>
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <DataTable columns={columns} rows={filtered} rowKey={(r) => r.id} loading={loading} error={error} empty={{ title: "No leave requests match", icon: Plane }} />
    </Section>
  );
}

function Balances({ canEdit, canAllocate }: { canEdit: boolean; canAllocate: boolean }) {
  const L = useLookups();
  const confirm = useConfirm();
  const [year, setYear] = useState(String(YEAR));
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<LeaveBalance | null>(null);
  const q = useRows("leave_balances", { filters: [f.eq("year", Number(year))] });

  const types = L.leaveTypes.filter((t) => t.annual_quota > 0);
  const byEmp = useMemo(() => {
    const m = new Map<string, Map<string, LeaveBalance>>();
    for (const b of q.rows) {
      if (!m.has(b.employee_id)) m.set(b.employee_id, new Map());
      m.get(b.employee_id)!.set(b.leave_type_id, b);
    }
    return m;
  }, [q.rows]);

  const empIds = useMemo(() => {
    const t = search.trim().toLowerCase();
    return [...byEmp.keys()]
      .filter((id) => {
        const e = L.emp(id);
        if (dept && e?.department_id !== dept) return false;
        return !t || !!(e?.full_name.toLowerCase().includes(t) || e?.employee_code.toLowerCase().includes(t));
      })
      .sort((a, b) => L.empName(a).localeCompare(L.empName(b)));
  }, [byEmp, search, dept, L]);

  const allocate = useAction((y: number) => allocateYear(y), { success: (n) => (n ? `Allocated ${n} balance(s) for ${year}` : `All active employees already have ${year} balances`) });
  const save = useAction((v: { id: string; allocated: number; carried_forward: number; used: number }) => db.update("leave_balances", v.id, { allocated: v.allocated, carried_forward: v.carried_forward, used: v.used }), { success: "Balance updated" });

  const columns: Column<string>[] = [
    { key: "emp", header: "Employee", cell: (id) => <EmployeeCell id={id} />, sort: (id) => L.empName(id) },
    ...types.map<Column<string>>((t) => ({
      key: t.id,
      header: <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: t.color ?? "#2563eb" }} />{t.code}</span>,
      cell: (id) => {
        const b = byEmp.get(id)?.get(t.id);
        if (!b) return <span className="text-muted-foreground">—</span>;
        const total = b.allocated + b.carried_forward;
        return (
          <button type="button" disabled={!canEdit} onClick={() => setEditing(b)} className="group -mx-1 rounded-md px-1 py-0.5 text-left enabled:hover:bg-secondary">
            <p className="font-semibold tabular">{total - b.used}<span className="text-xs font-normal text-muted-foreground"> / {total}</span>{canEdit && <Pencil className="ml-1 inline size-3 opacity-0 group-hover:opacity-60" />}</p>
            <p className="text-[11px] text-muted-foreground">used {b.used}{b.carried_forward ? ` · cf ${b.carried_forward}` : ""}</p>
          </button>
        );
      },
      sort: (id) => {
        const b = byEmp.get(id)?.get(t.id);
        return b ? b.allocated + b.carried_forward - b.used : -1;
      },
    })),
  ];

  return (
    <Section
      title={`Leave balances · ${year}`}
      description="Available / total (allocated + carried forward). Click a cell to adjust."
      contentClassName="p-0"
      actions={
        <>
          <ExportMenu
            entity="leave balances"
            disabled={!empIds.length}
            onExcel={() =>
              exportExcel(`leave-balances-${year}`, [
                {
                  name: `Balances ${year}`,
                  rows: empIds.map((id) => {
                    const o: Record<string, string | number> = { "Employee ID": L.emp(id)?.employee_code ?? "", Name: L.empName(id), Department: L.dept(L.emp(id)?.department_id) };
                    for (const t of types) {
                      const b = byEmp.get(id)?.get(t.id);
                      o[`${t.code} allocated`] = b ? b.allocated + b.carried_forward : "";
                      o[`${t.code} used`] = b?.used ?? "";
                      o[`${t.code} available`] = b ? b.allocated + b.carried_forward - b.used : "";
                    }
                    return o;
                  }),
                },
              ])
            }
          />
          {canAllocate && (
            <Button
              size="sm"
              onClick={async () => {
                if (await confirm({ title: `Allocate ${year} leave?`, description: "Creates balances for every active employee who doesn't have one for this year (pro-rated for joiners, with carry-forward from the previous year).", confirmText: "Allocate" }))
                  await allocate.mutateAsync(Number(year));
              }}
              disabled={allocate.isPending}
            >
              {allocate.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} Allocate {year}
            </Button>
          )}
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-3">
        <Field label="Year"><SelectField value={year} onChange={setYear} options={yearOptions} /></Field>
        <Field label="Department"><SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" /></Field>
        <Field label="Search"><SearchInput value={search} onChange={setSearch} placeholder="Name or ID" /></Field>
      </div>
      <DataTable columns={columns} rows={empIds} rowKey={(id) => id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} empty={{ title: `No balances for ${year}`, description: canAllocate ? `Use "Allocate ${year}" to create them.` : undefined, icon: Wallet }} />
      <FormDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title="Adjust leave balance"
        description={editing ? `${L.empName(editing.employee_id)} · ${L.leaveType(editing.leave_type_id)?.name} · ${editing.year}` : undefined}
        initial={editing ? { allocated: editing.allocated, carried_forward: editing.carried_forward, used: editing.used } : {}}
        fields={[
          { name: "allocated", label: "Allocated", type: "number", required: true, min: 0, step: 0.5 },
          { name: "carried_forward", label: "Carried forward", type: "number", step: 0.5, hint: "Opening balance. For EL it may be negative (enjoyed in advance)." },
          { name: "used", label: "Used", type: "number", min: 0, step: 0.5, span: 2, hint: "Normally maintained automatically by approvals and cancellations." },
        ]}
        onSubmit={(v) => save.mutateAsync({ id: editing!.id, allocated: v.allocated ?? 0, carried_forward: v.carried_forward ?? 0, used: v.used ?? 0 })}
      />
    </Section>
  );
}

function LeaveCalendar({ rows }: { rows: LeaveRequest[] }) {
  const L = useLookups();
  const [month, setMonth] = useState(monthStart(todayISO()));
  const [dept, setDept] = useState("");
  const start = month;
  const end = monthEnd(month);
  const days = eachDay(start, end);
  const lead = weekday(start);
  const relevant = rows.filter((r) => ["approved", "pending", "manager_approved"].includes(r.status) && r.from_date <= end && r.to_date >= start && (!dept || L.emp(r.employee_id)?.department_id === dept));
  const today = todayISO();

  return (
    <Section
      title="Team leave calendar"
      description="Solid = approved · dashed = awaiting approval"
      actions={
        <div className="flex items-center gap-2">
          <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" size="sm" className="w-[170px]" />
          <Button variant="outline" size="icon-sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><ChevronLeft /></Button>
          <span className="min-w-[110px] text-center text-sm font-medium">{fmtMonth(start, true)}</span>
          <Button variant="outline" size="icon-sm" onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month"><ChevronRight /></Button>
        </div>
      }
    >
      <div className="scrollbar-thin overflow-x-auto">
        <div className="min-w-[720px]">
          <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-muted-foreground uppercase">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="py-1">{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
            {days.map((d) => {
              const hol = L.holidays.find((h) => h.date === d);
              const on = relevant.filter((r) => r.from_date <= d && r.to_date >= d);
              const wd = weekday(d);
              return (
                <div key={d} className={cn("flex min-h-[104px] flex-col gap-1 rounded-lg border p-1.5", (wd === 0 || hol) && "bg-muted/50", d === today && "ring-2 ring-brand-blue")}>
                  <div className="flex items-center justify-between">
                    <span className={cn("text-xs font-semibold", (wd === 0 || hol) && "text-red-500")}>{Number(d.slice(8))}</span>
                    {on.length > 0 && <span className="text-[10px] text-muted-foreground">{on.length}</span>}
                  </div>
                  {hol && <span className="truncate rounded bg-sky-100 px-1 text-[10px] text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">{hol.name}</span>}
                  {on.slice(0, 3).map((r) => {
                    const t = L.leaveType(r.leave_type_id);
                    const approved = r.status === "approved";
                    return (
                      <span
                        key={r.id}
                        title={`${L.empName(r.employee_id)} · ${t?.name} · ${labelOf(LEAVE_STATUSES, r.status)}`}
                        className={cn("truncate rounded px-1 py-px text-[10px] font-medium", approved ? "text-white" : "border border-dashed bg-transparent")}
                        style={approved ? { background: t?.color ?? "#2563eb" } : { borderColor: t?.color ?? "#2563eb", color: t?.color ?? "#2563eb" }}
                      >
                        {L.empName(r.employee_id).split(" ")[0]} · {t?.code}
                      </span>
                    );
                  })}
                  {on.length > 3 && <span className="text-[10px] text-muted-foreground">+{on.length - 3} more</span>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-3 text-xs text-muted-foreground">
        {L.leaveTypes.filter((t) => t.is_active).map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: t.color ?? "#2563eb" }} />{t.name}</span>
        ))}
      </div>
    </Section>
  );
}
