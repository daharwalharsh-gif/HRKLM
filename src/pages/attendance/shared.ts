/** Helpers shared by the attendance pages and reports. */

export const timeOf = (ts: string | null | undefined) => {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export const CELL_STYLE: Record<string, string> = {
  present: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300",
  absent: "bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300",
  half_day: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300",
  on_leave: "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
  holiday: "bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  week_off: "bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400",
  not_marked: "border border-dashed border-muted-foreground/30 text-muted-foreground",
  upcoming: "text-muted-foreground/50",
  not_employed: "text-muted-foreground/30",
};
