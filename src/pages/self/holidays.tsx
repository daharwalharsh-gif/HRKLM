import { useMemo, useState } from "react";
import { BellRing, CalendarHeart, ChevronLeft, ChevronRight, Megaphone, PartyPopper, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import type { Announcement } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ANNOUNCEMENT_PRIORITIES, HOLIDAY_TYPES, labelOf } from "@/lib/constants";
import { fmtDate, fmtMonth, parseISODate, timeAgo, todayISO, weekday } from "@/lib/format";
import { cn } from "@/lib/utils";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const TYPE_STYLE: Record<string, string> = {
  national: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  festival: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  optional: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  company: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
};

const PRIORITY_STATUS: Record<Announcement["priority"], string> = { normal: "info", important: "warning", urgent: "danger" };

const daysBetween = (a: string, b: string) => Math.round((parseISODate(b).getTime() - parseISODate(a).getTime()) / 86_400_000);

export function HolidaysPage() {
  const { employee } = useAuth();
  const L = useLookups();
  const today = todayISO();
  const [year, setYear] = useState(Number(today.slice(0, 4)));

  const mine = useMemo(
    () => L.holidays.filter((h) => !h.branch_id || !employee?.branch_id || h.branch_id === employee.branch_id).sort((a, b) => a.date.localeCompare(b.date)),
    [L.holidays, employee?.branch_id],
  );
  const ofYear = mine.filter((h) => h.date.startsWith(String(year)));
  const byMonth = useMemo(() => {
    const m = new Map<string, typeof ofYear>();
    for (const h of ofYear) {
      const k = h.date.slice(0, 7);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(h);
    }
    return [...m.entries()];
  }, [ofYear]);
  const next = mine.find((h) => h.date >= today);
  const remaining = ofYear.filter((h) => h.date >= today).length;
  const years = new Set(mine.map((h) => Number(h.date.slice(0, 4))));

  const ann = useRows("announcements", { order: [{ col: "published_at", asc: false }] });
  const announcements = useMemo(
    () =>
      ann.rows
        .filter((a) => a.published_at.slice(0, 10) <= today && (!a.expires_at || a.expires_at >= today) && (!a.department_id || !employee || a.department_id === employee.department_id))
        .sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || b.published_at.localeCompare(a.published_at)),
    [ann.rows, today, employee],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        icon={CalendarHeart}
        title="Holidays & Announcements"
        description="The company holiday calendar and the latest news from HR."
        actions={
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="icon" onClick={() => setYear((y) => y - 1)} disabled={!years.has(year - 1) && year <= Number(today.slice(0, 4)) - 1} aria-label="Previous year"><ChevronLeft /></Button>
            <span className="min-w-[64px] text-center text-sm font-semibold tabular">{year}</span>
            <Button variant="outline" size="icon" onClick={() => setYear((y) => y + 1)} disabled={!years.has(year + 1) && year >= Number(today.slice(0, 4)) + 1} aria-label="Next year"><ChevronRight /></Button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label={`Holidays in ${year}`} value={ofYear.length} icon={CalendarHeart} tone="blue" loading={L.loading} />
        <StatCard label="Remaining this year" value={year === Number(today.slice(0, 4)) ? remaining : year > Number(today.slice(0, 4)) ? ofYear.length : 0} icon={PartyPopper} tone="green" loading={L.loading} />
        <StatCard
          label="Next holiday"
          value={next ? (next.date === today ? "Today" : `${daysBetween(today, next.date)} day${daysBetween(today, next.date) === 1 ? "" : "s"}`) : "—"}
          hint={next ? `${next.name} · ${fmtDate(next.date)}` : "None scheduled"}
          icon={BellRing}
          tone="violet"
          loading={L.loading}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Section title={`Holiday calendar ${year}`} description={employee?.branch_id ? `Including holidays for ${L.branch(employee.branch_id)}` : undefined}>
          {L.loading ? (
            <LoadingState />
          ) : !byMonth.length ? (
            <EmptyState icon={CalendarHeart} title={`No holidays published for ${year}`} description="HR hasn't added the holiday list for this year yet." />
          ) : (
            <div className="grid gap-5 md:grid-cols-2">
              {byMonth.map(([month, list]) => (
                <div key={month}>
                  <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{fmtMonth(`${month}-01`, true)}</p>
                  <ul className="space-y-2">
                    {list.map((h) => {
                      const past = h.date < today;
                      const isNext = next?.id === h.id;
                      return (
                        <li key={h.id} className={cn("flex items-center gap-3 rounded-lg border p-2.5 transition-colors", past && "opacity-55", isNext && "border-brand-blue/50 bg-blue-50/60 dark:bg-blue-500/10")}>
                          <div className="flex size-11 shrink-0 flex-col items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
                            <span className="text-base leading-none font-semibold">{Number(h.date.slice(8))}</span>
                            <span className="text-[10px] font-medium uppercase">{DAY_NAMES[weekday(h.date)].slice(0, 3)}</span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{h.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {DAY_NAMES[weekday(h.date)]}
                              {h.branch_id && ` · ${L.branch(h.branch_id)} only`}
                              {h.description && ` · ${h.description}`}
                            </p>
                          </div>
                          <span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium", TYPE_STYLE[h.type])}>{labelOf(HOLIDAY_TYPES, h.type)}</span>
                          {isNext && <span className="shrink-0 rounded-full bg-brand-blue px-2 py-0.5 text-[10px] font-semibold text-white">Next</span>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="Announcements" description="Pinned first, then the latest.">
          {ann.error ? (
            <ErrorState error={ann.error} retry={() => ann.refetch()} />
          ) : ann.isLoading ? (
            <LoadingState />
          ) : !announcements.length ? (
            <EmptyState icon={Megaphone} title="No announcements" description="You're all caught up." />
          ) : (
            <ul className="space-y-3">
              {announcements.map((a) => (
                <li
                  key={a.id}
                  className={cn(
                    "rounded-lg border p-3.5",
                    a.is_pinned && "border-brand-blue/40 bg-blue-50/50 dark:bg-blue-500/10",
                    a.priority === "urgent" && "border-l-4 border-l-red-500",
                    a.priority === "important" && "border-l-4 border-l-amber-500",
                  )}
                >
                  <div className="flex items-start gap-2">
                    {a.is_pinned && <Pin className="mt-0.5 size-3.5 shrink-0 text-brand-blue" />}
                    <p className="flex-1 text-sm font-semibold">{a.title}</p>
                    {a.priority !== "normal" && <StatusBadge status={PRIORITY_STATUS[a.priority]} label={labelOf(ANNOUNCEMENT_PRIORITIES, a.priority)} />}
                  </div>
                  <p className="mt-1.5 text-sm whitespace-pre-line text-muted-foreground">{a.body}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {timeAgo(a.published_at)}
                    {a.department_id && ` · ${L.dept(a.department_id)}`}
                    {a.expires_at && ` · until ${fmtDate(a.expires_at)}`}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
