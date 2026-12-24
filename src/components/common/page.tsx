import type { ComponentType, ReactNode } from "react";
import { AlertTriangle, Inbox, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Icon = ComponentType<{ className?: string }>;

export function PageHeader({ title, description, icon: I, actions, children }: { title: string; description?: ReactNode; icon?: Icon; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div className="flex items-start gap-3">
        {I && (
          <div className="hidden size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#172554] to-[#2563eb] text-white shadow-md shadow-blue-900/20 sm:flex">
            <I className="size-5" />
          </div>
        )}
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          {children}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export const STAT_TONES = {
  blue: "from-blue-500/15 to-blue-500/5 text-blue-600 dark:text-blue-400",
  green: "from-emerald-500/15 to-emerald-500/5 text-emerald-600 dark:text-emerald-400",
  amber: "from-amber-500/15 to-amber-500/5 text-amber-600 dark:text-amber-400",
  red: "from-red-500/15 to-red-500/5 text-red-600 dark:text-red-400",
  violet: "from-violet-500/15 to-violet-500/5 text-violet-600 dark:text-violet-400",
  navy: "from-indigo-900/15 to-indigo-900/5 text-indigo-900 dark:text-indigo-300",
  cyan: "from-cyan-500/15 to-cyan-500/5 text-cyan-600 dark:text-cyan-400",
  slate: "from-slate-500/15 to-slate-500/5 text-slate-600 dark:text-slate-300",
};

export function StatCard({
  label,
  value,
  icon: I,
  tone = "blue",
  hint,
  onClick,
  loading,
}: {
  label: string;
  value: ReactNode;
  icon: Icon;
  tone?: keyof typeof STAT_TONES;
  hint?: ReactNode;
  onClick?: () => void;
  loading?: boolean;
}) {
  return (
    <Card
      onClick={onClick}
      className={cn("gap-0 py-0 shadow-xs", onClick && "card-hover cursor-pointer")}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => (e.key === "Enter" || e.key === " ") && onClick() : undefined}
    >
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
          {loading ? <Skeleton className="mt-2 h-7 w-16" /> : <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular">{value}</p>}
          {hint && <p className="mt-1 truncate text-xs text-muted-foreground">{hint}</p>}
        </div>
        <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br", STAT_TONES[tone])}>
          <I className="size-5" />
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Card with a title bar. `fill` makes it take the full height its grid cell gives it (the
 * content area grows, children use h-full); `dense` tightens it for one-screen dashboards.
 */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  contentClassName,
  fill,
  dense,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  fill?: boolean;
  dense?: boolean;
}) {
  return (
    <Card className={cn("gap-0 py-0 shadow-xs", fill && "flex h-full min-h-0 flex-col", className)}>
      {(title || actions) && (
        <CardHeader className={cn("flex flex-row items-center justify-between gap-3 border-b", dense ? "px-4 py-2 [.border-b]:pb-2" : "px-5 py-3.5 [.border-b]:pb-3.5")}>
          <div className="min-w-0">
            {title && <CardTitle className={cn("font-semibold", dense ? "text-sm" : "text-[15px]")}>{title}</CardTitle>}
            {description && <CardDescription className={cn("mt-0.5 text-xs", dense && "truncate [@media(max-height:760px)]:hidden")}>{description}</CardDescription>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </CardHeader>
      )}
      <CardContent className={cn(dense ? "p-3" : "p-5", fill && "min-h-0 flex-1", contentClassName)}>{children}</CardContent>
    </Card>
  );
}

export function EmptyState({ icon: I = Inbox, title, description, action, className }: { icon?: Icon; title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      <div className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-secondary text-brand-blue">
        <I className="size-6" />
      </div>
      <p className="font-medium">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry, className }: { error: unknown; retry?: () => void; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50/60 px-6 py-10 text-center dark:border-red-500/20 dark:bg-red-500/5", className)}>
      <AlertTriangle className="mb-2 size-7 text-red-600" />
      <p className="font-medium text-red-700 dark:text-red-300">Couldn't load this data</p>
      <p className="mt-1 max-w-md text-sm text-red-600/80 dark:text-red-300/80">{(error as Error)?.message ?? String(error)}</p>
      {retry && (
        <Button variant="outline" size="sm" className="mt-4" onClick={retry}>
          <RefreshCw /> Try again
        </Button>
      )}
    </div>
  );
}

export function LoadingState({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div className={cn("flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground", className)}>
      <Loader2 className="size-4 animate-spin" /> {label}
    </div>
  );
}

export function InfoGrid({ items, cols = 3 }: { items: { label: string; value: ReactNode; full?: boolean }[]; cols?: 2 | 3 | 4 }) {
  const c = cols === 2 ? "sm:grid-cols-2" : cols === 4 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2 lg:grid-cols-3";
  return (
    <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-4", c)}>
      {items.map((it) => (
        <div key={it.label} className={cn("min-w-0", it.full && "sm:col-span-full")}>
          <dt className="text-xs font-medium text-muted-foreground">{it.label}</dt>
          <dd className="mt-0.5 text-sm break-words text-foreground">{it.value === null || it.value === undefined || it.value === "" ? "—" : it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function MiniStat({ label, value, className }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg border bg-card px-3 py-2", className)}>
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className="text-lg font-semibold tabular">{value}</p>
    </div>
  );
}
