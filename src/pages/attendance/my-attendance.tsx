import { useEffect, useMemo, useState } from "react";
import { CalendarCheck2, ChevronLeft, ChevronRight, Clock, Fingerprint, LogIn, LogOut, Moon, Sun, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/common/data-table";
import { ErrorState, LoadingState, MiniStat, PageHeader, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { f } from "@/data";
import type { Attendance } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { summarizeMonth, weeklyOffsFor } from "@/lib/attendance";
import { ATTENDANCE_CODES, ATTENDANCE_STATUSES, labelOf } from "@/lib/constants";
import { addMonths, eachDay, fmtDate, fmtMinutes, fmtMonth, monthEnd, monthStart, todayISO, weekday } from "@/lib/format";
import { cn } from "@/lib/utils";
import { checkIn, checkOut } from "@/services/attendance";
import { CELL_STYLE, timeOf } from "./attendance";

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function MyAttendancePage() {
  const { employee, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const now = useNow();
  const today = todayISO();
  const [month, setMonth] = useState(monthStart(today));
  const start = month;
  const end = monthEnd(month);
  const emp = employee!;

  const todayQ = useRows("attendance", { filters: [f.eq("employee_id", emp.id), f.eq("date", today)] });
  const monthQ = useRows("attendance", { filters: [f.eq("employee_id", emp.id), f.gte("date", start), f.lte("date", end)], order: [{ col: "date", asc: false }] });
  const leaves = useRows("leave_requests", { filters: [f.eq("employee_id", emp.id), f.eq("status", "approved")] });

  const rec = todayQ.rows[0] ?? null;
  const shift = L.shift(emp.shift_id);
  const offs = company ? weeklyOffsFor(shift, company.settings) : [0];
  const webAllowed = company?.settings.attendance.allow_web_checkin !== false;

  const doIn = useAction(() => checkIn(actor.company, emp), { success: (r) => `Checked in at ${timeOf(r.check_in)}${(r.late_minutes ?? 0) > 0 ? ` · ${r.late_minutes} min late` : ""}` });
  const doOut = useAction(() => checkOut(actor.company, emp), { success: (r) => `Checked out · worked ${fmtMinutes(r.work_minutes)}` });

  const elapsed = rec?.check_in && !rec.check_out ? Math.max(0, Math.round((now.getTime() - new Date(rec.check_in).getTime()) / 60000)) : rec?.work_minutes ?? 0;

  const summary = useMemo(() => {
    if (!company) return null;
    const paid = new Map(leaves.rows.map((l) => [l.id, L.leaveType(l.leave_type_id)?.is_paid ?? true]));
    return summarizeMonth({
      month: start,
      dateOfJoining: emp.date_of_joining,
      dateOfExit: emp.date_of_exit,
      records: monthQ.rows,
      holidays: L.holidaySet,
      weeklyOffs: offs,
      paidLeave: paid,
      asOf: today,
      unmarkedAs: company.settings.attendance.unmarked_as ?? "absent",
      lateMarksPerHalfDay: company.settings.attendance.late_marks_per_half_day,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthQ.rows, leaves.rows, L.holidaySet, company, start]);

  const byDate = useMemo(() => new Map(monthQ.rows.map((r) => [r.date, r])), [monthQ.rows]);
  const days = eachDay(start, end);
  const lead = weekday(start);
  const greeting = now.getHours() < 12 ? "Good morning" : now.getHours() < 17 ? "Good afternoon" : "Good evening";

  const columns: Column<Attendance>[] = [
    { key: "date", header: "Date", cell: (r) => fmtDate(r.date), sort: (r) => r.date },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(ATTENDANCE_STATUSES, r.status)} /> },
    { key: "in", header: "Check-in", cell: (r) => <span className="tabular">{timeOf(r.check_in) || "—"}</span> },
    { key: "out", header: "Check-out", cell: (r) => <span className="tabular">{timeOf(r.check_out) || "—"}</span> },
    { key: "w", header: "Worked", cell: (r) => <span className="tabular">{r.work_minutes ? fmtMinutes(r.work_minutes) : "—"}</span> },
    { key: "late", header: "Late", cell: (r) => ((r.late_minutes ?? 0) > 0 ? <span className="text-amber-600">{r.late_minutes} min</span> : "—") },
    { key: "src", header: "Source", cell: (r) => <span className="text-xs text-muted-foreground capitalize">{r.source}</span> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader icon={CalendarCheck2} title="My Attendance" description="Check in and out, and track your monthly attendance." />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="bg-hero relative overflow-hidden rounded-2xl p-6 text-white shadow-lg shadow-blue-900/20">
          <div className="absolute -top-16 -right-16 size-56 rounded-full bg-white/5" />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="flex items-center gap-2 text-sm text-blue-100/80">
                {now.getHours() < 17 ? <Sun className="size-4" /> : <Moon className="size-4" />} {greeting}, {emp.full_name.split(" ")[0]}
              </p>
              <p className="mt-1 text-4xl font-semibold tracking-tight tabular">{now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true })}</p>
              <p className="text-sm text-blue-100/80">{fmtDate(today, "long")} · {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][now.getDay()]}</p>
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs ring-1 ring-white/15">
                <Clock className="size-3.5" /> {shift ? `${shift.name} · ${shift.start_time.slice(0, 5)} – ${shift.end_time.slice(0, 5)}` : "No shift assigned"}
              </p>
            </div>
            <div className="flex flex-col items-start gap-3 sm:items-end">
              {todayQ.isLoading ? (
                <div className="h-12 w-40 animate-pulse rounded-xl bg-white/10" />
              ) : rec?.status === "on_leave" ? (
                <span className="rounded-xl bg-white/15 px-4 py-3 text-sm font-medium">You're on approved leave today 🌴</span>
              ) : !webAllowed ? (
                <span className="max-w-[220px] rounded-xl bg-white/10 px-4 py-3 text-sm">Web check-in is disabled. Use the biometric device.</span>
              ) : !rec?.check_in ? (
                <Button size="lg" className="h-12 rounded-xl bg-white px-6 text-[15px] font-semibold text-[#172554] hover:bg-blue-50" onClick={() => doIn.mutateAsync(undefined)} disabled={doIn.isPending}>
                  <LogIn /> Check in
                </Button>
              ) : !rec.check_out ? (
                <Button size="lg" className="h-12 rounded-xl bg-amber-400 px-6 text-[15px] font-semibold text-amber-950 hover:bg-amber-300" onClick={() => doOut.mutateAsync(undefined)} disabled={doOut.isPending}>
                  <LogOut /> Check out
                </Button>
              ) : (
                <span className="rounded-xl bg-emerald-400/20 px-4 py-3 text-sm font-medium text-emerald-100 ring-1 ring-emerald-300/30">Day complete ✓</span>
              )}
            </div>
          </div>
          <div className="relative mt-6 grid grid-cols-3 gap-3">
            {[
              { label: "Check-in", value: timeOf(rec?.check_in) || "--:--", icon: LogIn },
              { label: "Check-out", value: timeOf(rec?.check_out) || "--:--", icon: LogOut },
              { label: rec?.check_in && !rec.check_out ? "Working for" : "Worked", value: elapsed ? fmtMinutes(elapsed) : "0h 00m", icon: Timer },
            ].map((x) => (
              <div key={x.label} className="rounded-xl bg-white/[0.08] p-3 ring-1 ring-white/10">
                <p className="flex items-center gap-1 text-[11px] text-blue-100/70 uppercase"><x.icon className="size-3" /> {x.label}</p>
                <p className="mt-1 text-lg font-semibold tabular">{x.value}</p>
              </div>
            ))}
          </div>
          {(rec?.late_minutes ?? 0) > 0 && <p className="relative mt-3 text-xs text-amber-200">Marked late by {rec!.late_minutes} minutes today.</p>}
        </div>

        <Section title={`Summary · ${fmtMonth(start, true)}`} description="Payable days feed your monthly payroll">
          {summary ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <MiniStat label="Present" value={summary.present + summary.half_days * 0.5} />
              <MiniStat label="Absent" value={summary.absent} />
              <MiniStat label="Leave" value={summary.paid_leave + summary.unpaid_leave} />
              <MiniStat label="Late marks" value={summary.late_count} />
              <MiniStat label="Hours" value={fmtMinutes(summary.work_minutes)} />
              <MiniStat label="Payable days" value={summary.payable_days} className="border-brand-blue/30 bg-secondary" />
            </div>
          ) : (
            <LoadingState />
          )}
        </Section>
      </div>

      <Section
        title="Attendance calendar"
        actions={
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon-sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><ChevronLeft /></Button>
            <span className="min-w-[120px] text-center text-sm font-medium">{fmtMonth(start, true)}</span>
            <Button variant="outline" size="icon-sm" onClick={() => setMonth(addMonths(month, 1))} disabled={start >= monthStart(today)} aria-label="Next month"><ChevronRight /></Button>
          </div>
        }
      >
        {monthQ.error ? (
          <ErrorState error={monthQ.error} retry={() => monthQ.refetch()} />
        ) : (
          <>
            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-muted-foreground uppercase">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="py-1">{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
              {days.map((d) => {
                const st = summary?.days[d] ?? "upcoming";
                const r = byDate.get(d);
                const hol = L.holidays.find((h) => h.date === d);
                return (
                  <div
                    key={d}
                    title={hol?.name ?? labelOf(ATTENDANCE_STATUSES, st)}
                    className={cn(
                      "flex min-h-[64px] flex-col rounded-lg border p-1.5 text-left sm:min-h-[76px] sm:p-2",
                      st === "upcoming" || st === "not_employed" ? "bg-card" : CELL_STYLE[st],
                      d === today && "ring-2 ring-brand-blue",
                    )}
                  >
                    <span className="text-xs font-semibold">{Number(d.slice(8))}</span>
                    <span className="mt-auto truncate text-[10px] font-medium">
                      {st === "upcoming" || st === "not_employed" ? "" : hol && st === "holiday" ? hol.name : ATTENDANCE_CODES[st]}
                    </span>
                    {r?.check_in && <span className="hidden text-[10px] opacity-80 sm:block">{timeOf(r.check_in)}{r.check_out ? `–${timeOf(r.check_out)}` : ""}</span>}
                  </div>
                );
              })}
            </div>
            <div className="mt-4 flex flex-wrap gap-3 text-xs text-muted-foreground">
              {["present", "half_day", "absent", "on_leave", "holiday", "week_off"].map((s) => (
                <span key={s} className="inline-flex items-center gap-1.5">
                  <span className={cn("size-3 rounded", CELL_STYLE[s])} /> {labelOf(ATTENDANCE_STATUSES, s)}
                </span>
              ))}
            </div>
          </>
        )}
      </Section>

      <Section title="Records this month" contentClassName="p-0">
        <DataTable columns={columns} rows={monthQ.rows} rowKey={(r) => r.id} loading={monthQ.isLoading} error={monthQ.error} onRetry={() => monthQ.refetch()} pageSize={10} empty={{ title: "No attendance records yet", icon: Fingerprint }} />
      </Section>
    </div>
  );
}
