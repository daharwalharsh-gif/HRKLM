/**
 * Attendance → Reports: a daily report (one date) and a weekly report (Monday–Sunday).
 * A working day with nothing recorded is shown as "Not marked" (not silently absent), so
 * gaps in marking are visible; holidays, weekly offs and dates outside employment follow the
 * same rules as the monthly register.
 */
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarCheck2, CalendarRange, ChevronLeft, ChevronRight, Clock, Percent, UserCheck, UserMinus, Users, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AXIS, ChartCard, ChartTooltip } from "@/components/common/chart-card";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, SearchInput, SelectField } from "@/components/common/form";
import { ErrorState, LoadingState, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { f } from "@/data";
import type { Attendance, Employee } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { attendanceRate, emptyTally, reportCell, tallyDay, weekStart, weeklyOffsFor, type ReportCell, type Tally } from "@/lib/attendance";
import { ATTENDANCE_CODES, ATTENDANCE_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { addDays, eachDay, fmtDate, fmtMinutes, todayISO, weekday } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { CELL_STYLE, timeOf } from "./shared";

type Cell = ReportCell;

const CODE: Record<string, string> = { ...ATTENDANCE_CODES, not_marked: "–", upcoming: "·", not_employed: "" };
const LABEL = (c: Cell) => (c === "not_marked" ? "Not marked" : c === "upcoming" ? "Upcoming" : c === "not_employed" ? "Not employed" : labelOf(ATTENDANCE_STATUSES, c));
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const cellFor = reportCell;
const add = tallyDay;
const rate = attendanceRate;
const pct = (v: number | null) => (v == null ? "—" : `${v}%`);

function useReportData(from: string, to: string) {
  const { company } = useAuth();
  const L = useLookups();
  const emps = useRows("employees", { order: [{ col: "full_name" }] });
  const att = useRows("attendance", { filters: [f.gte("date", from), f.lte("date", to)] });
  const recs = useMemo(() => {
    const m = new Map<string, Attendance>();
    for (const a of att.rows) m.set(`${a.employee_id}|${a.date}`, a);
    return m;
  }, [att.rows]);
  const offsFor = (e: Pick<Employee, "shift_id">) => (company ? weeklyOffsFor(L.shift(e.shift_id), company.settings) : [0]);
  const employees = emps.rows.filter((e) => e.status !== "inactive" && e.date_of_joining <= to && (!e.date_of_exit || e.date_of_exit >= from));
  return { L, company, employees, recs, offsFor, loading: emps.isLoading || att.isLoading, error: emps.error || att.error, retry: () => (emps.refetch(), att.refetch()) };
}

/* ------------------------------------------------------------------ */

export function AttendanceReports() {
  const [view, setView] = useState<"daily" | "weekly">("daily");
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-sm" role="group" aria-label="Report">
        {([["daily", "Daily report", CalendarCheck2], ["weekly", "Weekly report", CalendarRange]] as const).map(([k, label, I]) => (
          <button
            key={k}
            type="button"
            aria-pressed={view === k}
            onClick={() => setView(k)}
            className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition", view === k ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
          >
            <I className="size-4" /> {label}
          </button>
        ))}
      </div>
      {view === "daily" ? <DailyReport /> : <WeeklyReport />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Daily                                                               */
/* ------------------------------------------------------------------ */

interface DayRow {
  e: Employee;
  c: Cell;
  rec?: Attendance;
}

function DailyReport() {
  const today = todayISO();
  const [date, setDate] = useState(today);
  const [dept, setDept] = useState("");
  const [show, setShow] = useState("");
  const [search, setSearch] = useState("");
  const { L, company, employees, recs, offsFor, loading, error, retry } = useReportData(date, date);

  const rows: DayRow[] = useMemo(
    () =>
      employees
        .filter((e) => !dept || e.department_id === dept)
        .map((e) => {
          const rec = recs.get(`${e.id}|${date}`);
          return { e, rec, c: cellFor(e, date, rec, L.holidaySet, offsFor(e), today) };
        })
        .filter((r) => r.c !== "not_employed"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [employees, recs, dept, date, L.holidaySet],
  );

  const total = useMemo(() => {
    const t = emptyTally();
    for (const r of rows) {
      t.employees++;
      add(t, r.c, r.rec);
    }
    return t;
  }, [rows]);

  const byDept = useMemo(() => {
    const m = new Map<string, Tally>();
    for (const r of rows) {
      const k = L.dept(r.e.department_id);
      const t = m.get(k) ?? emptyTally();
      t.employees++;
      add(t, r.c, r.rec);
      m.set(k, t);
    }
    return [...m.entries()].sort((a, b) => b[1].employees - a[1].employees);
  }, [rows, L]);

  const visible = rows.filter((r) => {
    const t = search.trim().toLowerCase();
    if (t && !r.e.full_name.toLowerCase().includes(t) && !r.e.employee_code.toLowerCase().includes(t)) return false;
    if (!show) return true;
    if (show === "late") return (r.rec?.late_minutes ?? 0) > 0;
    return r.c === show;
  });

  const holiday = L.holidays.find((h) => h.date === date);
  const columns: Column<DayRow>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.e.id} sub={`${r.e.employee_code} · ${L.dept(r.e.department_id)}`} />, sort: (r) => r.e.full_name },
    { key: "status", header: "Status", cell: (r) => (r.c === "not_marked" ? <span className="text-xs text-muted-foreground">Not marked</span> : <StatusBadge status={r.c} label={LABEL(r.c)} />), sort: (r) => LABEL(r.c) },
    { key: "in", header: "In", cell: (r) => <span className="tabular">{timeOf(r.rec?.check_in) || "—"}</span> },
    { key: "out", header: "Out", cell: (r) => <span className="tabular">{timeOf(r.rec?.check_out) || "—"}</span> },
    { key: "hours", header: "Hours", cell: (r) => <span className="tabular">{r.rec?.work_minutes ? fmtMinutes(r.rec.work_minutes) : "—"}</span>, sort: (r) => r.rec?.work_minutes ?? 0 },
    { key: "late", header: "Late", cell: (r) => ((r.rec?.late_minutes ?? 0) > 0 ? <span className="text-amber-700 tabular dark:text-amber-400">{r.rec!.late_minutes} min</span> : "—"), sort: (r) => r.rec?.late_minutes ?? 0 },
    { key: "remarks", header: "Remarks", cell: (r) => <span className="text-xs text-muted-foreground">{r.rec?.remarks || "—"}</span> },
  ];

  const deptRows = byDept.map(([name, t]) => [name, t.employees, t.present, t.half, t.absent, t.leave, t.late, t.notMarked, pct(rate(t))] as (string | number)[]);
  const totalRow = ["Total", total.employees, total.present, total.half, total.absent, total.leave, total.late, total.notMarked, pct(rate(total))];
  const deptHeaders = ["Department", "Employees", "Present", "Half day", "Absent", "On leave", "Late", "Not marked", "Attendance %"];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Employees" value={total.employees} icon={Users} tone="navy" loading={loading} hint={holiday ? `Holiday · ${holiday.name}` : `${total.working} due today`} />
        <StatCard label="Present" value={total.present + total.half / 2} icon={UserCheck} tone="green" loading={loading} hint={total.half ? `incl. ${total.half} half day(s)` : undefined} />
        <StatCard label="Absent" value={total.absent} icon={UserX} tone="red" loading={loading} />
        <StatCard label="On leave" value={total.leave} icon={UserMinus} tone="violet" loading={loading} />
        <StatCard label="Late" value={total.late} icon={Clock} tone="amber" loading={loading} />
        <StatCard label="Attendance" value={pct(rate(total))} icon={Percent} tone="blue" loading={loading} hint={total.notMarked ? `${total.notMarked} not marked` : "All marked"} />
      </div>

      <Section
        title={`Daily attendance report · ${fmtDate(date, "long")}`}
        description="Attendance % = present (half day = ½) ÷ employees on a working day, excluding those on leave."
        contentClassName="p-0"
        actions={
          <ExportMenu
            entity="daily attendance report"
            disabled={!rows.length}
            onExcel={() =>
              exportExcel(`attendance-daily-${date}`, [
                { name: "Departments", rows: [...deptRows, totalRow].map((r) => Object.fromEntries(deptHeaders.map((h, i) => [h, r[i]]))) },
                {
                  name: "Employees",
                  rows: rows.map((r) => ({ "Employee ID": r.e.employee_code, Name: r.e.full_name, Department: L.dept(r.e.department_id), Status: LABEL(r.c), In: timeOf(r.rec?.check_in), Out: timeOf(r.rec?.check_out), Hours: r.rec?.work_minutes ? fmtMinutes(r.rec.work_minutes) : "", "Late (min)": r.rec?.late_minutes ?? 0, Remarks: r.rec?.remarks ?? "" })),
                },
              ])
            }
            onPdf={() =>
              exportTablePdf({
                filename: `attendance-daily-${date}`,
                title: "DAILY ATTENDANCE REPORT",
                subtitle: fmtDate(date, "long"),
                company,
                landscape: true,
                columns: ["ID", "Name", "Department", "Status", "In", "Out", "Hours", "Late"],
                rows: rows.map((r) => [r.e.employee_code, r.e.full_name, L.dept(r.e.department_id), LABEL(r.c), timeOf(r.rec?.check_in) || "-", timeOf(r.rec?.check_out) || "-", r.rec?.work_minutes ? fmtMinutes(r.rec.work_minutes) : "-", r.rec?.late_minutes ? `${r.rec.late_minutes}m` : "-"]),
                summary: [
                  ["Employees", String(total.employees)],
                  ["Present", String(total.present + total.half / 2)],
                  ["Absent", String(total.absent)],
                  ["On leave", String(total.leave)],
                  ["Late", String(total.late)],
                  ["Not marked", String(total.notMarked)],
                  ["Attendance", pct(rate(total))],
                ],
              })
            }
          />
        }
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Date">
            <Input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </Field>
          <Field label="Department">
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
          </Field>
          <Field label="Show">
            <SelectField
              value={show}
              onChange={setShow}
              allLabel="Everyone"
              options={[
                { value: "present", label: "Present" },
                { value: "half_day", label: "Half day" },
                { value: "absent", label: "Absent" },
                { value: "on_leave", label: "On leave" },
                { value: "late", label: "Late" },
                { value: "not_marked", label: "Not marked" },
              ]}
            />
          </Field>
          <Field label="Search">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or employee ID" />
          </Field>
        </div>
        {error ? (
          <ErrorState error={error} retry={retry} className="m-4" />
        ) : loading ? (
          <LoadingState />
        ) : (
          <>
            <DeptTable headers={deptHeaders} rows={deptRows} total={totalRow} />
            <DataTable columns={columns} rows={visible} rowKey={(r) => r.e.id} pageSize={25} dense empty={{ title: "No employees match these filters", icon: Users }} />
          </>
        )}
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Weekly                                                              */
/* ------------------------------------------------------------------ */

interface WeekRow {
  e: Employee;
  cells: { d: string; c: Cell; rec?: Attendance }[];
  t: Tally;
}

function WeeklyReport() {
  const today = todayISO();
  const [start, setStart] = useState(weekStart(today));
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const end = addDays(start, 6);
  const days = useMemo(() => eachDay(start, end), [start, end]);
  const { L, company, employees, recs, offsFor, loading, error, retry } = useReportData(start, end);

  const rows: WeekRow[] = useMemo(
    () =>
      employees
        .filter((e) => !dept || e.department_id === dept)
        .map((e) => {
          const offs = offsFor(e);
          const t = emptyTally();
          t.employees = 1;
          const cells = days.map((d) => {
            const rec = recs.get(`${e.id}|${d}`);
            const c = cellFor(e, d, rec, L.holidaySet, offs, today);
            add(t, c, rec);
            return { d, c, rec };
          });
          return { e, cells, t };
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [employees, recs, dept, days, L.holidaySet],
  );

  const perDay = useMemo(
    () =>
      days.map((d, i) => {
        const t = emptyTally();
        for (const r of rows) add(t, r.cells[i].c, r.cells[i].rec);
        return { d, label: `${DAY[weekday(d)]} ${d.slice(8)}`, t, rate: d > today ? null : rate(t) };
      }),
    [rows, days, today],
  );

  const total = useMemo(() => {
    const t = emptyTally();
    for (const r of rows) {
      t.employees++;
      for (const k of ["working", "present", "half", "absent", "leave", "late", "notMarked", "minutes"] as const) t[k] += r.t[k];
    }
    return t;
  }, [rows]);

  const byDept = useMemo(() => {
    const m = new Map<string, Tally>();
    for (const r of rows) {
      const k = L.dept(r.e.department_id);
      const t = m.get(k) ?? emptyTally();
      t.employees++;
      for (const key of ["working", "present", "half", "absent", "leave", "late", "notMarked", "minutes"] as const) t[key] += r.t[key];
      m.set(k, t);
    }
    return [...m.entries()].sort((a, b) => b[1].employees - a[1].employees);
  }, [rows, L]);

  const t = search.trim().toLowerCase();
  const visible = rows.filter((r) => !t || r.e.full_name.toLowerCase().includes(t) || r.e.employee_code.toLowerCase().includes(t));
  const range = `${fmtDate(start)} – ${fmtDate(end)}`;
  const deptHeaders = ["Department", "Employees", "Present days", "Half days", "Absent days", "Leave days", "Late marks", "Not marked", "Attendance %"];
  const deptRows = byDept.map(([name, x]) => [name, x.employees, x.present, x.half, x.absent, x.leave, x.late, x.notMarked, pct(rate(x))] as (string | number)[]);
  const totalRow = ["Total", total.employees, total.present, total.half, total.absent, total.leave, total.late, total.notMarked, pct(rate(total))];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Attendance" value={pct(rate(total))} icon={Percent} tone="blue" loading={loading} hint={`${fmtDate(start).slice(0, 6)} – ${fmtDate(end).slice(0, 6)}`} />
        <StatCard label="Present days" value={total.present + total.half / 2} icon={UserCheck} tone="green" loading={loading} hint={`${total.employees} employees`} />
        <StatCard label="Absent days" value={total.absent} icon={UserX} tone="red" loading={loading} />
        <StatCard label="Leave days" value={total.leave} icon={UserMinus} tone="violet" loading={loading} />
        <StatCard label="Late marks" value={total.late} icon={Clock} tone="amber" loading={loading} />
        <StatCard label="Not marked" value={total.notMarked} icon={AlertTriangle} tone="slate" loading={loading} hint="Days with no entry" />
      </div>

      <Section
        title={`Weekly attendance report · ${range}`}
        description="P present · HD half day · A absent · L leave · H holiday · WO week off · – not marked · · upcoming"
        contentClassName="p-0"
        actions={
          <ExportMenu
            entity="weekly attendance report"
            disabled={!rows.length}
            onExcel={() =>
              exportExcel(`attendance-weekly-${start}`, [
                {
                  name: "Employees",
                  rows: rows.map((r) => {
                    const o: Record<string, string | number> = { "Employee ID": r.e.employee_code, Name: r.e.full_name, Department: L.dept(r.e.department_id) };
                    r.cells.forEach((x) => (o[`${DAY[weekday(x.d)]} ${x.d.slice(8)}`] = CODE[x.c] ?? ""));
                    Object.assign(o, { P: r.t.present, HD: r.t.half, A: r.t.absent, L: r.t.leave, Late: r.t.late, "Not marked": r.t.notMarked, Hours: fmtMinutes(r.t.minutes), "Attendance %": pct(rate(r.t)) });
                    return o;
                  }),
                },
                { name: "Departments", rows: [...deptRows, totalRow].map((r) => Object.fromEntries(deptHeaders.map((h, i) => [h, r[i]]))) },
                { name: "Days", rows: perDay.map((p) => ({ Day: fmtDate(p.d), Present: p.t.present, "Half day": p.t.half, Absent: p.t.absent, "On leave": p.t.leave, Late: p.t.late, "Not marked": p.t.notMarked, "Attendance %": pct(p.rate) })) },
              ])
            }
            onPdf={() =>
              exportTablePdf({
                filename: `attendance-weekly-${start}`,
                title: "WEEKLY ATTENDANCE REPORT",
                subtitle: range,
                company,
                landscape: true,
                columns: ["ID", "Name", ...days.map((d) => `${DAY[weekday(d)]} ${d.slice(8)}`), "P", "HD", "A", "L", "Late", "%"],
                rows: rows.map((r) => [r.e.employee_code, r.e.full_name, ...r.cells.map((x) => (CODE[x.c] === "–" ? "-" : CODE[x.c] ?? "")), r.t.present, r.t.half, r.t.absent, r.t.leave, r.t.late, pct(rate(r.t))]),
                summary: [
                  ["Attendance", pct(rate(total))],
                  ["Present days", String(total.present + total.half / 2)],
                  ["Absent days", String(total.absent)],
                  ["Leave days", String(total.leave)],
                  ["Late marks", String(total.late)],
                  ["Not marked", String(total.notMarked)],
                ],
              })
            }
          />
        }
      >
        <div className="grid grid-cols-1 items-end gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Week (Monday – Sunday)">
            <div className="flex gap-1.5">
              <Button variant="outline" size="icon" className="shrink-0" onClick={() => setStart(addDays(start, -7))} aria-label="Previous week">
                <ChevronLeft />
              </Button>
              <Input type="date" value={start} onChange={(e) => e.target.value && setStart(weekStart(e.target.value))} aria-label="Any date in the week" />
              <Button variant="outline" size="icon" className="shrink-0" onClick={() => setStart(addDays(start, 7))} disabled={addDays(start, 7) > today} aria-label="Next week">
                <ChevronRight />
              </Button>
            </div>
          </Field>
          <Field label="Department">
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
          </Field>
          <Field label="Search">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or employee ID" />
          </Field>
          <Button variant="outline" onClick={() => setStart(weekStart(today))} disabled={start === weekStart(today)}>
            This week
          </Button>
        </div>

        {error ? (
          <ErrorState error={error} retry={retry} className="m-4" />
        ) : loading ? (
          <LoadingState />
        ) : (
          <>
            <div className="scrollbar-thin max-h-[60vh] overflow-auto border-b">
              <table className="w-full min-w-[52rem] border-collapse text-xs">
                <thead className="sticky top-0 z-20 bg-muted">
                  <tr>
                    <th className="sticky left-0 z-30 min-w-[13rem] bg-muted px-3 py-2 text-left font-semibold">Employee</th>
                    {days.map((d) => (
                      <th key={d} className={cn("px-1 py-1.5 text-center font-medium", (weekday(d) === 0 || L.holidaySet.has(d)) && "text-red-500")}>
                        <div>{DAY[weekday(d)]}</div>
                        <div className="text-[10px] font-normal opacity-70">{d.slice(8)}</div>
                      </th>
                    ))}
                    {["P", "HD", "A", "L", "Late", "Hours", "%"].map((h) => (
                      <th key={h} className="bg-secondary px-1.5 text-center font-semibold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.e.id} className="border-b hover:bg-muted/40">
                      <td className="sticky left-0 z-10 bg-card px-3 py-1.5">
                        <p className="truncate font-medium">{r.e.full_name}</p>
                        <p className="truncate text-[10px] text-muted-foreground">{r.e.employee_code} · {L.dept(r.e.department_id)}</p>
                      </td>
                      {r.cells.map((x) => (
                        <td key={x.d} className="p-0.5 text-center">
                          <span
                            className={cn("flex h-6 items-center justify-center rounded text-[10px] font-semibold", CELL_STYLE[x.c])}
                            title={`${fmtDate(x.d)} · ${LABEL(x.c)}${x.rec?.check_in ? ` · in ${timeOf(x.rec.check_in)}` : ""}${x.rec?.check_out ? ` · out ${timeOf(x.rec.check_out)}` : ""}${(x.rec?.late_minutes ?? 0) > 0 ? ` · late ${x.rec!.late_minutes}m` : ""}`}
                          >
                            {CODE[x.c]}
                            {(x.rec?.late_minutes ?? 0) > 0 && <span className="ml-0.5 text-amber-600">•</span>}
                          </span>
                        </td>
                      ))}
                      <td className="text-center font-semibold text-emerald-700 tabular dark:text-emerald-400">{r.t.present}</td>
                      <td className="text-center tabular">{r.t.half}</td>
                      <td className="text-center text-red-600 tabular">{r.t.absent}</td>
                      <td className="text-center tabular">{r.t.leave}</td>
                      <td className="text-center text-amber-600 tabular">{r.t.late}</td>
                      <td className="text-center tabular">{r.t.minutes ? fmtMinutes(r.t.minutes) : "—"}</td>
                      <td className="text-center font-medium tabular">{pct(rate(r.t))}</td>
                    </tr>
                  ))}
                  {!visible.length && (
                    <tr>
                      <td colSpan={days.length + 8} className="py-10 text-center text-sm text-muted-foreground">No employees match these filters.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <DeptTable headers={deptHeaders} rows={deptRows} total={totalRow} />
          </>
        )}
      </Section>

      <ChartCard
        title="Attendance by day"
        description="Present (half day = ½) as a share of employees on a working day, leave excluded"
        table={{ columns: ["Day", "Attendance %", "Present", "Absent", "On leave", "Late", "Not marked"], rows: perDay.map((p) => [fmtDate(p.d), pct(p.rate), p.t.present + p.t.half / 2, p.t.absent, p.t.leave, p.t.late, p.t.notMarked]) }}
      >
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={perDay} margin={{ left: -14, right: 8, top: 8, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} />
              <YAxis domain={[0, 100]} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}%`} />
              <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <ChartTooltip {...(p as object)} format={(v) => `${v}%`} />} />
              <Bar dataKey="rate" name="Attendance" fill="var(--brand-blue)" radius={[4, 4, 0, 0]} maxBarSize={36} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </ChartCard>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function DeptTable({ headers, rows, total }: { headers: string[]; rows: (string | number)[][]; total: (string | number)[] }) {
  return (
    <div className="scrollbar-thin overflow-x-auto border-b">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            {headers.map((h, i) => (
              <th key={h} className={cn("px-3 py-2 text-xs font-semibold text-muted-foreground", i ? "text-right" : "text-left")}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={String(r[0])} className="border-t">
              {r.map((v, i) => (
                <td key={i} className={cn("px-3 py-1.5 tabular", i ? "text-right" : "font-medium")}>{v}</td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={headers.length} className="py-6 text-center text-sm text-muted-foreground">No employees.</td>
            </tr>
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot className="bg-muted/50 font-semibold">
            <tr className="border-t">
              {total.map((v, i) => (
                <td key={i} className={cn("px-3 py-1.5 tabular", i ? "text-right" : "")}>{v}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
