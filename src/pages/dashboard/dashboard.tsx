import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Briefcase, CakeSlice, CalendarCheck2, CalendarClock, CalendarX2, ClipboardList, Clock, Hourglass, IndianRupee, LogIn, LogOut, Megaphone, Plane,
  PartyPopper, UserCheck, UserMinus, UserPlus, Users, Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { AXIS, ChartCard, ChartTooltip } from "@/components/common/chart-card";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { EmptyState, ErrorState, LoadingState, Section, STAT_TONES, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f, type DirectoryEntry } from "@/data";
import type { Attendance, AuditLog } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { describeAudit } from "@/lib/activity";
import { ACTIVE_STATUSES } from "@/lib/constants";
import { addDays, addMonths, eachDay, fmtDate, fmtMinutes, fmtMoney, fmtMoneyCompact, fmtMonth, fmtTime, monthEnd, monthStart, parseISODate, timeAgo, todayISO, weekday } from "@/lib/format";
import { cn } from "@/lib/utils";
import { checkIn, checkOut, todayRecord } from "@/services/attendance";

const isActive = (s: string) => (ACTIVE_STATUSES as readonly string[]).includes(s);

export function DashboardPage() {
  const { can, isSelfOnly } = useAuth();
  if (isSelfOnly || !can("dashboard", "view")) return <SelfDashboard />;
  return <AdminDashboard />;
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/* ------------------------------------------------------------------ */
/* Check-in widget (shared by both dashboards)                         */
/* ------------------------------------------------------------------ */

export function CheckInCard({ compact }: { compact?: boolean }) {
  const { employee, company } = useAuth();
  const L = useLookups();
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const rec = useQuery({ queryKey: ["attendance", "today", employee?.id], queryFn: () => todayRecord(employee!.id), enabled: !!employee });
  const doIn = useAction(() => checkIn(company!, employee!), { success: "Checked in. Have a productive day!" });
  const doOut = useAction(() => checkOut(company!, employee!), { success: "Checked out. See you tomorrow!" });
  if (!employee || !company) return null;
  const r = rec.data;
  const shift = L.shift(employee.shift_id);
  const live = r?.check_in && !r.check_out ? Math.round((now.getTime() - new Date(r.check_in).getTime()) / 60000) : r?.work_minutes ?? 0;
  const webOn = company.settings.attendance.allow_web_checkin !== false;
  return (
    <div className={cn("rounded-2xl bg-white/[0.08] p-4 ring-1 ring-white/15 backdrop-blur", compact && "p-3")}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs text-blue-100/70">{now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" })}</p>
          <p className="text-2xl font-semibold tabular">{now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</p>
          <p className="text-xs text-blue-100/70">{shift ? `${shift.name} · ${shift.start_time.slice(0, 5)}–${shift.end_time.slice(0, 5)}` : "No shift assigned"}</p>
        </div>
        <div className="text-right">
          {r?.status === "on_leave" ? (
            <p className="rounded-full bg-violet-400/20 px-3 py-1 text-sm">On leave today</p>
          ) : !r?.check_in ? (
            <Button onClick={() => doIn.mutate(undefined)} disabled={doIn.isPending || !webOn} className="bg-emerald-500 text-white hover:bg-emerald-600">
              <LogIn /> Check in
            </Button>
          ) : !r.check_out ? (
            <Button onClick={() => doOut.mutate(undefined)} disabled={doOut.isPending} className="bg-amber-500 text-white hover:bg-amber-600">
              <LogOut /> Check out
            </Button>
          ) : (
            <p className="rounded-full bg-emerald-400/20 px-3 py-1 text-sm">Day complete ✓</p>
          )}
          <p className="mt-2 text-xs text-blue-100/80">
            {r?.check_in ? `In ${fmtTime(r.check_in)}${r.check_out ? ` · Out ${fmtTime(r.check_out)}` : ""}` : webOn ? "Not checked in yet" : "Web check-in disabled"}
          </p>
          {r?.check_in && <p className="text-xs text-blue-100/80">Worked {fmtMinutes(live)}{(r.late_minutes ?? 0) > 0 ? ` · Late ${r.late_minutes}m` : ""}</p>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Admin dashboard                                                     */
/* ------------------------------------------------------------------ */

function useDashboardData() {
  const { can } = useAuth();
  const today = todayISO();
  const trendFrom = monthStart(addMonths(today, -5));
  return useQuery({
    queryKey: ["dashboard", today],
    queryFn: async () => {
      const [emps, att, leaves, tasks, runs, audit, ann, structs] = await Promise.all([
        db.list("employees"),
        db.list("attendance", { filters: [f.gte("date", trendFrom), f.lte("date", today)] }),
        db.list("leave_requests", { filters: [f.in("status", ["pending", "manager_approved", "approved"]), f.gte("to_date", addDays(today, -1))] }),
        can("tasks", "view") ? db.list("tasks", { filters: [f.in("status", ["todo", "in_progress", "review"])] }) : Promise.resolve({ rows: [], count: 0 }),
        can("payroll", "view") ? db.list("payroll", { order: [{ col: "month", asc: false }], limit: 6 }) : Promise.resolve({ rows: [], count: 0 }),
        db.list("audit_logs", { order: [{ col: "created_at", asc: false }], limit: 12 }),
        db.list("announcements", { order: [{ col: "published_at", asc: false }], limit: 5 }),
        can("payroll", "view") ? db.list("salary_structures", { filters: [f.eq("is_current", true)] }) : Promise.resolve({ rows: [], count: 0 }),
      ]);
      return { emps: emps.rows, att: att.rows, leaves: leaves.rows, tasks: tasks.rows, runs: runs.rows, audit: audit.rows, ann: ann.rows, structs: structs.rows };
    },
    refetchInterval: 60_000,
  });
}

function AdminDashboard() {
  const { user, employee, company, can } = useAuth();
  const L = useLookups();
  const nav = useNavigate();
  const q = useDashboardData();
  const today = todayISO();

  const m = useMemo(() => {
    if (!q.data) return null;
    const { emps, att, leaves, tasks, runs, structs } = q.data;
    const active = emps.filter((e) => isActive(e.status));
    const activeIds = new Set(active.map((e) => e.id));
    const todayAtt = att.filter((a) => a.date === today && activeIds.has(a.employee_id));
    const present = todayAtt.filter((a) => a.status === "present" || a.status === "half_day").length;
    const onLeaveIds = new Set(leaves.filter((l) => l.status === "approved" && l.from_date <= today && l.to_date >= today).map((l) => l.employee_id));
    todayAtt.filter((a) => a.status === "on_leave").forEach((a) => onLeaveIds.add(a.employee_id));
    const isOff = company!.settings.weekly_offs.includes(weekday(today)) || L.holidaySet.has(today);
    const markedAbsent = todayAtt.filter((a) => a.status === "absent").length;
    const notIn = isOff ? 0 : Math.max(0, active.filter((e) => e.date_of_joining <= today).length - present - onLeaveIds.size - markedAbsent);
    const month = monthStart(today);
    const yearStart = today.slice(0, 4) + "-01-01";
    const joiners = emps.filter((e) => e.date_of_joining >= month && e.date_of_joining <= today);
    const resigned = emps.filter((e) => e.date_of_exit && e.date_of_exit >= yearStart && ["resigned", "terminated", "absconding"].includes(e.status));
    const latestRun = runs[0];
    const monthlyPayroll = latestRun ? latestRun.total_net : structs.filter((s) => activeIds.has(s.employee_id)).reduce((a, s) => a + s.net_monthly, 0);
    const pendingLeaves = leaves.filter((l) => l.status === "pending" || l.status === "manager_approved").length;

    // Department-wise (active)
    const byDept = new Map<string, number>();
    for (const e of active) byDept.set(L.dept(e.department_id), (byDept.get(L.dept(e.department_id)) ?? 0) + 1);
    const dept = [...byDept.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

    // Attendance trend: % of marked working-day records that are present (half day = 0.5)
    const trend = Array.from({ length: 6 }, (_, k) => monthStart(addMonths(today, k - 5))).map((ms) => {
      const recs = att.filter((a) => a.date >= ms && a.date <= monthEnd(ms) && a.status !== "holiday" && a.status !== "week_off");
      const p = recs.reduce((s, a) => s + (a.status === "present" ? 1 : a.status === "half_day" ? 0.5 : 0), 0);
      return { month: ms, label: fmtMonth(ms), // null (a gap in the line) when nothing was recorded, so "no data" never reads as 0% attendance
      rate: recs.length ? Math.round((p / recs.length) * 1000) / 10 : null, records: recs.length };
    });

    // Growth: headcount at each month end (12 months) + joiners / leavers
    const growth = Array.from({ length: 12 }, (_, k) => monthStart(addMonths(today, k - 11))).map((ms) => {
      const me = ms === month ? today : monthEnd(ms);
      return {
        month: ms,
        label: fmtMonth(ms),
        headcount: emps.filter((e) => e.date_of_joining <= me && (!e.date_of_exit || e.date_of_exit > me)).length,
        joiners: emps.filter((e) => e.date_of_joining >= ms && e.date_of_joining <= me).length,
        leavers: emps.filter((e) => e.date_of_exit && e.date_of_exit >= ms && e.date_of_exit <= me).length,
      };
    });

    // Birthdays & anniversaries in the next 30 days
    const upcoming = eachDay(today, addDays(today, 30));
    const md = new Map(upcoming.map((d) => [d.slice(5), d]));
    const celebrations = [
      ...L.directory.filter((e) => isActive(e.status) && e.birth_day && md.has(e.birth_day)).map((e) => ({ e, date: md.get(e.birth_day!)!, kind: "birthday" as const, years: 0 })),
      ...L.directory
        .filter((e) => isActive(e.status) && e.date_of_joining && md.has(e.date_of_joining.slice(5)) && e.date_of_joining.slice(0, 4) < today.slice(0, 4))
        .map((e) => ({ e, date: md.get(e.date_of_joining!.slice(5))!, kind: "anniversary" as const, years: Number(md.get(e.date_of_joining!.slice(5))!.slice(0, 4)) - Number(e.date_of_joining!.slice(0, 4)) })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    return {
      total: emps.length, active: active.length, present, absent: markedAbsent + notIn, notIn, onLeave: onLeaveIds.size, joiners, resigned, monthlyPayroll, latestRun,
      pendingLeaves, pendingTasks: tasks.length, overdueTasks: tasks.filter((t) => t.due_date && t.due_date < today).length, dept, trend, growth, celebrations, isOff,
      todayAtt, onLeaveIds,
    };
  }, [q.data, L, today, company]);

  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!m || !q.data) return <LoadingState label="Building your dashboard…" />;

  const growthLast = m.growth[m.growth.length - 1];
  const growthFirst = m.growth[0];
  const attPct = m.active ? Math.round((m.present / m.active) * 100) : 0;
  const quick = "h-7 border-white/25 bg-white/10 px-2.5 text-xs text-white hover:bg-white/20 hover:text-white";

  return (
    // One screen on laptops and desktops, like a Power BI report: title bar, KPI strip and two
    // rows of panels sharing the remaining height (100dvh − header 4rem − page padding 3rem).
    // Phones and tablets scroll as usual.
    <div className="flex flex-col gap-3 lg:h-[calc(100dvh-7rem)] lg:min-h-[30rem]">
      <div className="bg-hero flex shrink-0 flex-col gap-2 rounded-xl px-4 py-2 text-white shadow-md shadow-blue-900/15 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight">
            {greeting()}, {user?.full_name.split(" ")[0]} 👋
          </h1>
          <p className="truncate text-xs text-blue-100/80">
            {fmtDate(today, "long")} · {m.isOff ? "Holiday / weekly off" : `${m.present} of ${m.active} active employees at work`}
            {m.pendingLeaves > 0 && ` · ${m.pendingLeaves} leave request(s) waiting`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {can("employees", "add") && (
            <Button size="sm" className="h-7 bg-white px-2.5 text-xs text-[#172554] hover:bg-blue-50" onClick={() => nav("/employees/new")}>
              <UserPlus /> Add Employee
            </Button>
          )}
          {can("attendance", "edit") && (
            <Button size="sm" variant="outline" className={quick} onClick={() => nav("/attendance")}>
              <CalendarCheck2 /> Attendance
            </Button>
          )}
          {can("leave", "approve") && (
            <Button size="sm" variant="outline" className={quick} onClick={() => nav("/leave")}>
              <Plane /> Leave approvals
            </Button>
          )}
          {can("payroll", "add") && (
            <Button size="sm" variant="outline" className={quick} onClick={() => nav("/payroll")}>
              <Wallet /> Run payroll
            </Button>
          )}
          {employee && <CheckInInline />}
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-10">
        <KpiTile label="Total employees" value={m.total} icon={Users} tone="navy" hint={`${m.total - m.active} inactive / exited`} onClick={() => nav("/employees")} short={`${m.total - m.active} exited`} />
        <KpiTile label="Active employees" value={m.active} icon={UserCheck} tone="green" hint="Active, probation & notice" short="Incl. probation" onClick={() => nav("/employees?status=current")} />
        <KpiTile label="Present today" value={m.present} icon={CalendarCheck2} tone="blue" hint={m.isOff ? "Holiday / week off" : `${attPct}% attendance`} short={m.isOff ? "Holiday" : `${attPct}%`} onClick={() => nav("/attendance")} />
        <KpiTile label="Absent today" value={m.absent} icon={CalendarX2} tone="red" hint={m.notIn ? `${m.notIn} not checked in yet` : "Marked absent"} short={m.notIn ? `${m.notIn} not in yet` : "Marked"} onClick={() => nav("/attendance")} />
        <KpiTile label="On leave" value={m.onLeave} icon={Plane} tone="violet" hint="Approved leave today" short="Approved" onClick={() => nav("/leave")} />
        <KpiTile label="New joiners" value={m.joiners.length} icon={UserPlus} tone="cyan" hint={fmtMonth(today, true)} short={fmtMonth(today)} onClick={() => nav("/employees")} />
        <KpiTile label="Resigned / exited" value={m.resigned.length} icon={UserMinus} tone="slate" hint={`Since 1 Jan ${today.slice(0, 4)}`} short={`In ${today.slice(0, 4)}`} onClick={() => nav(can("exit", "view") ? "/exit" : "/employees")} />
        {can("payroll", "view") ? (
          <KpiTile
            label="Monthly payroll"
            value={fmtMoneyCompact(m.monthlyPayroll)}
            icon={IndianRupee}
            tone="green"
            hint={m.latestRun ? `${fmtMonth(m.latestRun.month)} · net ${m.latestRun.status}` : "Current salary structures"}
            short={m.latestRun ? `${fmtMonth(m.latestRun.month)} run` : "Salary structures"}
            onClick={() => nav("/payroll")}
          />
        ) : (
          <KpiTile label="Departments" value={m.dept.length} icon={Briefcase} tone="green" hint="With active employees" />
        )}
        <KpiTile label="Pending leave approvals" value={m.pendingLeaves} icon={Hourglass} tone="amber" hint="Manager + HR queue" short="Manager + HR" onClick={() => nav("/leave")} />
        <KpiTile label="Pending tasks" value={m.pendingTasks} icon={ClipboardList} tone="blue" hint={m.overdueTasks ? `${m.overdueTasks} overdue` : "None overdue"} short={m.overdueTasks ? `${m.overdueTasks} overdue` : "On time"} onClick={() => nav("/tasks")} />
      </div>

      <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-2 lg:grid-cols-3 lg:grid-rows-[minmax(8rem,1fr)_minmax(8rem,1fr)]">
        <ChartCard
          fill
          dense
          className="lg:row-span-2"
          title="Department-wise employees"
          description="Active headcount by department"
          table={{ columns: ["Department", "Employees"], rows: m.dept.map((d) => [d.name, d.count]) }}
        >
          {m.dept.length ? (
            <div className="h-64 lg:h-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={m.dept} layout="vertical" margin={{ left: 0, right: 30, top: 0, bottom: 0 }} barCategoryGap="24%">
                  <CartesianGrid horizontal={false} stroke="var(--chart-grid)" />
                  <XAxis type="number" hide allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={96} interval={0} tick={{ ...AXIS, fontSize: 11, fill: "var(--foreground)" }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <ChartTooltip {...(p as object)} format={(v) => `${v} employees`} />} />
                  <Bar dataKey="count" name="Employees" fill="var(--brand-blue)" radius={[0, 4, 4, 0]} maxBarSize={20} label={{ position: "right", fontSize: 11, fill: "var(--muted-foreground)" }} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState title="No employees yet" className="py-6" />
          )}
        </ChartCard>

        <ChartCard
          fill
          dense
          title="Monthly attendance trend"
          description="Share of marked working days attended (half day = ½)"
          table={{ columns: ["Month", "Attendance %", "Records"], rows: m.trend.map((t) => [fmtMonth(t.month, true), t.rate == null ? "No data" : `${t.rate}%`, t.records]) }}
        >
          {m.trend.every((t) => t.rate == null) ? (
            <div className="flex h-full min-h-24 flex-col items-center justify-center gap-1 px-4 text-center">
              <CalendarCheck2 className="size-6 text-brand-blue" />
              <p className="text-sm font-medium">No attendance recorded yet</p>
              <p className="text-xs text-muted-foreground">The trend appears once attendance is marked or imported.</p>
            </div>
          ) : (
          <div className="h-56 lg:h-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={m.trend} margin={{ left: -14, right: 10, top: 6, bottom: 0 }}>
                <defs>
                  <linearGradient id="attFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--brand-blue)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--brand-blue)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} ticks={[0, 50, 100]} tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}%`} />
                <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }} content={(p) => <ChartTooltip {...(p as object)} format={(v) => `${v}%`} />} />
                <Area type="monotone" dataKey="rate" name="Attendance" stroke="var(--brand-blue)" strokeWidth={2} fill="url(#attFill)" dot={{ r: 3, strokeWidth: 2, fill: "var(--card)" }} activeDot={{ r: 5 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          )}
        </ChartCard>

        <ChartCard
          fill
          dense
          title="Headcount"
          description={`At month end · ${growthFirst.headcount} → ${growthLast.headcount} in 12 months`}
          table={{ columns: ["Month", "Headcount"], rows: m.growth.map((g) => [fmtMonth(g.month, true), g.headcount]) }}
        >
          <div className="h-56 lg:h-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={m.growth} margin={{ left: -18, right: 8, top: 6, bottom: 0 }}>
                <defs>
                  <linearGradient id="hcFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--brand-blue)" stopOpacity={0.2} />
                    <stop offset="100%" stopColor="var(--brand-blue)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={14} />
                <YAxis allowDecimals={false} tickCount={3} domain={[(min: number) => Math.max(0, Math.floor(min * 0.9)), (max: number) => Math.ceil(max * 1.05)]} tick={AXIS} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }} content={(p) => <ChartTooltip {...(p as object)} />} />
                <Area type="monotone" dataKey="headcount" name="Headcount" stroke="var(--brand-blue)" strokeWidth={2} fill="url(#hcFill)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard
          fill
          dense
          title="Joiners vs leavers"
          description="Per month, last 12 months"
          actions={
            <span className="flex items-center gap-2.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><span className="size-2.5 rounded-sm" style={{ background: "var(--series-1)" }} /> Joiners</span>
              <span className="inline-flex items-center gap-1"><span className="size-2.5 rounded-sm" style={{ background: "var(--series-2)" }} /> Leavers</span>
            </span>
          }
          table={{ columns: ["Month", "Joiners", "Leavers"], rows: m.growth.map((g) => [fmtMonth(g.month, true), g.joiners, g.leavers]) }}
        >
          <div className="h-56 lg:h-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={m.growth} margin={{ left: -22, right: 8, top: 6, bottom: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={14} />
                <YAxis allowDecimals={false} tickCount={3} tick={AXIS} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={(p) => <ChartTooltip {...(p as object)} />} />
                <Bar dataKey="joiners" name="Joiners" fill="var(--series-1)" radius={[3, 3, 0, 0]} maxBarSize={10} />
                <Bar dataKey="leavers" name="Leavers" fill="var(--series-2)" radius={[3, 3, 0, 0]} maxBarSize={10} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <FeedCard today={<TodayList data={m} />} todayCount={m.onLeaveIds.size + m.todayAtt.filter((a) => (a.late_minutes ?? 0) > 0).length} audit={q.data.audit} celebrations={m.celebrations} announcements={q.data.ann} canAudit={can("audit", "view")} companyName={company?.name} />
      </div>
    </div>
  );
}

/** Compact KPI tile for the one-screen dashboard: the full label always shows (it wraps, never truncates). */
function KpiTile({
  label,
  value,
  icon: I,
  tone,
  hint,
  short,
  onClick,
}: {
  label: string;
  value: ReactNode;
  icon: ComponentType<{ className?: string }>;
  tone: keyof typeof STAT_TONES;
  hint?: string;
  /** Short hint shown on the tile (the full hint is the tooltip). */
  short?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      title={hint ? `${label}: ${hint}` : label}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-xl border bg-card px-3 py-2 text-left shadow-xs transition disabled:cursor-default",
        onClick && "hover:border-brand-blue/40 hover:shadow-sm",
      )}
    >
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br xl:hidden 2xl:flex", STAT_TONES[tone])}>
        <I className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[0.72rem] leading-tight font-medium text-muted-foreground">{label}</span>
        <span className="block text-lg leading-snug font-semibold tracking-tight tabular">{value}</span>
        {hint && (
          <span className="block truncate text-[0.7rem] leading-tight text-muted-foreground">
            {short ?? hint}
          </span>
        )}
      </span>
    </button>
  );
}

/** Check-in / check-out in the dashboard title bar (HR users who are employees too). */
function CheckInInline() {
  const { employee, company } = useAuth();
  const rec = useQuery({ queryKey: ["attendance", "today", employee?.id], queryFn: () => todayRecord(employee!.id), enabled: !!employee });
  const doIn = useAction(() => checkIn(company!, employee!), { success: "Checked in. Have a productive day!" });
  const doOut = useAction(() => checkOut(company!, employee!), { success: "Checked out. See you tomorrow!" });
  if (!employee || !company) return null;
  const r = rec.data;
  const webOn = company.settings.attendance.allow_web_checkin !== false;
  const btn = "h-7 px-2.5 text-xs text-white";
  if (r?.status === "on_leave") return <span className="rounded-full bg-violet-400/25 px-2.5 py-1 text-xs">On leave today</span>;
  if (!r?.check_in)
    return (
      <Button size="sm" className={cn(btn, "bg-emerald-500 hover:bg-emerald-600")} onClick={() => doIn.mutate(undefined)} disabled={doIn.isPending || !webOn} title={webOn ? undefined : "Web check-in disabled"}>
        <LogIn /> Check in
      </Button>
    );
  if (!r.check_out)
    return (
      <Button size="sm" className={cn(btn, "bg-amber-500 hover:bg-amber-600")} onClick={() => doOut.mutate(undefined)} disabled={doOut.isPending} title={`In since ${fmtTime(r.check_in)}`}>
        <LogOut /> Check out
      </Button>
    );
  return <span className="rounded-full bg-emerald-400/25 px-2.5 py-1 text-xs">Day complete ✓</span>;
}

function TodayList({ data }: { data: { todayAtt: Attendance[]; onLeaveIds: Set<string> } }) {
  const L = useLookups();
  const late = data.todayAtt.filter((a) => (a.late_minutes ?? 0) > 0).sort((a, b) => (b.late_minutes ?? 0) - (a.late_minutes ?? 0));
  const leave = [...data.onLeaveIds];
  return (
    <div className="divide-y">
      <div className="px-4 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
          <Plane className="size-3.5" /> On leave ({leave.length})
        </p>
        {leave.length ? (
          <div className="space-y-1.5">
            {leave.map((id) => (
              <EmployeeCell key={id} id={id} size={24} />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nobody is on leave today.</p>
        )}
      </div>
      <div className="px-4 py-2.5">
        <p className="mb-1.5 flex items-center gap-1.5 text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
          <Clock className="size-3.5" /> Late arrivals ({late.length})
        </p>
        {late.length ? (
          <div className="space-y-1.5">
            {late.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-2">
                <EmployeeCell id={a.employee_id} size={24} sub={`In ${fmtTime(a.check_in)}`} />
                <StatusBadge status="late" label={`${a.late_minutes}m late`} />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No late arrivals recorded.</p>
        )}
      </div>
      <div className="px-4 py-2.5 text-xs text-muted-foreground">Shift timings: {L.shifts.map((s) => `${s.code ?? s.name} ${s.start_time.slice(0, 5)}`).join(" · ") || "—"}</div>
    </div>
  );
}

type FeedTab = "today" | "activity" | "celebrations" | "news";

/** Recent activity, celebrations and announcements in one card (switchable), so the dashboard stays one screen. */
function FeedCard({
  today: todayContent,
  todayCount,
  audit,
  celebrations,
  announcements,
  canAudit,
  companyName,
}: {
  today: ReactNode;
  todayCount: number;
  audit: AuditLog[];
  celebrations: { e: DirectoryEntry; date: string; kind: "birthday" | "anniversary"; years: number }[];
  announcements: { id: string; title: string; body: string; priority: string; is_pinned: boolean; published_at: string; expires_at: string | null }[];
  canAudit: boolean;
  companyName?: string;
}) {
  const L = useLookups();
  const today = todayISO();
  const [tab, setTab] = useState<FeedTab>("today");
  const news = announcements.filter((a) => !a.expires_at || a.expires_at >= today).sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned));
  const tabs: { key: FeedTab; label: string; n: number }[] = [
    { key: "today", label: "Today", n: todayCount },
    { key: "activity", label: "Activity", n: audit.length },
    { key: "celebrations", label: "Celebrations", n: celebrations.length },
    { key: "news", label: "News", n: news.length },
  ];
  return (
    <Section
      fill
      dense
      title={
        <span className="flex items-center gap-1" role="tablist" aria-label="Dashboard feed">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn("rounded-md px-2 py-0.5 text-sm transition", tab === t.key ? "bg-secondary font-semibold text-foreground" : "font-medium text-muted-foreground hover:text-foreground")}
            >
              {t.label}
              {t.n > 0 && <span className="ml-1 text-[0.7rem] text-muted-foreground tabular">{t.n}</span>}
            </button>
          ))}
        </span>
      }
      actions={
        tab === "activity" && canAudit ? (
          <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
            <Link to="/audit">View all</Link>
          </Button>
        ) : tab === "news" ? (
          <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
            <Link to="/me/holidays">All</Link>
          </Button>
        ) : undefined
      }
      contentClassName="scrollbar-thin max-h-80 overflow-auto p-0 lg:max-h-none"
    >
      {tab === "today" && todayContent}
      {tab === "activity" &&
        (audit.length ? (
          <ul className="divide-y">
            {audit.map((l) => {
              const a = describeAudit(l);
              return (
                <li key={l.id} className="flex gap-2.5 px-4 py-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand-blue" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.8rem] font-medium">{a.title}</p>
                    <p className="truncate text-[0.7rem] text-muted-foreground">{[l.employee_id ? L.empName(l.employee_id) : null, a.detail].filter(Boolean).join(" · ") || "—"}</p>
                  </div>
                  <span className="shrink-0 text-[0.68rem] text-muted-foreground">{timeAgo(l.created_at)}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState title="No activity yet" className="py-6" />
        ))}
      {tab === "celebrations" &&
        (celebrations.length ? (
          <ul className="divide-y">
            {celebrations.map((c) => (
              <li key={c.e.id + c.kind} className="flex items-center gap-2.5 px-4 py-2">
                <EmployeeAvatar name={c.e.full_name} photo={c.e.photo_url} size={26} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.8rem] font-medium">{c.e.full_name}</p>
                  <p className="text-[0.7rem] text-muted-foreground">{c.kind === "birthday" ? "Birthday" : `${c.years} year${c.years > 1 ? "s" : ""} at ${companyName ?? "the company"}`}</p>
                </div>
                <span className={cn("flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-medium", c.date === today ? "bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300" : "bg-muted text-muted-foreground")}>
                  {c.kind === "birthday" ? <CakeSlice className="size-3" /> : <PartyPopper className="size-3" />}
                  {c.date === today ? "Today" : fmtDate(c.date).slice(0, 6)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={CakeSlice} title="No celebrations in the next 30 days" className="py-6" />
        ))}
      {tab === "news" &&
        (news.length ? (
          <ul className="divide-y">
            {news.map((a) => (
              <li key={a.id} className="px-4 py-2">
                <div className="flex items-center gap-2">
                  <Megaphone className="size-3.5 shrink-0 text-brand-blue" />
                  <p className="truncate text-[0.8rem] font-medium">{a.title}</p>
                  {a.priority !== "normal" && <StatusBadge status={a.priority} className="ml-auto" />}
                </div>
                <p className="mt-0.5 line-clamp-2 text-[0.7rem] text-muted-foreground">{a.body}</p>
                <p className="mt-0.5 text-[0.68rem] text-muted-foreground/80">{timeAgo(a.published_at)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={Megaphone} title="No announcements" className="py-6" />
        ))}
    </Section>
  );
}

function Announcements({ rows }: { rows: { id: string; title: string; body: string; priority: string; is_pinned: boolean; published_at: string; expires_at: string | null }[] }) {
  const today = todayISO();
  const list = rows.filter((a) => !a.expires_at || a.expires_at >= today).sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned));
  return (
    <Section title="Announcements" description="Company news" actions={<Button variant="ghost" size="sm" asChild><Link to="/me/holidays">All</Link></Button>} contentClassName="p-0">
      {list.length ? (
        <ul className="divide-y">
          {list.slice(0, 4).map((a) => (
            <li key={a.id} className="px-5 py-3">
              <div className="flex items-center gap-2">
                <Megaphone className="size-3.5 shrink-0 text-brand-blue" />
                <p className="truncate text-sm font-medium">{a.title}</p>
                {a.priority !== "normal" && <StatusBadge status={a.priority} className="ml-auto" />}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{a.body}</p>
              <p className="mt-1 text-[11px] text-muted-foreground/80">{timeAgo(a.published_at)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={Megaphone} title="No announcements" />
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Employee self-service dashboard                                     */
/* ------------------------------------------------------------------ */

function SelfDashboard() {
  const { user, employee } = useAuth();
  const L = useLookups();
  const nav = useNavigate();
  const today = todayISO();
  const year = Number(today.slice(0, 4));
  const q = useQuery({
    queryKey: ["self-dashboard", employee?.id, today],
    enabled: !!employee,
    queryFn: async () => {
      const id = employee!.id;
      const [bal, tasks, slips, ann, leaves, att] = await Promise.all([
        db.list("leave_balances", { filters: [f.eq("employee_id", id), f.eq("year", year)] }),
        db.list("tasks", { filters: [f.eq("employee_id", id), f.in("status", ["todo", "in_progress", "review"])], order: [{ col: "due_date" }] }),
        db.list("payslips", { filters: [f.eq("employee_id", id)], order: [{ col: "month", asc: false }], limit: 1 }),
        db.list("announcements", { order: [{ col: "published_at", asc: false }], limit: 5 }),
        db.list("leave_requests", { filters: [f.eq("employee_id", id)], order: [{ col: "created_at", asc: false }], limit: 4 }),
        db.list("attendance", { filters: [f.eq("employee_id", id), f.gte("date", monthStart(today))] }),
      ]);
      return { bal: bal.rows, tasks: tasks.rows, slip: slips.rows[0], ann: ann.rows, leaves: leaves.rows, att: att.rows };
    },
  });

  if (!employee)
    return (
      <EmptyState icon={Users} title={`Welcome, ${user?.full_name ?? ""}`} description="Your login isn't linked to an employee record. Contact HR to link your profile." className="py-24" />
    );
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const upcomingHolidays = L.holidays.filter((h) => h.date >= today).slice(0, 4);
  const presentThisMonth = d?.att.filter((a) => a.status === "present").length ?? 0;
  const lateThisMonth = d?.att.filter((a) => (a.late_minutes ?? 0) > 0).length ?? 0;

  return (
    <div className="space-y-6">
      <div className="bg-hero relative overflow-hidden rounded-2xl p-6 text-white shadow-lg shadow-blue-900/20 md:p-8">
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-4">
            <EmployeeAvatar name={employee.full_name} photo={employee.photo_url} size={64} className="ring-white/30" />
            <div>
              <p className="text-sm text-blue-100/80">{greeting()},</p>
              <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{employee.full_name}</h1>
              <p className="mt-1 text-sm text-blue-100/80">
                {employee.employee_code} · {L.desig(employee.designation_id)} · {L.dept(employee.department_id)}
              </p>
            </div>
          </div>
          <div className="w-full lg:w-[400px]">
            <CheckInCard />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Present this month" value={presentThisMonth} icon={CalendarCheck2} tone="green" hint={`${lateThisMonth} late mark(s)`} onClick={() => nav("/me/attendance")} />
        <StatCard label="Leave available" value={d ? d.bal.reduce((a, b) => a + b.allocated + b.carried_forward - b.used, 0) : "…"} icon={Plane} tone="violet" hint="All leave types" onClick={() => nav("/me/leave")} />
        <StatCard label="Open tasks" value={d?.tasks.length ?? "…"} icon={ClipboardList} tone="blue" hint={d?.tasks.filter((t) => t.due_date && t.due_date < today).length ? "Some overdue" : "On track"} onClick={() => nav("/me/tasks")} />
        <StatCard label="Last net pay" value={d?.slip ? fmtMoney(d.slip.net_pay) : "—"} icon={Wallet} tone="navy" hint={d?.slip ? fmtMonth(d.slip.month, true) : "No payslip yet"} onClick={() => nav("/me/payslips")} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Section title="Leave balance" actions={<Button size="sm" onClick={() => nav("/me/leave")}><Plane /> Apply leave</Button>}>
          {!d ? (
            <LoadingState />
          ) : d.bal.length ? (
            <div className="space-y-4">
              {d.bal.map((b) => {
                const lt = L.leaveType(b.leave_type_id);
                const total = b.allocated + b.carried_forward;
                const left = total - b.used;
                return (
                  <div key={b.id}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span className="font-medium">{lt?.name ?? "Leave"}</span>
                      <span className="text-muted-foreground tabular">
                        <span className="font-semibold text-foreground">{left}</span> / {total}
                      </span>
                    </div>
                    <Progress value={total ? (left / total) * 100 : 0} />
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState icon={Plane} title="No leave allocated yet" />
          )}
        </Section>

        <Section title="My tasks" actions={<Button variant="ghost" size="sm" asChild><Link to="/me/tasks">View all</Link></Button>} contentClassName="p-0">
          {d?.tasks.length ? (
            <ul className="divide-y">
              {d.tasks.slice(0, 6).map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{t.title}</p>
                    <p className={cn("text-xs", t.due_date && t.due_date < today ? "text-red-600" : "text-muted-foreground")}>{t.due_date ? `Due ${fmtDate(t.due_date)}` : "No due date"}</p>
                  </div>
                  <StatusBadge status={t.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={ClipboardList} title="No open tasks" description="You're all caught up." />
          )}
        </Section>

        <Section title="Upcoming holidays" actions={<Button variant="ghost" size="sm" asChild><Link to="/me/holidays">Calendar</Link></Button>} contentClassName="p-0">
          {upcomingHolidays.length ? (
            <ul className="divide-y">
              {upcomingHolidays.map((h) => {
                const dt = parseISODate(h.date);
                return (
                  <li key={h.id} className="flex items-center gap-3 px-5 py-3">
                    <div className="flex size-11 shrink-0 flex-col items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
                      <span className="text-[10px] font-semibold uppercase">{dt.toLocaleString("en-IN", { month: "short" })}</span>
                      <span className="text-base leading-none font-bold">{dt.getDate()}</span>
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{h.name}</p>
                      <p className="text-xs text-muted-foreground">{dt.toLocaleString("en-IN", { weekday: "long" })}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={CalendarClock} title="No upcoming holidays" />
          )}
        </Section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Recent leave requests" contentClassName="p-0">
          {d?.leaves.length ? (
            <ul className="divide-y">
              {d.leaves.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div>
                    <p className="text-sm font-medium">{L.leaveType(l.leave_type_id)?.name ?? "Leave"} · {l.days} day(s)</p>
                    <p className="text-xs text-muted-foreground">
                      {fmtDate(l.from_date)}
                      {l.to_date !== l.from_date && ` – ${fmtDate(l.to_date)}`}
                    </p>
                  </div>
                  <StatusBadge status={l.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={Plane} title="No leave requests yet" />
          )}
        </Section>
        <Announcements rows={d?.ann ?? []} />
      </div>
    </div>
  );
}
