import { CalendarCheck2, Hourglass, Info } from "lucide-react";
import { ErrorState, Section } from "@/components/common/page";
import { Skeleton } from "@/components/ui/skeleton";
import { useElRegister } from "@/hooks/use-el";
import { fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, ""));

/** "Earned leave <year>" – the employee's row of the EL register (shared by profile and My Leave). */
export function ElCard({ employeeId, year, className }: { employeeId: string; year: number; className?: string }) {
  const q = useElRegister(year, { employeeIds: [employeeId] });
  const row = q.data?.rows.find((r) => r.employee.id === employeeId);
  const el = row?.el;
  const stats: { label: string; value: string; hint?: string; tone?: string }[] = el
    ? [
        { label: "Opening EL", value: n(el.opening), hint: row!.encashed ? `${n(row!.encashed)} encashed` : row!.openingFrom === "previous_year" ? `from ${year - 1}` : undefined, tone: el.opening < 0 ? "text-destructive" : undefined },
        { label: "Days worked", value: n(el.twd), hint: "TWD" },
        { label: "EL earned", value: n(el.earned), hint: q.data ? `1 per ${q.data.policy.el_days_per_earned} days` : undefined },
        { label: "EL enjoyed", value: n(el.enjoyed) },
        { label: "Balance EL", value: n(el.balance), tone: el.balance < 0 ? "text-destructive" : "text-brand-blue" },
      ]
    : [];

  return (
    <Section
      className={className}
      title={`Earned leave ${year}`}
      description={q.data ? `As of ${fmtDate(q.data.asOf)} · from the EL register` : "From the EL register"}
    >
      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} className="py-6" />
      ) : q.isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16" />)}
        </div>
      ) : !el ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Info className="size-4" /> No EL register entry for {year}.</p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {stats.map((s) => (
              <div key={s.label} className="rounded-lg border bg-muted/20 px-3 py-2">
                <p className="text-[11px] font-medium text-muted-foreground uppercase">{s.label}</p>
                <p className={cn("text-xl font-semibold tabular", s.tone)}>{s.value}</p>
                {s.hint && <p className="truncate text-[11px] text-muted-foreground">{s.hint}</p>}
              </div>
            ))}
          </div>
          {el.completes_240 && (
            <p className="flex items-center gap-2 text-sm">
              {el.eligible_240 ? <CalendarCheck2 className="size-4 text-emerald-600 dark:text-emerald-400" /> : <Hourglass className="size-4 text-amber-600 dark:text-amber-400" />}
              <span>
                {el.eligible_240 ? "Completed" : "Completes"} 240 days on <span className="font-medium">{fmtDate(el.completes_240)}</span>
                <span className="text-muted-foreground">{el.eligible_240 ? " · eligible" : " · not yet eligible"}</span>
              </span>
            </p>
          )}
        </div>
      )}
    </Section>
  );
}
