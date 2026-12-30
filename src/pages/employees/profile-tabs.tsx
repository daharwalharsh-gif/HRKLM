/** Tab bodies of the employee profile. Every tab reads its own data by employee_id (RLS decides what is visible). */
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Activity as ActivityIcon, CalendarCheck, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, ClipboardList, Download, ExternalLink, Eye, EyeOff,
  FileText, IndianRupee, KeyRound, Laptop, Lock, LogOut, Pencil, Plus, Receipt, ShieldCheck, Star, Trash2, Upload, User, Users, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { DataTable, type Column } from "@/components/common/data-table";
import { ElCard } from "@/components/common/el-card";
import { EmployeeCell } from "@/components/common/employee";
import { Field, FileInput, FormDialog, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, InfoGrid, LoadingState, MiniStat, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { AuditLog, DocumentCategory, Employee, ExitRequest, SalaryStructure } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useLookups, type Lookups } from "@/hooks/use-lookups";
import { describeAudit, type ActivityKind } from "@/lib/activity";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import {
  ATTENDANCE_CODES, BLOOD_GROUPS, DOCUMENT_CATEGORIES, EMPLOYEE_CATEGORIES, EMPLOYEE_STATUSES, EMPLOYMENT_TYPES, EXIT_CHECKLIST, EXIT_STATUSES, EXIT_TYPES,
  EXPENSE_CATEGORIES, GENDERS, LEAVE_STATUSES, MARITAL_STATUSES, PAYMENT_MODES, PERFORMANCE_STATUSES, PRIORITIES, SALARY_TYPES, SKILL_LEVELS, TASK_STATUSES,
  WEEKDAYS, WORK_MODES, ASSET_CATEGORIES, labelOf,
} from "@/lib/constants";
import {
  addMonths, age, eachDay, fmtBytes, fmtDate, fmtDateTime, fmtMinutes, fmtMoney, fmtMonth, fmtTime, maskTail, monthEnd, monthStart, tenure, timeAgo, todayISO, weekday,
} from "@/lib/format";
import { downloadPayslip } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { updateMyProfile, uploadDocument } from "@/services/employees";
import { deleteDocument, downloadFile, openFile, saveTask, verifyDocument } from "@/services/modules";

export interface TabProps {
  emp: Employee;
  /** Self-service view (the signed-in employee looking at their own record). */
  self: boolean;
}

const ACTIVE = ["active", "probation", "on_notice"];
const byEmp = (id: string) => [f.eq("employee_id", id)];

function useEmpRows<T extends Parameters<typeof db.list>[0]>(table: T, empId: string, extra: { order?: { col: string; asc?: boolean }[]; limit?: number; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [table, "list", { employee: empId, order: extra.order, limit: extra.limit }],
    queryFn: () => db.list(table, { filters: byEmp(empId), order: extra.order, limit: extra.limit }),
    enabled: extra.enabled ?? true,
  });
}

function ModuleLink({ to, label }: { to: string; label: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link to={to}>
        {label} <ExternalLink />
      </Link>
    </Button>
  );
}

function Restricted({ what }: { what: string }) {
  return <EmptyState icon={Lock} title={`${what} is restricted`} description="Only payroll-authorised users and the employee can see this information." />;
}

/* ------------------------------------------------------------------ */
/* Month summary (attendance)                                          */
/* ------------------------------------------------------------------ */

function useMonthSummary(emp: Employee, month: string) {
  const { company } = useActor();
  const L = useLookups();
  const from = monthStart(month);
  const to = monthEnd(month);
  const q = useQuery({
    queryKey: ["attendance", "list", { employee: emp.id, from, to }],
    queryFn: async () => {
      const [att, leaves] = await Promise.all([
        db.list("attendance", { filters: [...byEmp(emp.id), f.gte("date", from), f.lte("date", to)], order: [{ col: "date", asc: true }] }),
        db.list("leave_requests", { filters: [...byEmp(emp.id), f.eq("status", "approved"), f.lte("from_date", to), f.gte("to_date", from)] }),
      ]);
      return { records: att.rows, leaves: leaves.rows };
    },
  });
  const summary = useMemo(() => {
    if (!q.data) return null;
    return summarizeMonth({
      month: from,
      dateOfJoining: emp.date_of_joining,
      dateOfExit: emp.date_of_exit,
      records: q.data.records,
      holidays: L.holidaySet,
      weeklyOffs: weeklyOffsFor(L.shift(emp.shift_id), company.settings),
      paidLeave: new Map(q.data.leaves.map((l) => [l.id, L.leaveType(l.leave_type_id)?.is_paid ?? true])),
      asOf: todayISO(),
      unmarkedAs: company.settings.attendance.unmarked_as,
      lateMarksPerHalfDay: company.settings.attendance.late_marks_per_half_day,
    });
  }, [q.data, from, emp, L, company.settings]);
  return { ...q, summary, records: q.data?.records ?? [] };
}

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

