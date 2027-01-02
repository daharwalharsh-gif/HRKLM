import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BarChart3, Fingerprint, CalendarCheck2, CalendarDays, PartyPopper, CheckCheck, ClipboardList, Clock, Download, FileUp, Lock, Pencil, Save, Trash2, Upload, UserCheck, UserMinus, UserX, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, FileInput, FormDialog, SearchInput, SelectField } from "@/components/common/form";
import { BOUNDED_PRESETS, PeriodFilter, periodFor, type Period } from "@/components/common/period-filter";
import { ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { Attendance, AttendanceStatus, Employee } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { MISSED_PUNCH_LABEL, missedPunch, summarizeMonth, weeklyOffsFor, type MonthSummary } from "@/lib/attendance";
import { ATTENDANCE_CODES, ATTENDANCE_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel, readExcel } from "@/lib/excel";
import { addDays, eachDay, fmtDate, fmtDateTime, fmtMinutes, fmtMonth, monthEnd, parseISODate, todayISO, weekday } from "@/lib/format";
import { formatEmployeeCode, parseDate } from "@/lib/import-map";
import { exportTablePdf } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { deleteAttendance, markAttendance, type MarkRow } from "@/services/attendance";
import { AttendanceReports } from "./attendance-reports";
import { HolidayCalendar } from "./holiday-calendar";
import { CELL_STYLE, timeOf } from "./shared";

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

export { CELL_STYLE, timeOf };

const STATUS_OPTIONS = ATTENDANCE_STATUSES.map((o) => ({ value: o.value, label: `${ATTENDANCE_CODES[o.value]} · ${o.label}` }));

const isEmployedOn = (e: Employee, date: string) => e.date_of_joining <= date && (!e.date_of_exit || e.date_of_exit >= date) && e.status !== "inactive";

function useEmployees() {
  return useRows("employees", { order: [{ col: "full_name" }] });
}

function useOffsFor() {
  const L = useLookups();
  const { company } = useAuth();
  return (e: Pick<Employee, "shift_id">) => (company ? weeklyOffsFor(L.shift(e.shift_id), company.settings) : [0]);
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function AttendancePage() {
  const { can } = useAuth();
  const canEdit = can("attendance", "add") || can("attendance", "edit");
  const [tab, setTab] = useState("daily");
  return (
    <div>
      <PageHeader
        icon={CalendarCheck2}
        title="Attendance Management"
        description="Daily register, monthly summary, daily & weekly reports, imports and raw records — locked months feed payroll."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OnTimeSyncStatus />
            <Button variant="outline" onClick={() => setTab("holidays")}>
              <PartyPopper /> Holiday calendar
            </Button>
          </div>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-2 flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit">
          <TabsTrigger value="daily"><ClipboardList /> Daily register</TabsTrigger>
          <TabsTrigger value="monthly"><CalendarDays /> Monthly register</TabsTrigger>
          <TabsTrigger value="reports"><BarChart3 /> Reports</TabsTrigger>
          {canEdit && <TabsTrigger value="import"><Upload /> Import</TabsTrigger>}
          <TabsTrigger value="records"><Clock /> Records</TabsTrigger>
          <TabsTrigger value="holidays"><PartyPopper /> Holiday calendar</TabsTrigger>
        </TabsList>
        <TabsContent value="daily"><DailyRegister canEdit={canEdit} /></TabsContent>
        <TabsContent value="monthly"><MonthlyRegister canEdit={canEdit} /></TabsContent>
        <TabsContent value="reports"><AttendanceReports /></TabsContent>
        {canEdit && <TabsContent value="import"><ImportAttendance onDone={() => setTab("records")} /></TabsContent>}
        <TabsContent value="records"><Records canEdit={canEdit} canDelete={can("attendance", "delete")} /></TabsContent>
        <TabsContent value="holidays"><HolidayCalendar /></TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * The OnTime sync (tools/ontime-sync, on the office laptop) writes "biometric" attendance every
 * night from the OnTime backup: show how far it has got, amber when it has stopped.
 */
function OnTimeSyncStatus() {
  const biometric = [f.eq("source", "biometric")];
  const lastDay = useRows("attendance", { filters: biometric, order: [{ col: "date", asc: false }], limit: 1 });
  const lastRun = useRows("attendance", { filters: biometric, order: [{ col: "updated_at", asc: false }], limit: 1 });
  const day = lastDay.rows[0];
  if (!day) return null;
  const synced = lastRun.rows[0]?.updated_at ?? day.updated_at;
  const stale = day.date < addDays(todayISO(), -3);
  return (
    <span
      title={`Attendance comes from the OnTime biometric software every night (backup at 8 PM). ${stale ? "No new data for a few days: check that the OnTime laptop is on and its backup reaches Google Drive." : ""}`}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs",
        stale ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300" : "text-muted-foreground",
      )}
    >
      <Fingerprint className="size-3.5" /> OnTime: data till {fmtDate(day.date)}
      {synced && <> · synced {fmtDateTime(synced)}</>}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Daily register                                                      */
/* ------------------------------------------------------------------ */

interface Draft {
  status: AttendanceStatus | "";
  in: string;
  out: string;
  remarks: string;
}

function DailyRegister({ canEdit }: { canEdit: boolean }) {
  const { company } = useAuth();
  const L = useLookups();
  const offsFor = useOffsFor();
  const [date, setDate] = useState(todayISO());
  const [dept, setDept] = useState("");
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [onlyMissed, setOnlyMissed] = useState(false);

  const emps = useEmployees();
  const att = useRows("attendance", { filters: [f.eq("date", date)] });
  useEffect(() => setDrafts({}), [date]);

  const recordBy = useMemo(() => new Map(att.rows.map((r) => [r.employee_id, r])), [att.rows]);
  const isHoliday = L.holidaySet.has(date);
  const holidayName = L.holidays.find((h) => h.date === date)?.name;

  const employees = useMemo(() => {
    const t = search.trim().toLowerCase();
    return emps.rows
      .filter((e) => isEmployedOn(e, date))
      .filter((e) => (!dept || e.department_id === dept) && (!branch || e.branch_id === branch))
      .filter((e) => !t || e.full_name.toLowerCase().includes(t) || e.employee_code.toLowerCase().includes(t))
      .filter((e) => {
        if (!onlyMissed) return true;
        const r = recordBy.get(e.id);
        return !!r && !!missedPunch(r, todayISO());
      });
  }, [emps.rows, date, dept, branch, search, onlyMissed, recordBy]);

  const base = (e: Employee): Draft => {
    const r = recordBy.get(e.id);
    return r ? { status: r.status, in: timeOf(r.check_in), out: timeOf(r.check_out), remarks: r.remarks ?? "" } : { status: "", in: "", out: "", remarks: "" };
  };
  const value = (e: Employee) => drafts[e.id] ?? base(e);
  const isWorkingDay = (e: Employee) => !isHoliday && !offsFor(e).includes(weekday(date));

  const kpi = useMemo(() => {
    const k = { present: 0, absent: 0, leave: 0, late: 0, unmarked: 0, missed: 0 };
    for (const e of employees) {
      const r = recordBy.get(e.id);
      if (!r) {
        if (isWorkingDay(e) && date <= todayISO()) k.unmarked++;
        continue;
      }
      if (r.status === "present" || r.status === "half_day") k.present++;
      if (r.status === "absent") k.absent++;
      if (r.status === "on_leave") k.leave++;
      if ((r.late_minutes ?? 0) > 0) k.late++;
      if (missedPunch(r, todayISO())) k.missed++;
    }
    return k;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employees, recordBy, date, isHoliday]);

  const setField = (e: Employee, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [e.id]: { ...(d[e.id] ?? base(e)), ...patch } }));

  const changed = employees.filter((e) => {
    const d = drafts[e.id];
    if (!d || !d.status) return false;
    const b = base(e);
    return d.status !== b.status || d.in !== b.in || d.out !== b.out || d.remarks !== b.remarks;
  });

  const markAllPresent = () => {
    const next = { ...drafts };
    let n = 0;
    for (const e of employees) {
      if (recordBy.has(e.id) || drafts[e.id]?.status || !isWorkingDay(e)) continue;
      const sh = L.shift(e.shift_id);
      next[e.id] = { status: "present", in: sh?.start_time?.slice(0, 5) ?? "", out: sh?.end_time?.slice(0, 5) ?? "", remarks: "" };
      n++;
    }
    setDrafts(next);
    return n;
  };

  const save = useAction(
    (rows: MarkRow[]) => markAttendance(company!, rows),
    {
      success: (n) => `Attendance saved for ${n} employee(s)`,
      onSuccess: () => setDrafts({}),
    },
  );

  const submit = () =>
    save.mutateAsync(
      changed.map((e) => {
        const d = drafts[e.id];
        return { employee_id: e.id, date, status: d.status as AttendanceStatus, check_in: d.in || null, check_out: d.out || null, remarks: d.remarks || null };
      }),
    );

  const columns: Column<Employee>[] = [
    { key: "emp", header: "Employee", cell: (e) => <EmployeeCell id={e.id} sub={`${e.employee_code} · ${L.dept(e.department_id)}`} />, sort: (e) => e.full_name },
    {
      key: "shift",
      header: "Shift",
      cell: (e) => {
        const sh = L.shift(e.shift_id);
        return sh ? <span className="text-xs whitespace-nowrap text-muted-foreground">{sh.name}<br />{sh.start_time.slice(0, 5)}–{sh.end_time.slice(0, 5)}</span> : "—";
      },
    },
    {
      key: "status",
      header: "Status",
      cell: (e) => {
        const r = recordBy.get(e.id);
        const v = value(e);
        if (!canEdit || r?.is_locked)
          return (
            <span className="inline-flex items-center gap-1.5">
              {r ? <StatusBadge status={r.status} label={labelOf(ATTENDANCE_STATUSES, r.status)} /> : <span className="text-xs text-muted-foreground">{isWorkingDay(e) ? "Not marked" : isHoliday ? "Holiday" : "Week off"}</span>}
              {r?.is_locked && (
                <Tooltip>
                  <TooltipTrigger asChild><Lock className="size-3.5 text-muted-foreground" /></TooltipTrigger>
                  <TooltipContent>Locked for payroll</TooltipContent>
                </Tooltip>
              )}
            </span>
          );
        return (
          <div className="w-[150px]">
            <SelectField size="sm" value={v.status} onChange={(s) => setField(e, { status: s as AttendanceStatus })} options={STATUS_OPTIONS} placeholder={isWorkingDay(e) ? "Not marked" : isHoliday ? "Holiday" : "Week off"} />
          </div>
        );
      },
    },
    {
      key: "in",
      header: "In",
      cell: (e) => {
        const r = recordBy.get(e.id);
        const v = value(e);
        if (!canEdit || r?.is_locked) return <span className="text-sm tabular">{v.in || "—"}</span>;
        return <Input type="time" value={v.in} onChange={(ev) => setField(e, { in: ev.target.value, status: value(e).status || "present" })} className="h-8 w-[112px]" aria-label="Check-in time" />;
      },
    },
    {
      key: "out",
      header: "Out",
      cell: (e) => {
        const r = recordBy.get(e.id);
        const v = value(e);
        if (!canEdit || r?.is_locked) return <span className="text-sm tabular">{v.out || "—"}</span>;
        return <Input type="time" value={v.out} onChange={(ev) => setField(e, { out: ev.target.value })} className="h-8 w-[112px]" aria-label="Check-out time" />;
      },
    },
    {
      key: "hours",
      header: "Hours",
      cell: (e) => {
        const r = recordBy.get(e.id);
        return (
          <div className="text-xs whitespace-nowrap">
            <p className="tabular">{r?.work_minutes ? fmtMinutes(r.work_minutes) : "—"}</p>
            {(r?.late_minutes ?? 0) > 0 && <p className="text-amber-600">Late {r!.late_minutes}m</p>}
            {r && missedPunch(r, todayISO()) && <p className="font-medium text-orange-600">{MISSED_PUNCH_LABEL[missedPunch(r, todayISO())!]}</p>}
          </div>
        );
      },
    },
    {
      key: "remarks",
      header: "Remarks",
      cell: (e) => {
        const r = recordBy.get(e.id);
        const v = value(e);
        if (!canEdit || r?.is_locked) return <span className="text-xs text-muted-foreground">{v.remarks || "—"}</span>;
        return <Input value={v.remarks} onChange={(ev) => setField(e, { remarks: ev.target.value })} placeholder="Optional" className="h-8 min-w-[140px]" />;
      },
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Present" value={kpi.present} icon={UserCheck} tone="green" loading={att.isLoading} />
        <StatCard label="Absent" value={kpi.absent} icon={UserX} tone="red" loading={att.isLoading} />
        <StatCard label="On leave" value={kpi.leave} icon={UserMinus} tone="violet" loading={att.isLoading} />
        <StatCard label="Late" value={kpi.late} icon={Clock} tone="amber" loading={att.isLoading} />
        <StatCard label="Not marked" value={kpi.unmarked} icon={AlertTriangle} tone="slate" loading={att.isLoading} hint={`of ${employees.length} employees`} />
        <StatCard label="Missed punch" value={kpi.missed} icon={Fingerprint} tone="amber" loading={att.isLoading} hint={onlyMissed ? "Showing only these · click to show all" : "In or out punch missing · click to filter"} onClick={() => setOnlyMissed((v) => !v)} />
      </div>

      <Section
        title={
          <span className="flex flex-wrap items-center gap-2">
            Register for {fmtDate(date, "long")}
            {isHoliday && <StatusBadge status="holiday" label={`Holiday · ${holidayName}`} />}
          </span>
        }
        description={canEdit ? "Edit statuses or times, then save. Times auto-calculate hours, late marks and half days." : "Read-only view"}
        contentClassName="p-0"
        actions={
          canEdit && (
            <>
              <Button variant="outline" size="sm" onClick={markAllPresent} disabled={date > todayISO()}>
                <CheckCheck /> Mark unmarked present
              </Button>
              <Button size="sm" onClick={submit} disabled={!changed.length || save.isPending}>
                <Save /> Save register{changed.length ? ` (${changed.length})` : ""}
              </Button>
            </>
          )
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Date">
            <Input type="date" value={date} max={todayISO()} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </Field>
          <Field label="Department">
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
          </Field>
          <Field label="Branch">
            <SelectField value={branch} onChange={setBranch} options={L.branchOptions} allLabel="All branches" />
          </Field>
          <Field label="Search">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or employee ID" />
          </Field>
        </div>
        <DataTable
          columns={columns}
          rows={employees}
          rowKey={(e) => e.id}
          loading={emps.isLoading || att.isLoading}
          error={emps.error || att.error}
          onRetry={() => {
            emps.refetch();
            att.refetch();
          }}
          pageSize={50}
          dense
          empty={{ title: "No employees match these filters", icon: Users }}
        />
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Monthly register                                                    */
/* ------------------------------------------------------------------ */

interface RegisterRow {
  e: Employee;
  s: MonthSummary;
}

interface CellEdit {
  e: Employee;
  date: string;
  rec: Attendance | null;
}

function MonthlyRegister({ canEdit }: { canEdit: boolean }) {
  const { company } = useAuth();
  const L = useLookups();
  const offsFor = useOffsFor();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<CellEdit | null>(null);
  const start = `${month}-01`;
  const end = monthEnd(start);

  const emps = useEmployees();
  const att = useRows("attendance", { filters: [f.gte("date", start), f.lte("date", end)] });
  const leaves = useRows("leave_requests", { filters: [f.eq("status", "approved"), f.lte("from_date", end), f.gte("to_date", start)] });
  // A month locked for payroll can't change until the payroll run is unlocked.
  const lockRuns = useRows("payroll", { filters: [f.eq("month", start), f.eq("attendance_locked", true)] }, canEdit);
  const monthLocked = lockRuns.rows.length > 0;
  const recordAt = useMemo(() => new Map(att.rows.map((a) => [`${a.employee_id}|${a.date}`, a])), [att.rows]);
  const save = useAction((r: MarkRow) => markAttendance(company!, [r]), { success: "Attendance updated" });

  const days = useMemo(() => eachDay(start, end), [start, end]);
  const missed = useMemo(() => {
    const t = todayISO();
    const m = new Map<string, NonNullable<ReturnType<typeof missedPunch>>>();
    for (const a of att.rows) {
      const x = missedPunch(a, t);
      if (x) m.set(`${a.employee_id}|${a.date}`, x);
    }
    return m;
  }, [att.rows]);
  const missedCount = (empId: string) => days.reduce((n, d) => n + (missed.has(`${empId}|${d}`) ? 1 : 0), 0);

  const rows: RegisterRow[] = useMemo(() => {
    if (!company) return [];
    const byEmp = new Map<string, Attendance[]>();
    for (const a of att.rows) byEmp.set(a.employee_id, [...(byEmp.get(a.employee_id) ?? []), a]);
    const paid = new Map(leaves.rows.map((l) => [l.id, L.leaveType(l.leave_type_id)?.is_paid ?? true]));
    const t = search.trim().toLowerCase();
    return emps.rows
      .filter((e) => e.date_of_joining <= end && (!e.date_of_exit || e.date_of_exit >= start) && e.status !== "inactive")
      .filter((e) => !dept || e.department_id === dept)
      .filter((e) => !t || e.full_name.toLowerCase().includes(t) || e.employee_code.toLowerCase().includes(t))
      .map((e) => ({
        e,
        s: summarizeMonth({
          month: start,
          dateOfJoining: e.date_of_joining,
          dateOfExit: e.date_of_exit,
          records: byEmp.get(e.id) ?? [],
          holidays: L.holidaySet,
          weeklyOffs: offsFor(e),
          paidLeave: paid,
          asOf: todayISO(),
          unmarkedAs: company.settings.attendance.unmarked_as ?? "absent",
          lateMarksPerHalfDay: company.settings.attendance.late_marks_per_half_day,
        }),
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emps.rows, att.rows, leaves.rows, L.holidaySet, company, dept, search, start, end]);

  const code = (s: string) => (s === "upcoming" ? "·" : s === "not_employed" ? "" : ATTENDANCE_CODES[s] ?? "");

  const exportRows = () =>
    rows.map(({ e, s }) => {
      const o: Record<string, string | number> = { "Employee ID": e.employee_code, Name: e.full_name, Department: L.dept(e.department_id) };
      for (const d of days) o[d.slice(8)] = code(s.days[d]);
      Object.assign(o, { P: s.present, HD: s.half_days, A: s.absent, L: s.paid_leave + s.unpaid_leave, Payable: s.payable_days, LOP: s.lop_days, Late: s.late_count, "Late cut": s.late_cut, "Missed punch": missedCount(e.id) });
      return o;
    });

  const loading = emps.isLoading || att.isLoading;
  const err = emps.error || att.error;
  const today = todayISO();
  const editable = (st: string, d: string, rec: Attendance | null) => canEdit && !monthLocked && d <= today && st !== "not_employed" && !rec?.is_locked;

  return (
    <Section
      title={`Monthly attendance register · ${fmtMonth(start, true)}`}
      description={
        <>
          P present · HD half day · A absent · L leave · H holiday · WO week off · · upcoming · <span className="font-medium text-orange-600">◥ missed punch</span> (MP = count)
          {canEdit &&
            (monthLocked ? (
              <span className="ml-1 inline-flex items-center gap-1 font-medium text-foreground"><Lock className="size-3" /> Locked for payroll — unlock it in Payroll to edit</span>
            ) : (
              <span className="ml-1 inline-flex items-center gap-1 font-medium text-primary"><Pencil className="size-3" /> Click a day to edit it</span>
            ))}
        </>
      }
      contentClassName="p-0"
      actions={
        <ExportMenu
          entity="attendance register"
          disabled={!rows.length}
          onExcel={() => exportExcel(`attendance-register-${month}`, [{ name: fmtMonth(start), rows: exportRows() }])}
          onPdf={() =>
            exportTablePdf({
              filename: `attendance-register-${month}`,
              title: "ATTENDANCE REGISTER",
              subtitle: fmtMonth(start, true),
              company,
              landscape: true,
              columns: ["ID", "Name", ...days.map((d) => d.slice(8)), "P", "HD", "A", "L", "Pay", "LOP"],
              rows: rows.map(({ e, s }) => [e.employee_code, e.full_name, ...days.map((d) => code(s.days[d])), s.present, s.half_days, s.absent, s.paid_leave + s.unpaid_leave, s.payable_days, s.lop_days]),
            })
          }
        />
      }
    >
      <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-3">
        <Field label="Month">
          <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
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
        <p className="py-12 text-center text-sm text-muted-foreground">No employees for this month.</p>
      ) : (
        <div className="scrollbar-thin max-h-[70vh] overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-20 bg-muted">
              <tr>
                <th className="sticky left-0 z-30 min-w-[200px] bg-muted px-3 py-2 text-left font-semibold">Employee</th>
                {days.map((d) => {
                  const wd = weekday(d);
                  return (
                    <th key={d} className={cn("min-w-[30px] px-0.5 py-1 text-center font-medium", (wd === 0 || L.holidaySet.has(d)) && "text-red-500")}>
                      <div>{Number(d.slice(8))}</div>
                      <div className="text-[9px] font-normal opacity-70">{"SMTWTFS"[wd]}</div>
                    </th>
                  );
                })}
                {["P", "HD", "A", "L", "Pay", "LOP", "Late", "Cut", "MP"].map((h) => (
                  <th key={h} className="min-w-[40px] bg-secondary px-1 text-center font-semibold" title={h === "Cut" ? "Days cut for late marks" : h === "MP" ? "Missed punches" : undefined}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ e, s }) => (
                <tr key={e.id} className="border-b hover:bg-muted/40">
                  <td className="sticky left-0 z-10 bg-card px-3 py-1.5">
                    <p className="truncate font-medium">{e.full_name}</p>
                    <p className="text-[10px] text-muted-foreground">{e.employee_code}</p>
                  </td>
                  {days.map((d) => {
                    const st = s.days[d];
                    const mp = missed.get(`${e.id}|${d}`);
                    const rec = recordAt.get(`${e.id}|${d}`) ?? null;
                    const canClick = editable(st, d, rec);
                    const title = `${e.full_name} · ${fmtDate(d)} · ${labelOf(ATTENDANCE_STATUSES, st)}${mp ? ` · ${MISSED_PUNCH_LABEL[mp]}` : ""}${rec?.is_locked ? " · locked for payroll" : canClick ? " · click to edit" : ""}`;
                    const cls = cn("relative flex h-6 w-full items-center justify-center overflow-hidden rounded text-[10px] font-semibold", CELL_STYLE[st], mp && "ring-1 ring-orange-400");
                    const inner = (
                      <>
                        {code(st)}
                        {mp && <span aria-label={MISSED_PUNCH_LABEL[mp]} className="absolute top-0 right-0 size-0 border-t-[7px] border-l-[7px] border-t-orange-500 border-l-transparent" />}
                      </>
                    );
                    return (
                      <td key={d} className="p-0.5 text-center">
                        {canClick ? (
                          <button type="button" className={cn(cls, "cursor-pointer transition-shadow hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none")} title={title} aria-label={title} onClick={() => setEditing({ e, date: d, rec })}>
                            {inner}
                          </button>
                        ) : (
                          <span className={cls} title={title}>{inner}</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="text-center font-semibold text-emerald-700 tabular dark:text-emerald-400">{s.present}</td>
                  <td className="text-center tabular">{s.half_days}</td>
                  <td className="text-center text-red-600 tabular">{s.absent}</td>
                  <td className="text-center tabular">{s.paid_leave + s.unpaid_leave}</td>
                  <td className="text-center font-semibold tabular">{s.payable_days}</td>
                  <td className="text-center tabular">{s.lop_days}</td>
                  <td className="text-center text-amber-600 tabular">{s.late_count}</td>
                  <td className="text-center font-medium text-red-600 tabular">{s.late_cut || ""}</td>
                  <td className="text-center font-medium text-orange-600 tabular">{missedCount(e.id) || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FormDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.rec ? "Edit attendance" : "Mark attendance"}
        description={
          editing && (
            <>
              {editing.e.full_name} ({editing.e.employee_code}) · {fmtDate(editing.date, "long")}
              {editing.rec?.leave_request_id && <span className="mt-1 block text-amber-600">This day comes from an approved leave. Changing it here does not change the leave request or its balance.</span>}
            </>
          )
        }
        initial={
          editing?.rec
            ? { status: editing.rec.status, check_in: timeOf(editing.rec.check_in), check_out: timeOf(editing.rec.check_out), remarks: editing.rec.remarks ?? "" }
            : { status: "", check_in: "", check_out: "", remarks: "" }
        }
        fields={[
          { name: "status", label: "Status", type: "select", options: STATUS_OPTIONS, required: true, span: 2 },
          { name: "check_in", label: "Check-in", type: "time" },
          { name: "check_out", label: "Check-out", type: "time" },
          { name: "remarks", label: "Remarks", type: "textarea", span: 2 },
        ]}
        onSubmit={(v) =>
          save.mutateAsync({ employee_id: editing!.e.id, date: editing!.date, status: v.status as AttendanceStatus, check_in: v.check_in || null, check_out: v.check_out || null, remarks: v.remarks || null })
        }
      />
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

interface ImportRow {
  row: number;
  code: string;
  employeeId: string | null;
  name: string;
  date: string | null;
  in: string | null;
  out: string | null;
  status: AttendanceStatus | null;
  remark: string | null;
  /** Why the row is left out (empty = imported). */
  errors: string[];
}

const normH = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const H_CODE = ["employeeid", "empid", "employeecode", "empcode", "code", "id", "empno", "cardno"];
const H_DATE = ["date", "attendancedate", "day"];
const H_IN = ["intime", "in", "checkin", "punchin", "timein", "firstin"];
const H_OUT = ["outtime", "out", "checkout", "punchout", "timeout", "lastout"];
const H_STATUS = ["status", "attendance", "attendancestatus", "att", "mark"];

/** "09:30", "9:30 AM", "09:30:00", Excel day fraction "0.395833" -> "HH:mm" */
function parseTime(v: string): string | null {
  const s = v.trim();
  if (!s || s === "-" || /^na$/i.test(s)) return null;
  if (/^0?\.\d+$/.test(s)) {
    const mins = Math.round(Number(s) * 24 * 60);
    return `${String(Math.floor(mins / 60) % 24).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  }
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2]);
  if (m[3]) {
    const pm = m[3].toLowerCase() === "pm";
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

/** Sheet code → status, with a remark for codes the HRMS has no status for (OD = on duty, paid as present). */
function parseStatus(v: string, hasIn: boolean): { status: AttendanceStatus; remark: string | null } | null {
  const s = normH(v);
  const st = (status: AttendanceStatus, remark: string | null = null) => ({ status, remark });
  if (!s) return st(hasIn ? "present" : "absent");
  if (["p", "present", "pr"].includes(s)) return st("present");
  if (["od", "onduty", "duty"].includes(s)) return st("present", "On duty (OD)");
  if (["a", "absent", "ab"].includes(s)) return st("absent");
  if (["hd", "halfday", "half", "hlf", "hf"].includes(s)) return st("half_day");
  if (["l", "leave", "onleave", "cl", "sl", "el"].includes(s)) return st("on_leave");
  if (["wo", "weekoff", "weeklyoff", "off"].includes(s)) return st("week_off");
  if (["h", "holiday", "ph"].includes(s)) return st("holiday");
  return null;
}

/** A column without a usable header whose values are attendance codes (P / A / OD / HLF …). */
function looksLikeStatus(rows: Record<string, string>[], h: string) {
  const vals = rows.map((r) => (r[h] ?? "").trim()).filter(Boolean);
  return vals.length >= rows.length * 0.5 && vals.filter((v) => parseStatus(v, false)).length >= vals.length * 0.9;
}

const REASON = (e: string) => e.replace(/ ".*"$/, "").replace(/^Unknown employee .*/, "Employee ID not in the HRMS");

function ImportAttendance({ onDone }: { onDone: () => void }) {
  const { company } = useAuth();
  const L = useLookups();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [onlySkipped, setOnlySkipped] = useState(false);

  const byCode = useMemo(() => new Map(L.directory.map((d) => [d.employee_code.toUpperCase(), d])), [L.directory]);

  const parse = async (fl: File | null) => {
    setFile(fl);
    setRows([]);
    setParseError(null);
    setOnlySkipped(false);
    if (!fl || !company) return;
    setParsing(true);
    try {
      const sheet = await readExcel(fl);
      const find = (aliases: string[]) => sheet.headers.find((h) => aliases.includes(normH(h)));
      const hc = find(H_CODE), hd = find(H_DATE), hi = find(H_IN), ho = find(H_OUT);
      if (!hc || !hd) throw new Error("The file needs at least 'Employee ID' and 'Date' columns.");
      const used = new Set([hc, hd, hi, ho]);
      const hs = find(H_STATUS) ?? sheet.headers.find((h) => !used.has(h) && looksLikeStatus(sheet.rows, h));
      const pre: ImportRow[] = sheet.rows.map((r, i) => {
        const errors: string[] = [];
        const raw = (r[hc] ?? "").trim();
        const code = raw ? formatEmployeeCode(raw, company.employee_code_prefix, company.employee_code_padding) : "";
        const emp = byCode.get(code.toUpperCase()) ?? byCode.get(raw.toUpperCase());
        if (!raw) errors.push("Missing employee ID");
        else if (!emp) errors.push(`Unknown employee ${code}`);
        const date = parseDate(r[hd]);
        if (!date) errors.push(`Bad date "${r[hd] ?? ""}"`);
        else if (date > todayISO()) errors.push("Future date");
        const tin = hi ? parseTime(r[hi] ?? "") : null;
        const tout = ho ? parseTime(r[ho] ?? "") : null;
        if (hi && r[hi] && !tin) errors.push(`Bad in-time "${r[hi]}"`);
        if (ho && r[ho] && !tout) errors.push(`Bad out-time "${r[ho]}"`);
        const st = parseStatus(hs ? r[hs] ?? "" : "", !!tin);
        if (!st) errors.push(`Unknown status "${hs ? r[hs] : ""}"`);
        if (emp && date && date < (emp.date_of_joining ?? "")) errors.push("Before date of joining");
        return { row: i + 2, code, employeeId: emp?.id ?? null, name: emp?.full_name ?? "—", date, in: tin, out: tout, status: st?.status ?? null, remark: st?.remark ?? null, errors };
      });
      // Months locked for payroll can't change; a day on approved leave keeps its leave.
      const dates = pre.map((r) => r.date).filter((d): d is string => !!d).sort();
      const [runs, leave] = await Promise.all([
        db.list("payroll", { filters: [f.eq("attendance_locked", true)] }),
        dates.length ? db.list("attendance", { filters: [f.gte("date", dates[0]), f.lte("date", dates[dates.length - 1]), f.eq("status", "on_leave")] }) : Promise.resolve({ rows: [] as Attendance[], count: 0 }),
      ]);
      const locked = new Set(runs.rows.map((p) => p.month.slice(0, 7)));
      const onLeave = new Set(leave.rows.filter((a) => a.leave_request_id).map((a) => `${a.employee_id}|${a.date}`));
      const last = new Map<string, number>();
      pre.forEach((r, i) => r.employeeId && r.date && last.set(`${r.employeeId}|${r.date}`, i));
      pre.forEach((r, i) => {
        if (!r.date || !r.employeeId) return;
        if (locked.has(r.date.slice(0, 7))) r.errors.push(`${fmtMonth(r.date, true)} is locked for payroll — unlock it in Payroll first`);
        if (onLeave.has(`${r.employeeId}|${r.date}`)) r.errors.push("On approved leave in the HRMS (leave kept)");
        if (last.get(`${r.employeeId}|${r.date}`) !== i) r.errors.push("Same employee and date again further down (that row is used)");
      });
      setRows(pre);
    } catch (e) {
      setParseError((e as Error).message);
    } finally {
      setParsing(false);
    }
  };

  const valid = rows.filter((r) => !r.errors.length);
  const summary = useMemo(() => {
    const ready = rows.filter((r) => !r.errors.length);
    const dates = ready.map((r) => r.date!).sort();
    const count = (fn: (r: ImportRow) => boolean) => ready.filter(fn).length;
    const reasons = new Map<string, number>();
    for (const r of rows) if (r.errors.length) reasons.set(REASON(r.errors[0]), (reasons.get(REASON(r.errors[0])) ?? 0) + 1);
    const unknown = [...new Set(rows.filter((r) => r.errors.some((e) => e.startsWith("Unknown employee"))).map((r) => r.code))];
    return {
      employees: new Set(ready.map((r) => r.employeeId)).size,
      from: dates[0] ?? null,
      to: dates[dates.length - 1] ?? null,
      present: count((r) => r.status === "present" && !r.remark),
      onDuty: count((r) => !!r.remark),
      absent: count((r) => r.status === "absent"),
      half: count((r) => r.status === "half_day"),
      other: count((r) => !["present", "absent", "half_day"].includes(r.status ?? "")),
      noOut: count((r) => !!r.in && !r.out),
      reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]),
      unknown: unknown.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    };
  }, [rows]);

  const run = useAction(
    () => markAttendance(company!, valid.map((r) => ({ employee_id: r.employeeId!, date: r.date!, status: r.status!, check_in: r.in, check_out: r.out, remarks: r.remark })), "import"),
    {
      success: (n) => `Imported ${n} attendance record(s)`,
      onSuccess: () => {
        setRows([]);
        setFile(null);
        onDone();
      },
    },
  );

  const template = () =>
    exportExcel("attendance-import-template", [
      {
        name: "Attendance",
        rows: [
          { "Employee ID": L.directory[0]?.employee_code ?? "EMP-0001", Date: fmtDate(todayISO()).replace(/ /g, "-"), "In Time": "09:30", "Out Time": "18:30", Status: "P" },
          { "Employee ID": L.directory[1]?.employee_code ?? "EMP-0002", Date: todayISO(), "In Time": "", "Out Time": "", Status: "A" },
        ],
      },
    ]);

  const columns: Column<ImportRow>[] = [
    { key: "row", header: "Row", cell: (r) => <span className="text-muted-foreground tabular">{r.row}</span> },
    { key: "emp", header: "Employee", cell: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-muted-foreground">{r.code || "—"}</p></div> },
    { key: "date", header: "Date", cell: (r) => fmtDate(r.date) },
    { key: "in", header: "In", cell: (r) => r.in ?? "—" },
    { key: "out", header: "Out", cell: (r) => r.out ?? "—" },
    { key: "status", header: "Status", cell: (r) => (r.status ? <span className="flex items-center gap-1.5"><StatusBadge status={r.status} label={labelOf(ATTENDANCE_STATUSES, r.status)} />{r.remark && <span className="text-xs text-muted-foreground">{r.remark}</span>}</span> : "—") },
    {
      key: "check",
      header: "Check",
      cell: (r) => (r.errors.length ? <span className="text-xs text-destructive">{r.errors.join("; ")}</span> : <span className="text-xs font-medium text-emerald-600">Ready</span>),
    },
  ];
  const shown = onlySkipped ? rows.filter((r) => r.errors.length) : rows;
  const chip = (label: string, value: React.ReactNode, tone?: string) => (
    <div className="rounded-lg border bg-muted/20 px-3 py-2">
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className={cn("text-lg font-semibold tabular", tone)}>{value}</p>
    </div>
  );

  return (
    <div className="space-y-5">
      <Section
        title="Import attendance from Excel / CSV"
        description="Columns: Employee ID · Date · In Time · Out Time · Status (P / A / OD / HD or HLF / L / WO / H; the status column may have no heading). Existing records for the same employee & date are overwritten; days on approved leave and months locked for payroll are left as they are."
        actions={
          <Button variant="outline" size="sm" onClick={template}>
            <Download /> Template
          </Button>
        }
      >
        <div className="max-w-xl">
          <FileInput value={file} onChange={(v) => parse(v as File | null)} accept=".xlsx,.xls,.csv" label="Choose a biometric export or attendance sheet (.xlsx, .csv)" />
        </div>
        {parsing && <LoadingState label="Reading file…" />}
        {parseError && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">{parseError}</p>}
        {rows.length > 0 && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
              {chip("Dates", summary.from ? `${fmtDate(summary.from).slice(0, 6)} – ${fmtDate(summary.to).slice(0, 6)}` : "—")}
              {chip("Employees", summary.employees)}
              {chip("Ready rows", valid.length, "text-emerald-700 dark:text-emerald-400")}
              {chip("Skipped rows", rows.length - valid.length, rows.length - valid.length ? "text-amber-700 dark:text-amber-400" : undefined)}
              {chip("Present", summary.present)}
              {chip("On duty (OD)", summary.onDuty)}
              {chip("Absent", summary.absent)}
              {chip("Half day", summary.half)}
            </div>
            {summary.noOut > 0 && <p className="text-xs text-muted-foreground">{summary.noOut} present day(s) have an in-time but no out-time: they are marked present without working hours.</p>}
            {summary.reasons.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
                <p className="font-medium">Left out</p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {summary.reasons.map(([why, n]) => <li key={why}>{n} row(s): {why}</li>)}
                </ul>
                {summary.unknown.length > 0 && <p className="mt-2 font-mono text-xs break-words text-muted-foreground">Employee IDs not in the HRMS ({summary.unknown.length}): {summary.unknown.join(", ")}</p>}
              </div>
            )}
          </div>
        )}
      </Section>

      {rows.length > 0 && (
        <Section
          title={`Preview · ${rows.length} row(s)`}
          description={`${valid.length} ready · ${rows.length - valid.length} left out`}
          contentClassName="p-0"
          actions={
            <>
              {rows.length > valid.length && (
                <Button size="sm" variant="outline" onClick={() => setOnlySkipped((v) => !v)}>
                  {onlySkipped ? "Show all rows" : "Show left-out rows"}
                </Button>
              )}
              <Button size="sm" onClick={() => run.mutateAsync(undefined)} disabled={!valid.length || run.isPending}>
                <FileUp /> Import {valid.length} row(s)
              </Button>
            </>
          }
        >
          <DataTable columns={columns} rows={shown} rowKey={(r) => String(r.row)} dense />
        </Section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

const MISSED = "__missed_punch";

function Records({ canEdit, canDelete }: { canEdit: boolean; canDelete: boolean }) {
  const { company } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const [dates, setDates] = useState<Period>(() => periodFor("month"));
  const { from, to } = dates;
  const [emp, setEmp] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [dept, setDept] = useState("");
  const [editing, setEditing] = useState<Attendance | null>(null);

  const filters = [f.gte("date", from), f.lte("date", to), ...(emp ? [f.eq("employee_id", emp)] : []), ...(status && status !== MISSED ? [f.eq("status", status)] : [])];
  const q = useRows("attendance", { filters, order: [{ col: "date", asc: false }] });
  const rows = useMemo(() => {
    const t = todayISO();
    return q.rows.filter((r) => (!dept || L.emp(r.employee_id)?.department_id === dept) && (status !== MISSED || !!missedPunch(r, t)));
  }, [q.rows, dept, status, L]);

  const del = useAction((id: string) => deleteAttendance(id), { success: "Attendance record deleted" });
  const save = useAction((r: MarkRow) => markAttendance(company!, [r]), { success: "Attendance updated" });

  const columns: Column<Attendance>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id) },
    { key: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}<span className="ml-1 text-xs text-muted-foreground">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][parseISODate(r.date).getDay()]}</span></span>, sort: (r) => r.date },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(ATTENDANCE_STATUSES, r.status)} />, sort: (r) => r.status },
    { key: "in", header: "In", cell: (r) => (missedPunch(r, todayISO()) === "in" ? <span className="font-medium text-orange-600">Missing</span> : <span className="tabular">{timeOf(r.check_in) || "—"}</span>) },
    { key: "out", header: "Out", cell: (r) => (missedPunch(r, todayISO()) === "out" ? <span className="font-medium text-orange-600">Missing</span> : <span className="tabular">{timeOf(r.check_out) || "—"}</span>) },
    { key: "hours", header: "Worked", cell: (r) => <span className="tabular">{r.work_minutes ? fmtMinutes(r.work_minutes) : "—"}</span>, sort: (r) => r.work_minutes ?? 0 },
    { key: "late", header: "Late", cell: (r) => ((r.late_minutes ?? 0) > 0 ? <span className="text-amber-600 tabular">{r.late_minutes}m</span> : "—"), sort: (r) => r.late_minutes ?? 0 },
    { key: "source", header: "Source", cell: (r) => <span className="text-xs text-muted-foreground capitalize">{r.source}</span> },
    {
      key: "actions",
      header: "",
      className: "text-right",
      cell: (r) =>
        r.is_locked ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock className="size-3.5" /> Locked</span>
            </TooltipTrigger>
            <TooltipContent>Locked for payroll – unlock the payroll run to edit</TooltipContent>
          </Tooltip>
        ) : (
          <div className="flex justify-end gap-1">
            {canEdit && (
              <Button variant="ghost" size="icon-sm" onClick={() => setEditing(r)} aria-label="Edit record">
                <Pencil />
              </Button>
            )}
            {canDelete && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-destructive hover:text-destructive"
                aria-label="Delete record"
                onClick={async () => {
                  if (await confirm({ title: "Delete attendance record?", description: `${L.empName(r.employee_id)} · ${fmtDate(r.date)}`, destructive: true, confirmText: "Delete" })) await del.mutateAsync(r.id);
                }}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        ),
    },
  ];

  return (
    <Section
      title="Attendance records"
      description={q.isLoading ? `Loading… · ${fmtDate(from)} – ${fmtDate(to)}` : `${rows.length} record(s) · ${fmtDate(from)} – ${fmtDate(to)}`}
      contentClassName="p-0"
      actions={
        <ExportMenu
          entity="attendance records"
          disabled={!rows.length}
          onExcel={() =>
            exportExcel(`attendance-${from}-to-${to}`, [
              {
                name: "Attendance",
                rows: rows.map((r) => ({
                  "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
                  Name: L.empName(r.employee_id),
                  Date: r.date,
                  Status: labelOf(ATTENDANCE_STATUSES, r.status),
                  In: timeOf(r.check_in),
                  Out: timeOf(r.check_out),
                  "Worked (min)": r.work_minutes ?? "",
                  "Late (min)": r.late_minutes ?? 0,
                  "Missed punch": (() => { const m = missedPunch(r, todayISO()); return m ? MISSED_PUNCH_LABEL[m] : ""; })(),
                  Source: r.source,
                  Remarks: r.remarks ?? "",
                })),
              },
            ])
          }
        />
      }
    >
      <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[auto_1fr_1fr_1fr] [&>*]:min-w-0">
        <Field label="Date" className="sm:col-span-2 lg:col-span-1">
          <PeriodFilter value={dates} onChange={setDates} noun="Dates" presets={BOUNDED_PRESETS} />
        </Field>
        <Field label="Department">
          <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
        </Field>
        <Field label="Employee">
          <EmployeePicker value={emp} onChange={setEmp} placeholder="All employees" />
        </Field>
        <Field label="Status">
          <SelectField value={status} onChange={setStatus} options={[...ATTENDANCE_STATUSES, { value: MISSED, label: "Missed punch (in or out)" }]} allLabel="All statuses" />
        </Field>
      </div>
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} empty={{ title: "No attendance records in this range", icon: CalendarDays }} />
      <FormDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title="Edit attendance"
        description={editing ? `${L.empName(editing.employee_id)} · ${fmtDate(editing.date, "long")}` : undefined}
        initial={editing ? { status: editing.status, check_in: timeOf(editing.check_in), check_out: timeOf(editing.check_out), remarks: editing.remarks ?? "" } : {}}
        fields={[
          { name: "status", label: "Status", type: "select", options: STATUS_OPTIONS, required: true, span: 2 },
          { name: "check_in", label: "Check-in", type: "time" },
          { name: "check_out", label: "Check-out", type: "time" },
          { name: "remarks", label: "Remarks", type: "textarea", span: 2 },
        ]}
        onSubmit={(v) =>
          save.mutateAsync({ employee_id: editing!.employee_id, date: editing!.date, status: v.status, check_in: v.check_in || null, check_out: v.check_out || null, remarks: v.remarks || null })
        }
      />
    </Section>
  );
}
