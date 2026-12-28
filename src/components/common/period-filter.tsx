import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { addDays, addMonths, monthEnd, monthStart, toISODate, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * One date filter for every list: a preset (any date, today, a month, a range…) that resolves to
 * an inclusive from/to pair of local YYYY-MM-DD dates. `from`/`to` are empty for "any date".
 */
export type PeriodPreset = "any" | "today" | "7d" | "30d" | "month" | "last_month" | "pick_month" | "3m" | "fy" | "ytd" | "12m" | "custom";
export type Period = { preset: PeriodPreset; from: string; to: string };

const LABEL: Record<PeriodPreset, string> = {
  any: "Any date",
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  month: "This month",
  last_month: "Last month",
  pick_month: "Pick a month",
  "3m": "Last 3 months",
  fy: "This financial year",
  ytd: "This calendar year",
  "12m": "Last 12 months",
  custom: "Date range",
};

/** The presets list pages offer. */
export const LIST_PRESETS: PeriodPreset[] = ["any", "today", "7d", "30d", "month", "last_month", "pick_month", "3m", "fy", "custom"];
/** For lists that must stay bounded (e.g. attendance records): no "any date". */
export const BOUNDED_PRESETS: PeriodPreset[] = ["today", "7d", "30d", "month", "last_month", "pick_month", "3m", "custom"];

export const ANY_PERIOD: Period = { preset: "any", from: "", to: "" };

/** Resolve a preset to dates. `month` (YYYY-MM) is used by "pick_month"; `prev` seeds "custom". */
export function periodFor(preset: PeriodPreset, fyStartMonth = 4, month?: string, prev?: Period): Period {
  const t = todayISO();
  switch (preset) {
    case "any":
      return ANY_PERIOD;
    case "today":
      return { preset, from: t, to: t };
    case "7d":
      return { preset, from: addDays(t, -6), to: t };
    case "30d":
      return { preset, from: addDays(t, -29), to: t };
    case "month":
      return { preset, from: monthStart(t), to: monthEnd(t) };
    case "last_month": {
      const m = addMonths(monthStart(t), -1);
      return { preset, from: m, to: monthEnd(m) };
    }
    case "pick_month": {
      const m = `${month || t.slice(0, 7)}-01`;
      return { preset, from: m, to: monthEnd(m) };
    }
    case "3m":
      return { preset, from: addMonths(monthStart(t), -2), to: monthEnd(t) };
    case "fy": {
      const y = Number(t.slice(0, 4));
      const startY = Number(t.slice(5, 7)) >= fyStartMonth ? y : y - 1;
      const from = `${startY}-${String(fyStartMonth).padStart(2, "0")}-01`;
      return { preset, from, to: addDays(addMonths(from, 12), -1) };
    }
    case "ytd":
      return { preset, from: `${t.slice(0, 4)}-01-01`, to: `${t.slice(0, 4)}-12-31` };
    case "12m":
      return { preset, from: addMonths(monthStart(t), -11), to: monthEnd(t) };
    case "custom":
      return { preset, from: prev?.from || monthStart(t), to: prev?.to || t };
  }
}

/** A date-only or date-time value as a local YYYY-MM-DD (timestamps are stored in UTC). */
export function localDay(v: string | null | undefined): string {
  if (!v) return "";
  if (v.length <= 10) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v.slice(0, 10) : toISODate(d);
}

/** Whether a date (or timestamp) falls inside the period. Always true for "any date". */
export function inPeriod(v: string | null | undefined, p: Period): boolean {
  if (!p.from && !p.to) return true;
  const d = localDay(v);
  if (!d) return false;
  return (!p.from || d >= p.from) && (!p.to || d <= p.to);
}

/** Whether a from–to span (e.g. a leave) overlaps the period. */
export function overlapsPeriod(start: string | null | undefined, end: string | null | undefined, p: Period): boolean {
  if (!p.from && !p.to) return true;
  const s = localDay(start);
  const e = localDay(end) || s;
  if (!s) return false;
  return (!p.to || s <= p.to) && (!p.from || e >= p.from);
}

export function isActivePeriod(p: Period) {
  return !!(p.from || p.to);
}

export function PeriodFilter({
  value,
  onChange,
  noun = "Date",
  presets = LIST_PRESETS,
  className,
  triggerClassName,
}: {
  value: Period;
  onChange: (p: Period) => void;
  /** Which date this filters on, shown in the control, e.g. "Joined", "Raised", "Due". */
  noun?: string;
  presets?: PeriodPreset[];
  className?: string;
  triggerClassName?: string;
}) {
  const { company } = useAuth();
  const fy = company?.settings?.financial_year_start_month ?? 4;
  const pick = (p: string) => onChange(periodFor(p as PeriodPreset, fy, value.from ? value.from.slice(0, 7) : undefined, value));
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap", className)} data-slot="period-filter">
      <Select value={value.preset} onValueChange={pick}>
        <SelectTrigger className={cn("w-full min-w-0 sm:w-auto", triggerClassName)} aria-label={`${noun} filter`}>
          <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
            <span className="text-muted-foreground">{noun}:</span>
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectContent className="max-h-80">
          {presets.map((p) => (
            <SelectItem key={p} value={p}>
              {LABEL[p]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value.preset === "pick_month" && (
        <Input
          type="month"
          aria-label={`${noun} month`}
          className="w-full sm:w-40"
          value={value.from.slice(0, 7)}
          onChange={(e) => e.target.value && onChange(periodFor("pick_month", fy, e.target.value))}
        />
      )}
      {value.preset === "custom" && (
        <>
          <Input
            type="date"
            aria-label={`${noun} from`}
            className="w-[calc(50%-4px)] sm:w-37"
            value={value.from}
            max={value.to || undefined}
            onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value, to: value.to && value.to < e.target.value ? e.target.value : value.to })}
          />
          <Input
            type="date"
            aria-label={`${noun} to`}
            className="w-[calc(50%-4px)] sm:w-37"
            value={value.to}
            min={value.from || undefined}
            onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value, from: value.from && value.from > e.target.value ? e.target.value : value.from })}
          />
        </>
      )}
    </div>
  );
}