export function OverviewTab({ emp, self, onTab }: TabProps & { onTab: (t: string) => void }) {
  const L = useLookups();
  const { canSeeSalary } = useAuth();
  const year = Number(todayISO().slice(0, 4));
  const month = useMonthSummary(emp, todayISO());
  const balances = useQuery({
    queryKey: ["leave_balances", "list", { employee: emp.id, year }],
    queryFn: () => db.list("leave_balances", { filters: [...byEmp(emp.id), f.eq("year", year)] }),
  });
  const tasks = useQuery({
    queryKey: ["tasks", "list", { employee: emp.id, open: true }],
    queryFn: () => db.list("tasks", { filters: [...byEmp(emp.id), f.in("status", ["todo", "in_progress", "review"])] }),
  });
  const salary = useQuery({
    queryKey: ["salary_structures", "list", { employee: emp.id, current: true }],
    queryFn: () => db.list("salary_structures", { filters: [...byEmp(emp.id), f.eq("is_current", true)] }),
    enabled: canSeeSalary || self,
  });
  const activity = useQuery({
    queryKey: ["audit_logs", "list", { employee: emp.id, limit: 6 }],
    queryFn: () => db.list("audit_logs", { filters: byEmp(emp.id), order: [{ col: "created_at", asc: false }], limit: 6 }),
  });

  const s = month.summary;
  const manager = L.emp(emp.reporting_manager_id);
  const reports = L.directory.filter((d) => d.reporting_manager_id === emp.id && ACTIVE.includes(d.status));
  // General leave only: gender-specific types (e.g. 182-day maternity leave) would distort the total.
  const available = (balances.data?.rows ?? []).filter((b) => (L.leaveType(b.leave_type_id)?.applicable_gender ?? "all") === "all").reduce((a, b) => a + b.allocated + b.carried_forward - b.used, 0);
  const sal = salary.data?.rows[0];

  return (
    <div className="grid gap-6 xl:grid-cols-3">
      <div className="space-y-6 xl:col-span-2">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <OverviewStat icon={CalendarCheck} label="Present this month" value={s ? `${s.present + s.half_days * 0.5}` : "…"} sub={s ? `${s.absent} absent · ${s.late_count} late` : ""} onClick={() => onTab("attendance")} />
          <OverviewStat icon={CalendarDays} label="Leave available" value={balances.isLoading ? "…" : `${available}`} sub={`CL / SL / EL days in ${year}`} onClick={() => onTab("leave")} />
          <OverviewStat icon={ClipboardList} label="Open tasks" value={tasks.isLoading ? "…" : String(tasks.data?.count ?? 0)} sub="to do / in progress" onClick={() => onTab("tasks")} />
          {canSeeSalary || self ? (
            <OverviewStat icon={IndianRupee} label="Net monthly salary" value={salary.isLoading ? "…" : sal ? fmtMoney(sal.net_monthly) : "—"} sub={sal ? `Gross ${fmtMoney(sal.gross_monthly)}` : "No structure"} onClick={() => onTab("payroll")} />
          ) : (
            <OverviewStat icon={User} label="Tenure" value={tenure(emp.date_of_joining, emp.date_of_exit)} sub={`since ${fmtDate(emp.date_of_joining)}`} />
          )}
        </div>

        <Section title="About">
          {emp.description ? <p className="text-sm leading-relaxed whitespace-pre-line">{emp.description}</p> : <p className="text-sm text-muted-foreground">No description added.</p>}
          {emp.skills?.length ? (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {emp.skills.map((x) => (
                <Badge key={x} variant="secondary">{x}</Badge>
              ))}
            </div>
          ) : null}
        </Section>

        <Section title="Key details">
          <InfoGrid
            items={[
              { label: "Department", value: L.dept(emp.department_id) + (emp.sub_department ? ` · ${emp.sub_department}` : "") },
              { label: "Designation", value: L.desig(emp.designation_id) },
              { label: "Branch", value: L.branch(emp.branch_id) },
              { label: "Date of joining", value: `${fmtDate(emp.date_of_joining, "long")} (${tenure(emp.date_of_joining, emp.date_of_exit)})` },
              { label: "Employment type", value: labelOf(EMPLOYMENT_TYPES, emp.employment_type) },
              { label: "Shift", value: L.shift(emp.shift_id) ? `${L.shift(emp.shift_id)!.name} (${L.shift(emp.shift_id)!.start_time.slice(0, 5)}–${L.shift(emp.shift_id)!.end_time.slice(0, 5)})` : "—" },
            ]}
          />
        </Section>

        <Section title="Recent activity" actions={<Button variant="ghost" size="sm" onClick={() => onTab("activity")}>View all</Button>}>
          {activity.isLoading ? <LoadingState /> : <Timeline logs={activity.data?.rows ?? []} compact />}
        </Section>
      </div>

      <div className="space-y-6">
        <Section title="Reporting line">
          <div className="space-y-4">
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground uppercase">Reports to</p>
              {manager ? <EmployeeCell id={manager.id} sub={L.desig(manager.designation_id)} /> : <p className="text-sm text-muted-foreground">No reporting manager</p>}
            </div>
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground uppercase">Direct reports ({reports.length})</p>
              {reports.length ? (
                <div className="space-y-2.5">
                  {reports.slice(0, 6).map((r) => (
                    <EmployeeCell key={r.id} id={r.id} sub={L.desig(r.designation_id)} size={30} />
                  ))}
                  {reports.length > 6 && <p className="text-xs text-muted-foreground">+{reports.length - 6} more</p>}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">None</p>
              )}
            </div>
          </div>
        </Section>

        <Section title={`Leave balance ${year}`}>
          {balances.isLoading ? (
            <LoadingState />
          ) : balances.data?.rows.length ? (
            <div className="space-y-3">
              {balances.data.rows.map((b) => {
                const lt = L.leaveType(b.leave_type_id);
                const total = b.allocated + b.carried_forward;
                return (
                  <div key={b.id}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span>{lt?.name ?? "Leave"}</span>
                      <span className="tabular text-muted-foreground">
                        <span className="font-semibold text-foreground">{total - b.used}</span> / {total}
                      </span>
                    </div>
                    <Progress value={total ? ((total - b.used) / total) * 100 : 0} className="h-1.5" />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No leave allocated for {year}.</p>
          )}
        </Section>
      </div>
    </div>
  );
}

function OverviewStat({ icon: I, label, value, sub, onClick }: { icon: typeof User; label: string; value: string; sub?: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className="card-hover rounded-xl border bg-card p-4 text-left shadow-xs disabled:cursor-default">
      <div className="mb-2 flex size-8 items-center justify-center rounded-lg bg-secondary text-brand-blue">
        <I className="size-4" />
      </div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tabular">{value}</p>
      {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Personal                                                            */
/* ------------------------------------------------------------------ */

export function PersonalTab({ emp, self }: TabProps) {
  const { canSeeSalary } = useAuth();
  const [editOpen, setEditOpen] = useState(false);
  const [reveal, setReveal] = useState(false);
  const fin = useQuery({
    queryKey: ["employee_financials", "list", { employee: emp.id }],
    queryFn: () => db.list("employee_financials", { filters: byEmp(emp.id) }),
    enabled: canSeeSalary || self,
  });
  const save = useAction((v: Partial<Employee>) => updateMyProfile(v), { success: "Your details were updated" });
  const F = fin.data?.rows[0];
  const m = (v: string | null | undefined) => (reveal ? v || "—" : maskTail(v));

  return (
    <div className="space-y-6">
      <Section
        title="Personal information"
        actions={
          self && (
            <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
              <Pencil /> Edit my details
            </Button>
          )
        }
      >
        <InfoGrid
          items={[
            { label: "Full name", value: emp.full_name },
            { label: "Father's / husband's name", value: emp.father_name },
            { label: "Mother's name", value: emp.mother_name },
            { label: "Date of birth", value: emp.date_of_birth ? `${fmtDate(emp.date_of_birth, "long")} (${age(emp.date_of_birth)} yrs)` : null },
            { label: "Gender", value: labelOf(GENDERS, emp.gender) },
            { label: "Marital status", value: labelOf(MARITAL_STATUSES, emp.marital_status) },
            { label: "Blood group", value: emp.blood_group },
            { label: "Mobile", value: emp.mobile && <a href={`tel:${emp.mobile}`} className="text-brand-blue hover:underline">{emp.mobile}</a> },
            { label: "Personal email", value: emp.personal_email && <a href={`mailto:${emp.personal_email}`} className="text-brand-blue hover:underline">{emp.personal_email}</a> },
            { label: "Emergency contact", value: [emp.emergency_contact_name, emp.emergency_contact_relation && `(${emp.emergency_contact_relation})`].filter(Boolean).join(" ") },
            { label: "Emergency number", value: emp.emergency_contact_phone },
            { label: "Current address", value: emp.current_address, full: true },
            { label: "Permanent address", value: emp.permanent_address, full: true },
          ]}
        />
      </Section>

      <Section
        title="Identity, bank & statutory"
        description="Sensitive — visible only to payroll-authorised users and the employee."
        actions={
          (canSeeSalary || self) &&
          F && (
            <Button size="sm" variant="ghost" onClick={() => setReveal(!reveal)}>
              {reveal ? <EyeOff /> : <Eye />} {reveal ? "Hide" : "Reveal"}
            </Button>
          )
        }
      >
        {!(canSeeSalary || self) ? (
          <Restricted what="Bank and identity information" />
        ) : fin.isLoading ? (
          <LoadingState />
        ) : !F ? (
          <p className="text-sm text-muted-foreground">No bank or statutory details recorded.</p>
        ) : (
          <InfoGrid
            cols={4}
            items={[
              { label: "Aadhaar", value: m(F.aadhaar_number) },
              { label: "PAN", value: m(F.pan_number) },
              { label: "UAN", value: m(F.uan_number) },
              { label: "ESIC number", value: m(F.esic_number) },
              { label: "PF number", value: m(F.pf_number) },
              { label: "Payment mode", value: labelOf(PAYMENT_MODES, F.payment_mode) },
              { label: "Bank", value: F.bank_name },
              { label: "Account number", value: m(F.bank_account_number) },
              { label: "IFSC", value: F.bank_ifsc },
              { label: "Bank branch", value: F.bank_branch },
              { label: "Account holder", value: F.account_holder_name },
            ]}
          />
        )}
      </Section>

      {self && (
        <FormDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          title="Edit my details"
          description="You can update your contact details. For name, date of birth, bank or job changes, raise an HR ticket."
          wide
          initial={{
            mobile: emp.mobile ?? "",
            personal_email: emp.personal_email ?? "",
            marital_status: emp.marital_status ?? "",
            blood_group: emp.blood_group ?? "",
            emergency_contact_name: emp.emergency_contact_name ?? "",
            emergency_contact_relation: emp.emergency_contact_relation ?? "",
            emergency_contact_phone: emp.emergency_contact_phone ?? "",
            qualifications: emp.qualifications ?? "",
            skills: (emp.skills ?? []).join(", "),
            current_address: emp.current_address ?? "",
            permanent_address: emp.permanent_address ?? "",
          }}
          fields={[
            { name: "mobile", label: "Mobile", type: "tel" },
            { name: "personal_email", label: "Personal email", type: "email" },
            { name: "marital_status", label: "Marital status", type: "select", options: MARITAL_STATUSES },
            { name: "blood_group", label: "Blood group", type: "select", options: BLOOD_GROUPS },
            { name: "emergency_contact_name", label: "Emergency contact name", type: "text" },
            { name: "emergency_contact_relation", label: "Relationship", type: "text" },
            { name: "emergency_contact_phone", label: "Emergency number", type: "tel" },
            { name: "qualifications", label: "Qualifications", type: "text" },
            { name: "skills", label: "Skills (comma separated)", type: "text", span: 2 },
            { name: "current_address", label: "Current address", type: "textarea", span: 2 },
            { name: "permanent_address", label: "Permanent address", type: "textarea", span: 2 },
          ]}
          onSubmit={(v) => {
            for (const k of ["mobile", "emergency_contact_phone"]) {
              if (v[k] && !/^\d{10}$/.test(String(v[k]))) {
                toast.error("Phone numbers must be 10 digits");
                throw new Error("invalid");
              }
            }
            return save.mutateAsync({
              ...v,
              skills: String(v.skills ?? "")
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
            } as Partial<Employee>);
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Employment                                                          */
/* ------------------------------------------------------------------ */

export function EmploymentTab({ emp, self }: TabProps) {
  const L = useLookups();
  const { company } = useActor();
  const shift = L.shift(emp.shift_id);
  const user = useQuery({
    queryKey: ["users", "row", emp.user_id],
    queryFn: () => db.get("users", emp.user_id!),
    enabled: !!emp.user_id && !self,
  });
  return (
    <div className="space-y-6">
      <Section title="Employment information">
        <InfoGrid
          items={[
            { label: "Employee ID", value: <span className="font-mono font-semibold">{emp.employee_code}</span> },
            { label: "Date of joining", value: fmtDate(emp.date_of_joining, "long") },
            { label: "Tenure", value: tenure(emp.date_of_joining, emp.date_of_exit) },
            { label: "Department", value: L.dept(emp.department_id) },
            { label: "Sub-department", value: emp.sub_department },
            { label: "Designation", value: L.desig(emp.designation_id) },
            { label: "Branch / location", value: L.branch(emp.branch_id) },
            { label: "Reporting manager", value: emp.reporting_manager_id ? <Link className="text-brand-blue hover:underline" to={`/employees/${emp.reporting_manager_id}`}>{L.empName(emp.reporting_manager_id)}</Link> : null },
            { label: "Employment type", value: labelOf(EMPLOYMENT_TYPES, emp.employment_type) },
            { label: "Work mode", value: labelOf(WORK_MODES, emp.work_mode) },
            { label: "Shift", value: shift ? `${shift.name} · ${shift.start_time.slice(0, 5)}–${shift.end_time.slice(0, 5)}` : null },
            { label: "Weekly off", value: weeklyOffsFor(shift, company.settings).map((d) => WEEKDAYS[d]).join(", ") },
            { label: "Probation period", value: emp.probation_months != null ? `${emp.probation_months} months` : null },
            { label: "Confirmation date", value: fmtDate(emp.confirmation_date, "long") },
            { label: "Employee status", value: <StatusBadge status={emp.status} label={labelOf(EMPLOYEE_STATUSES, emp.status)} /> },
            { label: "Work email", value: emp.work_email },
            { label: "Employee category", value: labelOf(EMPLOYEE_CATEGORIES, emp.employee_category) },
            { label: "Salary type", value: labelOf(SALARY_TYPES, emp.salary_type) },
            { label: "Skill level", value: labelOf(SKILL_LEVELS, emp.skill_level) },
            { label: "Gratuity eligible", value: emp.gratuity_eligible ? "Yes" : "No" },
            ...(emp.date_of_exit ? [{ label: "Date of exit", value: fmtDate(emp.date_of_exit, "long") }, { label: "Exit reason", value: emp.exit_reason }] : []),
          ]}
        />
      </Section>

      {!self && (
        <Section title="System access">
          <div className="flex items-center gap-3 text-sm">
            <span className={cn("flex size-9 items-center justify-center rounded-lg", emp.user_id ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10" : "bg-muted text-muted-foreground")}>
              <KeyRound className="size-4" />
            </span>
            {emp.user_id ? (
              <div>
                <p className="font-medium">
                  {user.data?.email ?? "Login enabled"} {user.data && <StatusBadge status={user.data.is_active ? "enabled" : "disabled"} label={user.data.is_active ? "Active" : "Disabled"} className="ml-1" />}
                </p>
                <p className="text-muted-foreground">
                  Role: {L.role(user.data?.role_id)?.name ?? "—"} · Last sign-in: {user.data?.last_login_at ? timeAgo(user.data.last_login_at) : "never"}
                </p>
              </div>
            ) : (
              <p className="text-muted-foreground">No login account. Enable one from Edit → Login & access.</p>
            )}
          </div>
        </Section>
      )}

      <Section title="Qualifications & experience">
        <InfoGrid
          cols={2}
          items={[
            { label: "Qualifications", value: emp.qualifications },
            { label: "Skills", value: emp.skills?.join(", ") },
            { label: "Previous experience", value: emp.previous_experience && <span className="whitespace-pre-line">{emp.previous_experience}</span>, full: true },
            ...(!self ? [{ label: "HR notes", value: emp.notes && <span className="whitespace-pre-line">{emp.notes}</span>, full: true }] : []),
          ]}
        />
      </Section>

      {emp.custom_fields?.length ? (
        <Section title="Custom fields">
          <InfoGrid items={emp.custom_fields.map((c) => ({ label: c.label, value: c.value }))} />
        </Section>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Attendance                                                          */
/* ------------------------------------------------------------------ */

const DAY_STYLE: Record<string, string> = {
  present: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300",
  absent: "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300",
  half_day: "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300",
  on_leave: "bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300",
  holiday: "bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300",
  week_off: "bg-muted text-muted-foreground",
  upcoming: "text-muted-foreground",
  not_employed: "text-muted-foreground/50",
};

export function AttendanceTab({ emp, self }: TabProps) {
  const [month, setMonth] = useState(monthStart(todayISO()));
  const { summary: s, records, isLoading, error, refetch } = useMonthSummary(emp, month);
  const recMap = new Map(records.map((r) => [r.date, r]));
  const days = eachDay(monthStart(month), monthEnd(month));
  const lead = weekday(days[0]);
  const today = todayISO();

  const cols: Column<(typeof records)[number]>[] = [
    { key: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)} <span className="text-xs text-muted-foreground">{WEEKDAYS[weekday(r.date)].slice(0, 3)}</span></span>, sort: (r) => r.date },
    { key: "in", header: "Check-in", cell: (r) => fmtTime(r.check_in) },
    { key: "out", header: "Check-out", cell: (r) => fmtTime(r.check_out) },
    { key: "work", header: "Worked", cell: (r) => fmtMinutes(r.work_minutes), className: "tabular" },
    { key: "late", header: "Late", cell: (r) => (r.late_minutes ? <span className="text-amber-600">{fmtMinutes(r.late_minutes)}</span> : "—") },
    { key: "ot", header: "Overtime", cell: (r) => (r.overtime_minutes ? fmtMinutes(r.overtime_minutes) : "—") },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
    { key: "src", header: "Source", cell: (r) => <span className="text-xs text-muted-foreground capitalize">{r.source}{r.is_locked && <Lock className="ml-1 inline size-3" aria-label="Locked for payroll" />}</span> },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><ChevronLeft /></Button>
          <Input type="month" className="w-40" value={month.slice(0, 7)} onChange={(e) => e.target.value && setMonth(`${e.target.value}-01`)} />
          <Button variant="outline" size="icon" onClick={() => setMonth(addMonths(month, 1))} disabled={month >= monthStart(today)} aria-label="Next month"><ChevronRight /></Button>
        </div>
        <ModuleLink to={self ? "/me/attendance" : "/attendance"} label={self ? "My attendance" : "Attendance module"} />
      </div>

      {error ? (
        <ErrorState error={error} retry={refetch} />
      ) : isLoading || !s ? (
        <LoadingState />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <MiniStat label="Payable days" value={s.payable_days} />
            <MiniStat label="Present" value={s.present + s.half_days * 0.5} />
            <MiniStat label="Absent / LOP" value={`${s.absent} / ${s.lop_days}`} />
            <MiniStat label="Leave" value={s.paid_leave + s.unpaid_leave} />
            <MiniStat label="Late marks" value={s.late_count} />
            <MiniStat label="Overtime" value={fmtMinutes(s.overtime_minutes)} />
          </div>

          <Section title={fmtMonth(month, true)} description="Day-wise attendance">
            <div className="grid grid-cols-7 gap-1.5 text-center">
              {WEEKDAYS.map((d) => (
                <div key={d} className="pb-1 text-[11px] font-medium text-muted-foreground uppercase">{d.slice(0, 3)}</div>
              ))}
              {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
              {days.map((d) => {
                const st = s.days[d];
                const r = recMap.get(d);
                return (
                  <div
                    key={d}
                    title={`${fmtDate(d, "long")} · ${st.replace(/_/g, " ")}${r?.check_in ? ` · ${fmtTime(r.check_in)}–${fmtTime(r.check_out)}` : ""}`}
                    className={cn("flex aspect-square min-h-11 flex-col items-center justify-center rounded-lg text-xs sm:aspect-auto sm:h-14", DAY_STYLE[st], d === today && "ring-2 ring-brand-blue")}
                  >
                    <span className="font-semibold">{Number(d.slice(8))}</span>
                    <span className="text-[10px] font-medium">{ATTENDANCE_CODES[st] ?? ""}</span>
                  </div>
                );
              })}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              {Object.entries(ATTENDANCE_CODES).map(([k, code]) => (
                <span key={k} className="flex items-center gap-1.5">
                  <span className={cn("rounded px-1 font-semibold", DAY_STYLE[k])}>{code}</span> {k.replace(/_/g, " ")}
                </span>
              ))}
            </div>
          </Section>

          <Section title="Records" contentClassName="p-0">
            <DataTable columns={cols} rows={[...records].reverse()} rowKey={(r) => r.id} dense empty={{ title: "No attendance recorded this month" }} />
          </Section>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Leave                                                               */
/* ------------------------------------------------------------------ */

const YEARS = () => {
  const y = Number(todayISO().slice(0, 4));
  return [y + 1, y, y - 1, y - 2].map((v) => ({ value: String(v), label: String(v) }));
};

export function LeaveTab({ emp, self }: TabProps) {
  const L = useLookups();
  const [year, setYear] = useState(Number(todayISO().slice(0, 4)));
  const balances = useQuery({
    queryKey: ["leave_balances", "list", { employee: emp.id, year }],
    queryFn: () => db.list("leave_balances", { filters: [...byEmp(emp.id), f.eq("year", year)] }),
  });
  const requests = useEmpRows("leave_requests", emp.id, { order: [{ col: "from_date", asc: false }] });
  type LR = NonNullable<typeof requests.data>["rows"][number];
  const cols: Column<LR>[] = [
    { key: "type", header: "Leave type", cell: (r) => <span className="font-medium">{L.leaveType(r.leave_type_id)?.name ?? "—"}</span> },
    { key: "dates", header: "Dates", cell: (r) => (r.from_date === r.to_date ? fmtDate(r.from_date) : `${fmtDate(r.from_date)} – ${fmtDate(r.to_date)}`), sort: (r) => r.from_date },
    { key: "days", header: "Days", cell: (r) => <span className="tabular">{r.days}{r.half_day ? " (half)" : ""}</span>, sort: (r) => r.days },
    { key: "reason", header: "Reason", cell: (r) => <span className="line-clamp-1 max-w-[260px] text-muted-foreground">{r.reason || "—"}</span> },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(LEAVE_STATUSES, r.status)} /> },
    { key: "remarks", header: "Remarks", cell: (r) => <span className="text-xs text-muted-foreground">{r.hr_remarks || r.manager_remarks || "—"}</span> },
    { key: "applied", header: "Applied", cell: (r) => <span className="text-xs text-muted-foreground">{fmtDate(r.created_at)}</span>, sort: (r) => r.created_at },
  ];
  const yearRows = (requests.data?.rows ?? []).filter((r) => r.from_date.startsWith(String(year)) || r.to_date.startsWith(String(year)));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SelectField value={String(year)} onChange={(v) => setYear(Number(v))} options={YEARS()} className="w-32" />
        <ModuleLink to={self ? "/me/leave" : "/leave"} label={self ? "Apply for leave" : "Leave module"} />
      </div>
      {balances.isLoading ? (
        <LoadingState />
      ) : balances.data?.rows.length ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {balances.data.rows.map((b) => {
            const lt = L.leaveType(b.leave_type_id);
            const total = b.allocated + b.carried_forward;
            return (
              <div key={b.id} className="rounded-xl border bg-card p-4 shadow-xs">
                <div className="flex items-center gap-2">
                  <span className="size-2.5 rounded-full" style={{ background: lt?.color ?? "var(--brand-blue)" }} />
                  <p className="truncate text-sm font-medium">{lt?.name ?? "Leave"}</p>
                </div>
                <p className="mt-2 text-2xl font-semibold tabular">{total - b.used}</p>
                <p className="text-xs text-muted-foreground">available of {total}{b.carried_forward ? ` (incl. ${b.carried_forward} carried)` : ""} · {b.used} used</p>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState icon={CalendarDays} title={`No leave balances for ${year}`} description="Balances are allocated at joining and at the start of each year (Leave → Allocate)." />
      )}
      <ElCard employeeId={emp.id} year={year} />
      <Section title="Leave history" contentClassName="p-0">
        <DataTable columns={cols} rows={yearRows} rowKey={(r) => r.id} loading={requests.isLoading} error={requests.error} dense empty={{ title: `No leave requests in ${year}` }} />
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Payroll & payslips                                                  */
/* ------------------------------------------------------------------ */

export function PayrollTab({ emp, self }: TabProps) {
  const { canSeeSalary } = useAuth();
  const { company } = useActor();
  const L = useLookups();
  const allowed = canSeeSalary || self;
  const structures = useEmpRows("salary_structures", emp.id, { order: [{ col: "effective_from", asc: false }], enabled: allowed });
  const slips = useEmpRows("payslips", emp.id, { order: [{ col: "month", asc: false }], enabled: allowed });
  const fin = useEmpRows("employee_financials", emp.id, { enabled: allowed });
  if (!allowed) return <Restricted what="Salary information" />;

  const current = structures.data?.rows.find((s) => s.is_current) ?? structures.data?.rows[0];
  type Slip = NonNullable<typeof slips.data>["rows"][number];
  const slipCols: Column<Slip>[] = [
    { key: "month", header: "Month", cell: (r) => <span className="font-medium">{fmtMonth(r.month, true)}</span>, sort: (r) => r.month },
    { key: "days", header: "Payable / LOP", cell: (r) => <span className="tabular">{r.payable_days} / {r.lop_days}</span> },
    { key: "gross", header: "Gross", cell: (r) => <span className="tabular">{fmtMoney(r.gross_earnings)}</span>, sort: (r) => r.gross_earnings },
    { key: "ded", header: "Deductions", cell: (r) => <span className="tabular">{fmtMoney(r.total_deductions)}</span> },
    { key: "net", header: "Net pay", cell: (r) => <span className="font-semibold tabular">{fmtMoney(r.net_pay)}</span>, sort: (r) => r.net_pay },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
    {
      key: "dl",
      header: "",
      cell: (r) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            downloadPayslip({
              company,
              employee: emp,
              financials: fin.data?.rows[0] ?? null,
              payslip: r,
              department: L.dept(emp.department_id),
              designation: L.desig(emp.designation_id),
              branch: L.branch(emp.branch_id),
            })
          }
        >
          <Download /> PDF
        </Button>
      ),
    },
  ];
  const histCols: Column<SalaryStructure>[] = [
    { key: "eff", header: "Effective from", cell: (r) => fmtDate(r.effective_from, "long"), sort: (r) => r.effective_from },
    { key: "ctc", header: "CTC (annual)", cell: (r) => <span className="tabular">{fmtMoney(r.ctc_annual)}</span> },
    { key: "gross", header: "Gross / month", cell: (r) => <span className="tabular">{fmtMoney(r.gross_monthly)}</span> },
    { key: "net", header: "Net / month", cell: (r) => <span className="tabular">{fmtMoney(r.net_monthly)}</span> },
    { key: "rem", header: "Remarks", cell: (r) => <span className="text-xs text-muted-foreground">{r.remarks || "—"}</span> },
    { key: "cur", header: "", cell: (r) => (r.is_current ? <StatusBadge status="active" label="Current" /> : null) },
  ];

  return (
    <div className="space-y-6">
      {structures.isLoading ? (
        <LoadingState />
      ) : current ? (
        <div className="grid gap-6 lg:grid-cols-3">
          <Section title="Current salary structure" description={`Effective ${fmtDate(current.effective_from, "long")}`} className="lg:col-span-2">
            <div className="grid gap-6 sm:grid-cols-2">
              <PayList
                title="Earnings (monthly)"
                lines={[
                  ["Basic (+VDA)", current.basic],
                  ["HRA", current.hra],
                  ["Conveyance", current.conveyance],
                  ["Special allowance", current.special_allowance],
                  ["Other allowances", current.other_allowances],
                ]}
                total={["Gross salary", current.gross_monthly]}
              />
              <PayList
                title="Deductions (monthly)"
                lines={[
                  ["Provident fund", current.pf_employee],
                  ["ESI", current.esi_employee],
                  ["Professional tax", current.professional_tax],
                  ["TDS", current.tds],
                ]}
                total={["Total deductions", current.pf_employee + current.esi_employee + current.professional_tax + current.tds]}
              />
            </div>
          </Section>
          <div className="space-y-3">
            <div className="rounded-xl bg-gradient-to-br from-[#172554] to-[#2563eb] p-5 text-white shadow-lg shadow-blue-900/20">
              <p className="text-xs text-blue-100 uppercase">Net take-home / month</p>
              <p className="mt-1 text-3xl font-semibold tabular">{fmtMoney(current.net_monthly)}</p>
              <p className="mt-3 text-xs text-blue-100">Annual CTC {fmtMoney(current.ctc_annual)}</p>
            </div>
            <MiniStat label="Employer PF + ESI / month" value={fmtMoney(current.employer_pf + current.employer_esi)} />
            <MiniStat label="Statutory" value={[current.pf_applicable && "PF", current.esi_applicable && "ESI", current.pt_applicable && "PT"].filter(Boolean).join(" · ") || "None"} />
          </div>
        </div>
      ) : (
        <EmptyState icon={Wallet} title="No salary structure" description={self ? "Your salary structure hasn't been set up yet. Contact HR." : "Add a salary structure from Edit → Salary."} />
      )}

      <Section title="Payslips" description={self ? "Payslips appear here once payroll is approved." : undefined} contentClassName="p-0">
        <DataTable columns={slipCols} rows={slips.data?.rows ?? []} rowKey={(r) => r.id} loading={slips.isLoading} error={slips.error} dense empty={{ title: "No payslips yet", icon: Receipt }} />
      </Section>

      {(structures.data?.rows.length ?? 0) > 0 && (
        <Section title="Salary history" contentClassName="p-0">
          <DataTable columns={histCols} rows={structures.data!.rows} rowKey={(r) => r.id} dense />
        </Section>
      )}
    </div>
  );
}

function PayList({ title, lines, total }: { title: string; lines: [string, number][]; total: [string, number] }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold text-muted-foreground uppercase">{title}</p>
      <dl className="space-y-1.5 text-sm">
        {lines.map(([l, v]) => (
          <div key={l} className="flex justify-between">
            <dt className="text-muted-foreground">{l}</dt>
            <dd className="tabular">{fmtMoney(v)}</dd>
          </div>
        ))}
        <div className="flex justify-between border-t pt-2 font-semibold">
          <dt>{total[0]}</dt>
          <dd className="tabular">{fmtMoney(total[1])}</dd>
        </div>
      </dl>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

const KEY_DOCS: DocumentCategory[] = ["aadhaar", "pan", "photo", "address_proof", "bank_proof", "education"];

export function DocumentsTab({ emp, self }: TabProps) {
  const actor = useActor();
  const { can } = useAuth();
  const confirm = useConfirm();
  const docs = useEmpRows("documents", emp.id, { order: [{ col: "created_at", asc: false }] });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ category: DocumentCategory | ""; title: string; file: File | null }>({ category: "", title: "", file: null });
  const upload = useAction(() => uploadDocument(actor, emp.id, { category: form.category as DocumentCategory, title: form.title || labelOf(DOCUMENT_CATEGORIES, form.category), file: form.file! }), {
    success: "Document uploaded",
    onSuccess: () => {
      setOpen(false);
      setForm({ category: "", title: "", file: null });
    },
  });
  const verify = useAction((v: { id: string; verified: boolean }) => verifyDocument(actor, v.id, v.verified), { success: (_, v) => (v.verified ? "Marked as verified" : "Verification removed") });
  const remove = useAction((v: { id: string; path: string }) => deleteDocument(v.id, v.path), { success: "Document deleted" });
  const canUpload = self || can("documents", "add");
  const canVerify = !self && (can("documents", "approve") || can("documents", "edit"));
  const have = new Set((docs.data?.rows ?? []).map((d) => d.category));
  type Doc = NonNullable<typeof docs.data>["rows"][number];

  const cols: Column<Doc>[] = [
    {
      key: "title",
      header: "Document",
      cell: (d) => (
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-brand-blue"><FileText className="size-4" /></span>
          <div className="min-w-0">
            <p className="truncate font-medium">{d.title}</p>
            <p className="truncate text-xs text-muted-foreground">{labelOf(DOCUMENT_CATEGORIES, d.category)} · {d.file_name} · {fmtBytes(d.size_bytes)}</p>
          </div>
        </div>
      ),
      sort: (d) => d.title,
    },
    { key: "uploaded", header: "Uploaded", cell: (d) => <span className="text-xs text-muted-foreground">{fmtDate(d.created_at)}</span>, sort: (d) => d.created_at },
    { key: "status", header: "Verification", cell: (d) => <StatusBadge status={d.verified ? "verified" : "pending"} label={d.verified ? "Verified" : "Pending"} /> },
    {
      key: "actions",
      header: "",
      className: "text-right",
      cell: (d) => (
        <div className="flex justify-end gap-1">
          <Button size="icon" variant="ghost" aria-label="View" onClick={() => openFile("documents", d.file_path).catch((e) => toast.error(e.message))}><Eye /></Button>
          <Button size="icon" variant="ghost" aria-label="Download" onClick={() => downloadFile("documents", d.file_path, d.file_name).catch((e) => toast.error(e.message))}><Download /></Button>
          {canVerify && (
            <Button size="icon" variant="ghost" aria-label={d.verified ? "Remove verification" : "Verify"} onClick={() => verify.mutate({ id: d.id, verified: !d.verified })}>
              {d.verified ? <XCircle className="text-muted-foreground" /> : <ShieldCheck className="text-emerald-600" />}
            </Button>
          )}
          {(can("documents", "delete") || (self && !d.verified)) && (
            <Button
              size="icon"
              variant="ghost"
              aria-label="Delete"
              onClick={async () => {
                if (await confirm({ title: "Delete document?", description: `"${d.title}" will be permanently removed.`, destructive: true, confirmText: "Delete" })) remove.mutate({ id: d.id, path: d.file_path });
              }}
            >
              <Trash2 className="text-destructive" />
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {KEY_DOCS.map((k) => (
          <span key={k} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", have.has(k) ? "border-emerald-500/30 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300" : "text-muted-foreground")}>
            {have.has(k) ? <CheckCircle2 className="size-3.5" /> : <CircleDashed className="size-3.5" />}
            {labelOf(DOCUMENT_CATEGORIES, k)}
          </span>
        ))}
        <div className="ml-auto">
          {canUpload && (
            <Button size="sm" onClick={() => setOpen(true)}>
              <Upload /> Upload document
            </Button>
          )}
        </div>
      </div>
      <Section contentClassName="p-0">
        <DataTable columns={cols} rows={docs.data?.rows ?? []} rowKey={(d) => d.id} loading={docs.isLoading} error={docs.error} empty={{ title: "No documents uploaded", icon: FileText }} />
      </Section>

      <Dialog open={open} onOpenChange={(o) => !upload.isPending && setOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Upload document</DialogTitle>
            <DialogDescription>Stored privately and linked to {emp.full_name} ({emp.employee_code}).</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Field label="Document type" required>
              <SelectField value={form.category} onChange={(v) => setForm({ ...form, category: v as DocumentCategory })} options={DOCUMENT_CATEGORIES} placeholder="Select type" />
            </Field>
            <Field label="Title" hint="Optional — defaults to the document type">
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </Field>
            <Field label="File" required>
              <FileInput value={form.file} accept="image/*,.pdf,.doc,.docx" onChange={(v) => setForm({ ...form, file: Array.isArray(v) ? v[0] ?? null : v })} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!form.category || !form.file || upload.isPending} onClick={() => upload.mutate(undefined)}>
              <Upload /> Upload
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Performance                                                         */
/* ------------------------------------------------------------------ */

function Stars({ value }: { value: number | null }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={cn("size-3.5", i <= Math.round(value) ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30")} />
      ))}
      <span className="ml-1 text-xs font-medium tabular">{value.toFixed(1)}</span>
    </span>
  );
}

export function PerformanceTab({ emp, self }: TabProps) {
  const L = useLookups();
  const reviews = useEmpRows("performance", emp.id, { order: [{ col: "period_end", asc: false }] });
  if (reviews.isLoading) return <LoadingState />;
  if (reviews.error) return <ErrorState error={reviews.error} retry={reviews.refetch} />;
  const rows = reviews.data?.rows ?? [];
  const done = rows.filter((r) => r.final_rating != null);
  const avg = done.length ? done.reduce((a, r) => a + (r.final_rating ?? 0), 0) / done.length : null;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-3">
          <MiniStat label="Reviews" value={rows.length} />
          <MiniStat label="Average rating" value={avg != null ? <Stars value={avg} /> : "—"} />
        </div>
        <ModuleLink to={self ? "/me/performance" : "/performance"} label={self ? "My reviews" : "Performance module"} />
      </div>
      {rows.length ? (
        rows.map((r) => (
          <Section
            key={r.id}
            title={
              <span className="flex items-center gap-2">
                {r.cycle} <StatusBadge status={r.status} label={labelOf(PERFORMANCE_STATUSES, r.status)} />
              </span>
            }
            description={`${fmtDate(r.period_start)} – ${fmtDate(r.period_end)} · Reviewer: ${L.empName(r.reviewer_id)}`}
            actions={<Stars value={r.final_rating} />}
          >
            {r.goals.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="pb-2 font-medium">Goal / KRA</th>
                      <th className="pb-2 font-medium">Weight</th>
                      <th className="pb-2 font-medium">Self</th>
                      <th className="pb-2 font-medium">Manager</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.goals.map((g, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-2 pr-3">{g.title}{g.comment && <p className="text-xs text-muted-foreground">{g.comment}</p>}</td>
                        <td className="py-2 tabular">{g.weight}%</td>
                        <td className="py-2"><Stars value={g.self_rating} /></td>
                        <td className="py-2"><Stars value={g.manager_rating} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No goals defined.</p>
            )}
            {(r.strengths || r.improvements) && (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {r.strengths && <div><p className="text-xs font-medium text-muted-foreground">Strengths</p><p className="text-sm">{r.strengths}</p></div>}
                {r.improvements && <div><p className="text-xs font-medium text-muted-foreground">Areas to improve</p><p className="text-sm">{r.improvements}</p></div>}
              </div>
            )}
          </Section>
        ))
      ) : (
        <EmptyState icon={Star} title="No performance reviews yet" />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Tasks                                                               */
/* ------------------------------------------------------------------ */

export function TasksTab({ emp, self }: TabProps) {
  const actor = useActor();
  const { can } = useAuth();
  const L = useLookups();
  const tasks = useEmpRows("tasks", emp.id, { order: [{ col: "created_at", asc: false }] });
  const [open, setOpen] = useState(false);
  const add = useAction((v: Record<string, unknown>) => saveTask(actor, { ...v, employee_id: emp.id, status: "todo" }), { success: "Task assigned" });
  const today = todayISO();
  type T = NonNullable<typeof tasks.data>["rows"][number];
  const cols: Column<T>[] = [
    { key: "title", header: "Task", cell: (t) => <div><p className="font-medium">{t.title}</p>{t.description && <p className="line-clamp-1 text-xs text-muted-foreground">{t.description}</p>}</div>, sort: (t) => t.title },
    { key: "priority", header: "Priority", cell: (t) => <StatusBadge status={t.priority} label={labelOf(PRIORITIES, t.priority)} dot={false} /> },
    {
      key: "due",
      header: "Due",
      cell: (t) => <span className={cn("whitespace-nowrap", t.due_date && t.due_date < today && !["done", "cancelled"].includes(t.status) && "font-medium text-red-600")}>{fmtDate(t.due_date)}</span>,
      sort: (t) => t.due_date,
    },
    { key: "status", header: "Status", cell: (t) => <StatusBadge status={t.status} label={labelOf(TASK_STATUSES, t.status)} /> },
    { key: "by", header: "Assigned by", cell: (t) => <span className="text-xs text-muted-foreground">{L.empByUser(t.assigned_by)?.full_name ?? "—"}</span> },
  ];
  const rows = tasks.data?.rows ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <MiniStat label="Open" value={rows.filter((t) => ["todo", "in_progress", "review"].includes(t.status)).length} />
        <MiniStat label="Overdue" value={rows.filter((t) => t.due_date && t.due_date < today && !["done", "cancelled"].includes(t.status)).length} />
        <MiniStat label="Completed" value={rows.filter((t) => t.status === "done").length} />
        <div className="ml-auto flex gap-2">
          {!self && can("tasks", "add") && emp.status !== "resigned" && (
            <Button size="sm" onClick={() => setOpen(true)}>
              <Plus /> Assign task
            </Button>
          )}
          <ModuleLink to={self ? "/me/tasks" : "/tasks"} label={self ? "My tasks" : "Task board"} />
        </div>
      </div>
      <Section contentClassName="p-0">
        <DataTable columns={cols} rows={rows} rowKey={(t) => t.id} loading={tasks.isLoading} error={tasks.error} dense empty={{ title: "No tasks", icon: ClipboardList }} />
      </Section>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={`Assign task to ${emp.full_name}`}
        initial={{ priority: "medium", due_date: "" }}
        fields={[
          { name: "title", label: "Title", type: "text", required: true, span: 2 },
          { name: "description", label: "Description", type: "textarea", span: 2 },
          { name: "priority", label: "Priority", type: "select", options: PRIORITIES, required: true },
          { name: "due_date", label: "Due date", type: "date" },
        ]}
        onSubmit={(v) => add.mutateAsync(v)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Expenses                                                            */
/* ------------------------------------------------------------------ */

export function ExpensesTab({ emp, self }: TabProps) {
  const exps = useEmpRows("expenses", emp.id, { order: [{ col: "expense_date", asc: false }] });
  const rows = exps.data?.rows ?? [];
  const sum = (st: string[]) => rows.filter((r) => st.includes(r.status)).reduce((a, r) => a + Number(r.amount), 0);
  type X = (typeof rows)[number];
  const cols: Column<X>[] = [
    { key: "title", header: "Claim", cell: (x) => <div><p className="font-medium">{x.title}</p><p className="text-xs text-muted-foreground">{labelOf(EXPENSE_CATEGORIES, x.category)}</p></div>, sort: (x) => x.title },
    { key: "date", header: "Date", cell: (x) => fmtDate(x.expense_date), sort: (x) => x.expense_date },
    { key: "amount", header: "Amount", cell: (x) => <span className="font-medium tabular">{fmtMoney(x.amount)}</span>, sort: (x) => x.amount },
    { key: "status", header: "Status", cell: (x) => <StatusBadge status={x.status} /> },
    { key: "remarks", header: "Remarks", cell: (x) => <span className="text-xs text-muted-foreground">{x.remarks || "—"}</span> },
    {
      key: "receipt",
      header: "",
      cell: (x) =>
        x.receipt_path ? (
          <Button size="sm" variant="ghost" onClick={() => openFile("documents", x.receipt_path!).catch((e) => toast.error(e.message))}>
            <Receipt /> Receipt
          </Button>
        ) : null,
    },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <MiniStat label="Pending" value={fmtMoney(sum(["pending"]))} />
        <MiniStat label="Approved" value={fmtMoney(sum(["approved"]))} />
        <MiniStat label="Reimbursed" value={fmtMoney(sum(["reimbursed"]))} />
        <div className="ml-auto">
          <ModuleLink to={self ? "/me/expenses" : "/expenses"} label={self ? "Submit a claim" : "Expense module"} />
        </div>
      </div>
      <Section contentClassName="p-0">
        <DataTable columns={cols} rows={rows} rowKey={(x) => x.id} loading={exps.isLoading} error={exps.error} dense empty={{ title: "No expense claims", icon: Receipt }} />
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Assets                                                              */
/* ------------------------------------------------------------------ */

export function AssetsTab({ emp, self }: TabProps) {
  const { can } = useAuth();
  const assets = useEmpRows("assets", emp.id, { order: [{ col: "assigned_date", asc: false }] });
  type A = NonNullable<typeof assets.data>["rows"][number];
  const cols: Column<A>[] = [
    {
      key: "name",
      header: "Asset",
      cell: (a) => (
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-lg bg-secondary text-brand-blue"><Laptop className="size-4" /></span>
          <div>
            <p className="font-medium">{a.name}</p>
            <p className="font-mono text-xs text-muted-foreground">{a.asset_code}</p>
          </div>
        </div>
      ),
      sort: (a) => a.name,
    },
    { key: "cat", header: "Category", cell: (a) => labelOf(ASSET_CATEGORIES, a.category) },
    { key: "model", header: "Brand / model", cell: (a) => [a.brand, a.model].filter(Boolean).join(" ") || "—" },
    { key: "serial", header: "Serial no.", cell: (a) => <span className="font-mono text-xs">{a.serial_number || "—"}</span> },
    { key: "date", header: "Assigned on", cell: (a) => fmtDate(a.assigned_date), sort: (a) => a.assigned_date },
    { key: "cond", header: "Condition", cell: (a) => <span className="capitalize">{a.condition}</span> },
  ];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Company assets currently held by {self ? "you" : emp.full_name}. All must be returned before exit clearance.</p>
        {!self && can("assets", "view") && <ModuleLink to="/assets" label="Asset register" />}
      </div>
      <Section contentClassName="p-0">
        <DataTable columns={cols} rows={assets.data?.rows ?? []} rowKey={(a) => a.id} loading={assets.isLoading} error={assets.error} empty={{ title: "No assets assigned", icon: Laptop }} />
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity history                                                    */
/* ------------------------------------------------------------------ */

const KIND_STYLE: Record<ActivityKind, { icon: typeof User; cls: string; label: string }> = {
  employee: { icon: User, cls: "bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-300", label: "Profile" },
  attendance: { icon: CalendarCheck, cls: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300", label: "Attendance" },
  leave: { icon: CalendarDays, cls: "bg-violet-50 text-violet-600 dark:bg-violet-500/10 dark:text-violet-300", label: "Leave" },
  payroll: { icon: IndianRupee, cls: "bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300", label: "Payroll" },
  document: { icon: FileText, cls: "bg-sky-50 text-sky-600 dark:bg-sky-500/10 dark:text-sky-300", label: "Documents" },
  performance: { icon: Star, cls: "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-300", label: "Performance" },
  task: { icon: ClipboardList, cls: "bg-cyan-50 text-cyan-600 dark:bg-cyan-500/10 dark:text-cyan-300", label: "Tasks" },
  expense: { icon: Receipt, cls: "bg-orange-50 text-orange-600 dark:bg-orange-500/10 dark:text-orange-300", label: "Expenses" },
  asset: { icon: Laptop, cls: "bg-slate-100 text-slate-600 dark:bg-slate-500/10 dark:text-slate-300", label: "Assets" },
  helpdesk: { icon: Users, cls: "bg-pink-50 text-pink-600 dark:bg-pink-500/10 dark:text-pink-300", label: "Helpdesk" },
  exit: { icon: LogOut, cls: "bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-300", label: "Exit" },
  security: { icon: KeyRound, cls: "bg-slate-100 text-slate-600 dark:bg-slate-500/10 dark:text-slate-300", label: "Access" },
  settings: { icon: ActivityIcon, cls: "bg-slate-100 text-slate-600 dark:bg-slate-500/10 dark:text-slate-300", label: "Other" },
};

export function Timeline({ logs, compact }: { logs: AuditLog[]; compact?: boolean }) {
  if (!logs.length) return <p className="py-6 text-center text-sm text-muted-foreground">No activity recorded yet.</p>;
  return (
    <ol className="relative space-y-5 before:absolute before:top-2 before:bottom-2 before:left-[17px] before:w-px before:bg-border">
      {logs.map((l) => {
        const a = describeAudit(l);
        const k = KIND_STYLE[a.kind];
        return (
          <li key={l.id} className="relative flex gap-3">
            <span className={cn("relative z-10 flex size-9 shrink-0 items-center justify-center rounded-full ring-4 ring-card", k.cls)}>
              <k.icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="text-sm font-medium">{a.title}</p>
              {a.detail && <p className={cn("text-sm text-muted-foreground", compact && "line-clamp-1")}>{a.detail}</p>}
              <p className="mt-0.5 text-xs text-muted-foreground" title={fmtDateTime(l.created_at)}>
                {l.actor_name ?? "System"} · {timeAgo(l.created_at)}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function ActivityTab({ emp }: TabProps) {
  const [limit, setLimit] = useState(50);
  const [kind, setKind] = useState<ActivityKind | "all">("all");
  const logs = useQuery({
    queryKey: ["audit_logs", "list", { employee: emp.id, limit }],
    queryFn: () => db.list("audit_logs", { filters: byEmp(emp.id), order: [{ col: "created_at", asc: false }], range: [0, limit - 1] }),
    placeholderData: (p) => p,
  });
  const rows = (logs.data?.rows ?? []).filter((l) => kind === "all" || describeAudit(l).kind === kind);
  const kinds = Array.from(new Set((logs.data?.rows ?? []).map((l) => describeAudit(l).kind)));
  return (
    <Section
      title="Activity history"
      description="Every change to this employee across all modules, newest first."
      actions={
        <div className="flex flex-wrap gap-1">
          {(["all", ...kinds] as const).map((k) => (
            <Button key={k} size="sm" variant={kind === k ? "secondary" : "ghost"} className="h-7 text-xs" onClick={() => setKind(k)}>
              {k === "all" ? "All" : KIND_STYLE[k].label}
            </Button>
          ))}
        </div>
      }
    >
      {logs.isLoading ? <LoadingState /> : logs.error ? <ErrorState error={logs.error} retry={logs.refetch} /> : <Timeline logs={rows} />}
      {(logs.data?.count ?? 0) > limit && (
        <div className="mt-6 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)} disabled={logs.isFetching}>
            Load older activity
          </Button>
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Exit details                                                        */
/* ------------------------------------------------------------------ */

const EXIT_FLOW: ExitRequest["status"][] = ["submitted", "manager_approved", "hr_approved", "notice_period", "clearance", "settlement", "completed"];

export function ExitTab({ emp, self }: TabProps) {
  const { canSeeSalary, can } = useAuth();
  const L: Lookups = useLookups();
  const reqs = useEmpRows("exit_requests", emp.id, { order: [{ col: "created_at", asc: false }] });
  if (reqs.isLoading) return <LoadingState />;
  if (reqs.error) return <ErrorState error={reqs.error} retry={reqs.refetch} />;
  const rows = reqs.data?.rows ?? [];
  const x = rows.find((r) => !["rejected", "withdrawn", "cancelled"].includes(r.status)) ?? rows[0];
  const isActive = ACTIVE.includes(emp.status);

  if (!x) {
    return (
      <EmptyState
        icon={LogOut}
        title="No exit initiated"
        description={isActive ? `${self ? "You are" : `${emp.full_name} is`} currently ${emp.status.replace(/_/g, " ")}.` : emp.date_of_exit ? `Exited on ${fmtDate(emp.date_of_exit, "long")}${emp.exit_reason ? ` — ${emp.exit_reason}` : ""}.` : undefined}
        action={
          isActive && (self ? <ModuleLink to="/me/exit" label="Submit resignation" /> : can("exit", "add") ? <ModuleLink to="/exit" label="Initiate exit" /> : null)
        }
      />
    );
  }

  const step = EXIT_FLOW.indexOf(x.status);
  const closed = ["rejected", "withdrawn", "cancelled"].includes(x.status);
  return (
    <div className="space-y-6">
      <Section
        title={
          <span className="flex items-center gap-2">
            {labelOf(EXIT_TYPES, x.exit_type)} <StatusBadge status={x.status} label={labelOf(EXIT_STATUSES, x.status)} />
          </span>
        }
        actions={<ModuleLink to={self ? "/me/exit" : "/exit"} label={self ? "My exit request" : "Exit module"} />}
      >
        {!closed && (
          <ol className="mb-6 grid grid-cols-7 gap-1">
            {EXIT_FLOW.map((s, i) => (
              <li key={s} className="flex flex-col items-center gap-1.5 text-center">
                <span className={cn("h-1.5 w-full rounded-full", i <= step ? "bg-brand-blue" : "bg-muted")} />
                <span className={cn("text-[10px] leading-tight sm:text-xs", i <= step ? "font-medium text-foreground" : "text-muted-foreground")}>{labelOf(EXIT_STATUSES, s)}</span>
              </li>
            ))}
          </ol>
        )}
        <InfoGrid
          cols={4}
          items={[
            { label: "Resignation / notice date", value: fmtDate(x.resignation_date, "long") },
            { label: "Notice period", value: `${x.notice_period_days} days` },
            { label: "Requested last day", value: fmtDate(x.requested_last_day, "long") },
            { label: "Last working day", value: fmtDate(x.last_working_day, "long") },
            { label: "Manager approval", value: x.manager_approved_at ? fmtDateTime(x.manager_approved_at) : null },
            { label: "HR approval", value: x.hr_approved_at ? `${fmtDateTime(x.hr_approved_at)} · ${L.empByUser(x.hr_approved_by)?.full_name ?? ""}` : null },
            { label: "Completed on", value: x.completed_at ? fmtDateTime(x.completed_at) : null },
            { label: "Remarks", value: x.remarks },
            { label: "Reason", value: x.reason, full: true },
          ]}
        />
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Clearance checklist">
          <ul className="space-y-2.5">
            {(x.checklist.length ? x.checklist : EXIT_CHECKLIST.map((c) => ({ ...c, done: false, by: null, at: null, note: null }))).map((c) => (
              <li key={c.key} className="flex items-start gap-2.5 text-sm">
                {c.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                <div>
                  <p className={cn(!c.done && "text-muted-foreground")}>{c.label}</p>
                  {c.done && c.at && <p className="text-xs text-muted-foreground">{c.by ? `${c.by} · ` : ""}{fmtDate(c.at)}{c.note ? ` · ${c.note}` : ""}</p>}
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Full & final settlement">
          {!(canSeeSalary || self) ? (
            <Restricted what="Settlement" />
          ) : x.settlement ? (
            <dl className="space-y-1.5 text-sm">
              {(
                [
                  ["Pending salary", x.settlement.pending_salary, 1],
                  ["Leave encashment", x.settlement.leave_encashment, 1],
                  ["Gratuity", x.settlement.gratuity, 1],
                  ["Bonus", x.settlement.bonus, 1],
                  ["Other earnings", x.settlement.other_earnings, 1],
                  ["Notice period recovery", x.settlement.notice_recovery, -1],
                  ["Other deductions", x.settlement.other_deductions, -1],
                ] as const
              ).map(([l, v, sign]) => (
                <div key={l} className="flex justify-between">
                  <dt className="text-muted-foreground">{l}</dt>
                  <dd className={cn("tabular", sign < 0 && v > 0 && "text-red-600")}>{sign < 0 && v > 0 ? "− " : ""}{fmtMoney(v)}</dd>
                </div>
              ))}
              <div className="flex justify-between border-t pt-2 font-semibold">
                <dt>Net payable</dt>
                <dd className="tabular">{fmtMoney(x.settlement.net_payable)}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">Settlement not prepared yet.</p>
          )}
        </Section>
      </div>

      {x.exit_interview && (
        <Section title="Exit interview">
          <p className="text-sm whitespace-pre-line">{x.exit_interview}</p>
        </Section>
      )}

      {rows.length > 1 && (
        <Section title="Earlier requests">
          <ul className="space-y-2 text-sm">
            {rows
              .filter((r) => r.id !== x.id)
              .map((r) => (
                <li key={r.id} className="flex items-center justify-between">
                  <span>{labelOf(EXIT_TYPES, r.exit_type)} · {fmtDate(r.resignation_date)}</span>
                  <StatusBadge status={r.status} label={labelOf(EXIT_STATUSES, r.status)} />
                </li>
              ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

