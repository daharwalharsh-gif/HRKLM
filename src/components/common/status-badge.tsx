import { cn } from "@/lib/utils";

type Tone = "success" | "info" | "warning" | "danger" | "neutral" | "violet";

const TONE: Record<string, Tone> = {
  active: "success", approved: "success", present: "success", completed: "success", done: "success", paid: "success",
  resolved: "success", reimbursed: "success", verified: "success", available: "success", enabled: "success",
  processed: "info", in_progress: "info", manager_approved: "info", review: "info", assigned: "info", hr_approved: "info",
  self_review: "info", manager_review: "info", notice_period: "info", open: "info",
  pending: "warning", probation: "warning", on_notice: "warning", half_day: "warning", submitted: "warning", draft: "warning",
  clearance: "warning", settlement: "warning", under_repair: "warning", late: "warning", todo: "warning", high: "warning", important: "warning",
  rejected: "danger", absent: "danger", terminated: "danger", absconding: "danger", lost: "danger", urgent: "danger", inactive: "danger", disabled: "danger", unverified: "danger",
  resigned: "neutral", closed: "neutral", cancelled: "neutral", withdrawn: "neutral", retired: "neutral", week_off: "neutral", low: "neutral", normal: "neutral", medium: "info",
  on_leave: "violet", holiday: "violet",
};

const STYLES: Record<Tone, string> = {
  success: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20",
  info: "bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-500/10 dark:text-blue-300 dark:ring-blue-400/20",
  warning: "bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20",
  danger: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-300 dark:ring-red-400/20",
  neutral: "bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/20",
  violet: "bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20",
};

const DOT: Record<Tone, string> = {
  success: "bg-emerald-500", info: "bg-blue-500", warning: "bg-amber-500", danger: "bg-red-500", neutral: "bg-slate-400", violet: "bg-violet-500",
};

export function toneOf(status: string | null | undefined): Tone {
  return TONE[status ?? ""] ?? "neutral";
}

export function StatusBadge({ status, label, className, dot = true }: { status: string | null | undefined; label?: string; className?: string; dot?: boolean }) {
  const tone = toneOf(status);
  const text = label ?? (status ? status.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "—");
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset", STYLES[tone], className)}>
      {dot && <span className={cn("size-1.5 rounded-full", DOT[tone])} />}
      {text}
    </span>
  );
}
