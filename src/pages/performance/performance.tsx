import { useEffect, useMemo, useState } from "react";
import { Award, CheckCircle2, ClipboardCheck, Hourglass, Loader2, Plus, Star, Target, Trash2, TrendingUp, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, SearchInput, SelectField } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, overlapsPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { Goal, Performance } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, PERFORMANCE_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtDateTime, todayISO } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { completeReview, createReview, submitSelfReview, weightedRating } from "@/services/modules";
import { cn } from "@/lib/utils";

/** Current half-year review cycle (Indian FY: Apr–Mar). */
function defaultCycle() {
  const t = todayISO();
  const y = Number(t.slice(0, 4));
  const m = Number(t.slice(5, 7));
  const fy = m >= 4 ? y : y - 1;
  const half = m >= 4 && m <= 9 ? "H1" : "H2";
  return {
    cycle: `FY ${fy}-${String(fy + 1).slice(2)} ${half}`,
    start: half === "H1" ? `${fy}-04-01` : `${fy}-10-01`,
    end: half === "H1" ? `${fy}-09-30` : `${fy + 1}-03-31`,
  };
}

const DEFAULT_GOALS = [
  { title: "Productivity / output targets", weight: 40 },
  { title: "Quality & rework rate", weight: 30 },
  { title: "Discipline & attendance", weight: 30 },
];

const RATING_LABEL = ["", "Needs improvement", "Below expectations", "Meets expectations", "Exceeds expectations", "Outstanding"];

function Rating({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-1 font-medium tabular">
      <Star className="size-3.5 fill-amber-400 text-amber-400" />
      {Number(value).toFixed(1)}
    </span>
  );
}

function RatingInput({ value, onChange, disabled, label }: { value: number | null; onChange: (v: number) => void; disabled?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-0.5" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} – ${RATING_LABEL[n]}`}
          title={RATING_LABEL[n]}
          disabled={disabled}
          onClick={() => onChange(n)}
          className="rounded p-0.5 transition enabled:hover:scale-110 disabled:cursor-default"
        >
          <Star className={cn("size-5", value != null && n <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40")} />
        </button>
      ))}
      {value != null && <span className="ml-1.5 text-xs text-muted-foreground">{RATING_LABEL[value]}</span>}
    </div>
  );
}

export function PerformancePage() {
  const { can, employee } = useAuth();
  const L = useLookups();
  const isManager = !!employee && L.directory.some((d) => d.reporting_manager_id === employee.id);
  if (L.loading && !can("performance", "view")) return <LoadingState />;
  if (!can("performance", "view") && !isManager) return <MyPerformancePage />;
  return <PerformanceAdmin />;
}

function PerformanceAdmin() {
  const { can, employee } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("performance", { order: [{ col: "created_at", asc: false }] });
  const cycles = useMemo(() => [...new Set(q.rows.map((r) => r.cycle))].sort().reverse(), [q.rows]);
  const [cycle, setCycle] = useState("");
  const [status, setStatus] = useState("");
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [dates, setDates] = useState<Period>(ANY_PERIOD);
  const [startOpen, setStartOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const remove = useAction((id: string) => db.remove("performance", id), { success: "Review deleted" });

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return q.rows.filter((r) => {
      if (cycle && r.cycle !== cycle) return false;
      if (status && r.status !== status) return false;
      if (dept && L.emp(r.employee_id)?.department_id !== dept) return false;
      if (!overlapsPeriod(r.period_start, r.period_end, dates)) return false;
      if (t && !`${L.empName(r.employee_id)} ${L.emp(r.employee_id)?.employee_code ?? ""}`.toLowerCase().includes(t)) return false;
      return true;
    });
  }, [q.rows, cycle, status, dept, dates, search, L]);

  const completed = rows.filter((r) => r.status === "completed");
  const finals = completed.map((r) => r.final_rating).filter((x): x is number => x != null);
  const avg = finals.length ? finals.reduce((a, b) => a + b, 0) / finals.length : null;
  const pendingMgr = rows.filter((r) => r.status === "manager_review");
  const myQueue = pendingMgr.filter((r) => r.reviewer_id === employee?.id);
  const review = q.rows.find((r) => r.id === selected) ?? null;
  const canStart = can("performance", "add");

  const exportRows = () =>
    rows.map((r) => ({
      "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
      Employee: L.empName(r.employee_id),
      Department: L.dept(L.emp(r.employee_id)?.department_id),
      Cycle: r.cycle,
      Period: `${fmtDate(r.period_start)} – ${fmtDate(r.period_end)}`,
      Reviewer: L.empName(r.reviewer_id),
      "Self rating": r.self_rating ?? "",
      "Manager rating": r.manager_rating ?? "",
      "Final rating": r.final_rating ?? "",
      Status: labelOf(PERFORMANCE_STATUSES, r.status),
    }));

  const columns: Column<Performance>[] = [
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id) },
    { key: "cycle", header: "Cycle", cell: (r) => <span className="font-medium">{r.cycle}</span>, sort: (r) => r.cycle },
    { key: "period", header: "Period", cell: (r) => <span className="text-xs text-muted-foreground">{fmtDate(r.period_start)} – {fmtDate(r.period_end)}</span>, sort: (r) => r.period_start },
    { key: "reviewer", header: "Reviewer", cell: (r) => L.empName(r.reviewer_id), sort: (r) => L.empName(r.reviewer_id) },
    { key: "self", header: "Self", cell: (r) => <Rating value={r.self_rating} />, sort: (r) => r.self_rating ?? -1 },
    { key: "mgr", header: "Manager", cell: (r) => <Rating value={r.manager_rating} />, sort: (r) => r.manager_rating ?? -1 },
    { key: "final", header: "Final", cell: (r) => (r.final_rating != null ? <span className="rounded-md bg-amber-50 px-1.5 py-0.5 dark:bg-amber-500/10"><Rating value={r.final_rating} /></span> : <span className="text-muted-foreground">—</span>), sort: (r) => r.final_rating ?? -1 },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(PERFORMANCE_STATUSES, r.status)} />, sort: (r) => r.status },
    {
      key: "del",
      header: "",
      className: "w-10",
      hidden: !can("performance", "delete"),
      cell: (r) => (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Delete review"
          onClick={async (e) => {
            e.stopPropagation();
            if (await confirm({ title: "Delete this review?", description: `${L.empName(r.employee_id)} – ${r.cycle}`, destructive: true, confirmText: "Delete" })) remove.mutate(r.id);
          }}
        >
          <Trash2 className="text-muted-foreground" />
        </Button>
      ),
    },
  ];

  // Rating distribution (final ratings, current filter)
  const dist = [1, 2, 3, 4, 5].map((n) => ({ n, count: finals.filter((v) => Math.round(v) === n).length }));
  const maxDist = Math.max(1, ...dist.map((d) => d.count));

  return (
    <div>
      <PageHeader
        title="Performance Management"
        description="Review cycles, goals and ratings for every employee."
        icon={TrendingUp}
        actions={
          <>
            {can("performance", "export") || can("performance", "view") ? (
              <ExportMenu
                entity="performance"
                onExcel={() => exportExcel(`performance-${todayISO()}`, [{ name: "Reviews", rows: exportRows() }])}
                onPdf={() => {
                  const r = exportRows();
                  exportTablePdf({ filename: `performance-${todayISO()}`, title: "Performance Reviews", subtitle: cycle || "All cycles", company: actor.company, columns: Object.keys(r[0] ?? { Employee: "" }), rows: r.map((x) => Object.values(x)), landscape: true });
                }}
              />
            ) : null}
            {canStart && (
              <Button onClick={() => setStartOpen(true)}>
                <Plus /> Start review
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Reviews" value={rows.length} icon={ClipboardCheck} tone="blue" loading={q.isLoading} hint={cycle || "All cycles"} />
        <StatCard label="Completed" value={rows.length ? `${Math.round((completed.length / rows.length) * 100)}%` : "—"} icon={CheckCircle2} tone="green" loading={q.isLoading} hint={`${completed.length} of ${rows.length}`} />
        <StatCard label="Avg. final rating" value={avg != null ? `${avg.toFixed(2)} / 5` : "—"} icon={Award} tone="amber" loading={q.isLoading} />
        <StatCard
          label="Pending manager review"
          value={pendingMgr.length}
          icon={Hourglass}
          tone="violet"
          loading={q.isLoading}
          hint={myQueue.length ? `${myQueue.length} waiting for you` : "Click to filter"}
          onClick={() => setStatus(status === "manager_review" ? "" : "manager_review")}
        />
      </div>

      <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_280px]">
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:flex-wrap lg:items-center">
            <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" className="lg:w-60" />
            <SelectField value={cycle} onChange={setCycle} options={cycles.map((c) => ({ value: c, label: c }))} allLabel="All cycles" className="lg:w-44" />
            <SelectField value={status} onChange={setStatus} options={PERFORMANCE_STATUSES} allLabel="All statuses" className="lg:w-44" />
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" className="lg:w-44" />
            <PeriodFilter value={dates} onChange={setDates} noun="Review period" />
          </div>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            loading={q.isLoading}
            error={q.error}
            onRetry={() => q.refetch()}
            onRowClick={(r) => setSelected(r.id)}
            empty={{ title: "No reviews", description: canStart ? "Start a review cycle for your team." : undefined, icon: Target }}
          />
        </Card>
        <Section title="Final rating spread" description={`${finals.length} completed review(s)`}>
          {q.isLoading ? (
            <Skeleton className="h-40" />
          ) : (
            <ul className="space-y-2.5">
              {dist
                .slice()
                .reverse()
                .map((d) => (
                  <li key={d.n} className="grid grid-cols-[28px_1fr_24px] items-center gap-2 text-xs">
                    <span className="inline-flex items-center gap-0.5 font-medium">
                      {d.n}
                      <Star className="size-3 fill-amber-400 text-amber-400" />
                    </span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-muted" title={`${d.count} employee(s) rated ${d.n} – ${RATING_LABEL[d.n]}`}>
                      <span className="block h-full rounded-full bg-brand-blue" style={{ width: `${(d.count / maxDist) * 100}%` }} />
                    </span>
                    <span className="text-right tabular text-muted-foreground">{d.count}</span>
                  </li>
                ))}
            </ul>
          )}
          <p className="mt-4 text-[11px] text-muted-foreground">1 = Needs improvement · 5 = Outstanding</p>
        </Section>
      </div>

      <StartReviewDialog open={startOpen} onOpenChange={setStartOpen} restrictToReports={!can("performance", "add") ? employee?.id ?? null : null} />
      <ReviewSheet review={review} onClose={() => setSelected(null)} />
    </div>
  );
}

function StartReviewDialog({ open, onOpenChange, restrictToReports }: { open: boolean; onOpenChange: (o: boolean) => void; restrictToReports: string | null }) {
  const actor = useActor();
  const L = useLookups();
  const def = defaultCycle();
  const [ids, setIds] = useState<string[]>([]);
  const [cycle, setCycle] = useState(def.cycle);
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [goals, setGoals] = useState(DEFAULT_GOALS.map((g) => ({ ...g })));
  const [deptAdd, setDeptAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const total = goals.reduce((a, g) => a + (Number(g.weight) || 0), 0);

  useEffect(() => {
    if (open) {
      const d = defaultCycle();
      setIds([]);
      setCycle(d.cycle);
      setStart(d.start);
      setEnd(d.end);
      setGoals(DEFAULT_GOALS.map((g) => ({ ...g })));
      setProgress(0);
    }
  }, [open]);

  const eligible = useMemo(
    () => L.directory.filter((e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status) && (!restrictToReports || e.reporting_manager_id === restrictToReports)),
    [L.directory, restrictToReports],
  );
  const filter = useMemo(() => (e: { id: string }) => eligible.some((x) => x.id === e.id) && !ids.includes(e.id), [eligible, ids]);

  const submit = async () => {
    if (!ids.length) return toast.error("Add at least one employee.");
    if (!cycle.trim()) return toast.error("Enter the review cycle name.");
    if (end < start) return toast.error("Period end must be after the start.");
    if (goals.some((g) => !g.title.trim())) return toast.error("Every goal needs a title.");
    if (total !== 100) return toast.error(`Goal weights must add up to 100 (currently ${total}).`);
    setBusy(true);
    let ok = 0;
    try {
      for (const id of ids) {
        const e = L.emp(id);
        await createReview(actor, {
          employee_id: id,
          reviewer_id: e?.reporting_manager_id ?? null,
          cycle: cycle.trim(),
          period_start: start,
          period_end: end,
          goals: goals.map<Goal>((g) => ({ title: g.title.trim(), weight: Number(g.weight), self_rating: null, manager_rating: null, comment: null })),
        });
        ok++;
        setProgress(ok);
      }
      toast.success(`${ok} review(s) started. Employees were notified to complete their self-assessment.`);
      onOpenChange(false);
    } catch (e) {
      toast.error(`${ok} started; then failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Start performance review</DialogTitle>
          <DialogDescription>Each employee's reporting manager becomes their reviewer. Employees are notified to complete a self-assessment.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Cycle" required className="sm:col-span-3">
              <Input value={cycle} onChange={(e) => setCycle(e.target.value)} />
            </Field>
            <Field label="Period start" required>
              <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Field label="Period end" required>
              <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </Field>
          </div>

          <div className="space-y-2">
            <Label>Employees ({ids.length})</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <EmployeePicker value={null} onChange={(id) => id && setIds((s) => [...s, id])} placeholder="Add employee…" filter={filter as never} allowClear={false} className="sm:flex-1" />
              <div className="flex gap-2">
                <SelectField value={deptAdd} onChange={setDeptAdd} options={L.deptOptions} placeholder="Whole department" className="sm:w-44" />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!deptAdd}
                  onClick={() => {
                    const add = eligible.filter((e) => e.department_id === deptAdd).map((e) => e.id);
                    setIds((s) => [...new Set([...s, ...add])]);
                    setDeptAdd("");
                  }}
                >
                  <UserPlus /> Add
                </Button>
              </div>
            </div>
            {ids.length > 0 ? (
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg border p-2">
                {ids.map((id) => {
                  const e = L.emp(id);
                  return (
                    <span key={id} className="inline-flex items-center gap-1.5 rounded-full bg-secondary py-0.5 pr-1 pl-0.5 text-xs">
                      <EmployeeAvatar name={e?.full_name ?? "?"} photo={e?.photo_url} size={20} />
                      {e?.full_name}
                      {!e?.reporting_manager_id && <span className="text-amber-600" title="No reporting manager – HR will review">·no mgr</span>}
                      <button type="button" onClick={() => setIds((s) => s.filter((x) => x !== id))} aria-label={`Remove ${e?.full_name}`} className="rounded-full p-0.5 hover:bg-background">
                        <X className="size-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">No employees added yet</p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Goals</Label>
              <span className={cn("text-xs font-medium", total === 100 ? "text-emerald-600" : "text-red-600")}>Total weight {total}/100</span>
            </div>
            {goals.map((g, i) => (
              <div key={i} className="flex gap-2">
                <Input value={g.title} onChange={(e) => setGoals(goals.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))} placeholder="Goal / KRA" aria-label={`Goal ${i + 1} title`} />
                <Input type="number" min={0} max={100} value={g.weight} onChange={(e) => setGoals(goals.map((x, k) => (k === i ? { ...x, weight: Number(e.target.value) } : x)))} className="w-24" aria-label={`Goal ${i + 1} weight`} />
                <Button type="button" variant="ghost" size="icon" disabled={goals.length <= 1} onClick={() => setGoals(goals.filter((_, k) => k !== i))} aria-label="Remove goal">
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setGoals([...goals, { title: "", weight: 0 }])}>
              <Plus /> Add goal
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {busy ? `Starting ${progress}/${ids.length}…` : `Start ${ids.length || ""} review${ids.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReviewSheet({ review, onClose }: { review: Performance | null; onClose: () => void }) {
  const { can, employee } = useAuth();
  const L = useLookups();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [strengths, setStrengths] = useState("");
  const [improvements, setImprovements] = useState("");
  const complete = useAction((v: { p: Performance; goals: Goal[]; s: string | null; i: string | null }) => completeReview(v.p, v.goals, v.s, v.i), { success: "Review completed – employee notified" });

  useEffect(() => {
    if (review) {
      setGoals(review.goals.map((g) => ({ ...g })));
      setStrengths(review.strengths ?? "");
      setImprovements(review.improvements ?? "");
    }
  }, [review?.id, review?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps

  const canRate = !!review && review.status !== "completed" && (review.reviewer_id === employee?.id || can("performance", "edit")) && review.employee_id !== employee?.id;
  const mgr = weightedRating(goals, "manager_rating");
  const allRated = goals.every((g) => g.manager_rating != null);

  return (
    <Sheet open={!!review} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        {review && (
          <>
            <SheetHeader className="border-b pb-4">
              <div className="flex items-center gap-2">
                <StatusBadge status={review.status} label={labelOf(PERFORMANCE_STATUSES, review.status)} />
                <span className="text-xs text-muted-foreground">{review.cycle}</span>
              </div>
              <SheetTitle>{L.empName(review.employee_id)}</SheetTitle>
              <SheetDescription>
                {fmtDate(review.period_start)} – {fmtDate(review.period_end)} · Reviewer: {L.empName(review.reviewer_id)}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              <div className="grid grid-cols-3 gap-3">
                {[
                  ["Self", review.self_rating],
                  ["Manager", canRate ? mgr : review.manager_rating],
                  ["Final", review.final_rating],
                ].map(([k, v]) => (
                  <div key={k as string} className="rounded-xl border bg-card p-3 text-center">
                    <p className="text-[11px] font-medium text-muted-foreground uppercase">{k}</p>
                    <p className="mt-1 text-xl font-semibold tabular">{v != null ? Number(v).toFixed(1) : "—"}</p>
                  </div>
                ))}
              </div>
              {review.status === "self_review" && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  Waiting for the employee's self-assessment. {canRate && "You can still rate now if needed."}
                </p>
              )}
              <div className="space-y-3">
                {goals.map((g, i) => (
                  <div key={i} className="rounded-xl border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium">{g.title}</p>
                      <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">{g.weight}%</span>
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <div>
                        <p className="mb-1 text-[11px] text-muted-foreground">Self rating</p>
                        <RatingInput value={g.self_rating} onChange={() => undefined} disabled label="Self rating" />
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] text-muted-foreground">Manager rating</p>
                        <RatingInput value={g.manager_rating} disabled={!canRate} onChange={(n) => setGoals(goals.map((x, k) => (k === i ? { ...x, manager_rating: n } : x)))} label={`Manager rating for ${g.title}`} />
                      </div>
                    </div>
                    {(canRate || g.comment) && (
                      <Input
                        className="mt-2"
                        value={g.comment ?? ""}
                        disabled={!canRate}
                        placeholder="Comment (optional)"
                        onChange={(e) => setGoals(goals.map((x, k) => (k === i ? { ...x, comment: e.target.value || null } : x)))}
                      />
                    )}
                  </div>
                ))}
              </div>
              {review.comments && (
                <div>
                  <p className="mb-1 text-xs font-medium text-muted-foreground">Employee comments</p>
                  <p className="rounded-lg bg-muted/50 p-3 text-sm whitespace-pre-wrap">{review.comments}</p>
                </div>
              )}
              <Field label="Strengths">
                <Textarea rows={2} value={strengths} disabled={!canRate} onChange={(e) => setStrengths(e.target.value)} />
              </Field>
              <Field label="Areas of improvement">
                <Textarea rows={2} value={improvements} disabled={!canRate} onChange={(e) => setImprovements(e.target.value)} />
              </Field>
              {review.completed_at && <p className="text-xs text-muted-foreground">Completed {fmtDateTime(review.completed_at)}</p>}
              {canRate && (
                <div className="flex items-center justify-between gap-3 border-t pt-4">
                  <p className="text-sm text-muted-foreground">
                    Weighted manager rating: <span className="font-semibold text-foreground">{mgr != null ? mgr.toFixed(1) : "—"}</span>
                  </p>
                  <Button
                    disabled={!allRated || complete.isPending}
                    onClick={() => complete.mutateAsync({ p: review, goals, s: strengths || null, i: improvements || null }).then(onClose)}
                  >
                    {complete.isPending ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Complete review
                  </Button>
                </div>
              )}
              {canRate && !allRated && <p className="text-right text-xs text-muted-foreground">Rate every goal to complete the review.</p>}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function MyPerformancePage() {
  const { employee } = useAuth();
  const q = useRows("performance", { filters: [f.eq("employee_id", employee?.id ?? "__none__")], order: [{ col: "period_start", asc: false }] });
  const pending = q.rows.filter((r) => r.status === "self_review");
  const others = q.rows.filter((r) => r.status !== "self_review");
  return (
    <div>
      <PageHeader title="My Reviews" description="Your goals, self-assessments and performance feedback." icon={Target} />
      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <LoadingState />
      ) : !q.rows.length ? (
        <Card className="py-0 shadow-xs">
          <EmptyState icon={Target} title="No reviews yet" description="When HR or your manager starts a review cycle, it will appear here." />
        </Card>
      ) : (
        <div className="space-y-5">
          {pending.map((p) => (
            <SelfReviewCard key={p.id} review={p} />
          ))}
          {others.map((p) => (
            <ReviewSummaryCard key={p.id} review={p} />
          ))}
        </div>
      )}
    </div>
  );
}

function SelfReviewCard({ review }: { review: Performance }) {
  const L = useLookups();
  const [goals, setGoals] = useState<Goal[]>(() => review.goals.map((g) => ({ ...g })));
  const [comments, setComments] = useState(review.comments ?? "");
  const submit = useAction((v: { goals: Goal[]; comments: string | null }) => submitSelfReview(review, v.goals, v.comments), { success: "Self-assessment submitted to your manager" });
  const done = goals.every((g) => g.self_rating != null);
  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          {review.cycle} <StatusBadge status="pending" label="Self-assessment due" />
        </span>
      }
      description={`${fmtDate(review.period_start)} – ${fmtDate(review.period_end)} · Reviewer: ${L.empName(review.reviewer_id)}`}
      className="border-amber-200 dark:border-amber-500/20"
    >
      <div className="space-y-3">
        {goals.map((g, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium">{g.title}</p>
              <p className="text-xs text-muted-foreground">Weight {g.weight}%</p>
            </div>
            <RatingInput value={g.self_rating} onChange={(n) => setGoals(goals.map((x, k) => (k === i ? { ...x, self_rating: n } : x)))} label={`Self rating for ${g.title}`} />
          </div>
        ))}
        <Field label="Comments for your manager">
          <Textarea rows={3} value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Highlights, challenges, support needed…" />
        </Field>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Your weighted rating: <span className="font-semibold text-foreground">{weightedRating(goals, "self_rating")?.toFixed(1) ?? "—"}</span>
          </p>
          <Button disabled={!done || submit.isPending} onClick={() => submit.mutate({ goals, comments: comments || null })}>
            {submit.isPending ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Submit self-assessment
          </Button>
        </div>
      </div>
    </Section>
  );
}

function ReviewSummaryCard({ review }: { review: Performance }) {
  const L = useLookups();
  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          {review.cycle} <StatusBadge status={review.status} label={labelOf(PERFORMANCE_STATUSES, review.status)} />
        </span>
      }
      description={`${fmtDate(review.period_start)} – ${fmtDate(review.period_end)} · Reviewer: ${L.empName(review.reviewer_id)}`}
      actions={review.final_rating != null ? <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-sm dark:bg-amber-500/10"><Rating value={review.final_rating} /> <span className="text-xs text-muted-foreground">final</span></span> : undefined}
    >
      {review.status === "manager_review" && <p className="mb-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800 dark:bg-blue-500/10 dark:text-blue-300">Submitted – waiting for your manager's review.</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground uppercase">
              <th className="py-2 font-medium">Goal</th>
              <th className="py-2 font-medium">Weight</th>
              <th className="py-2 font-medium">Self</th>
              <th className="py-2 font-medium">Manager</th>
            </tr>
          </thead>
          <tbody>
            {review.goals.map((g, i) => (
              <tr key={i} className="border-b last:border-0">
                <td className="py-2 pr-3">
                  {g.title}
                  {g.comment && review.status === "completed" && <p className="text-xs text-muted-foreground">{g.comment}</p>}
                </td>
                <td className="py-2 tabular">{g.weight}%</td>
                <td className="py-2"><Rating value={g.self_rating} /></td>
                <td className="py-2">{review.status === "completed" ? <Rating value={g.manager_rating} /> : <span className="text-muted-foreground">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {review.status === "completed" && (review.strengths || review.improvements) && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-500/20 dark:bg-emerald-500/5">
            <p className="mb-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">Strengths</p>
            <p className="text-sm">{review.strengths || "—"}</p>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/20 dark:bg-amber-500/5">
            <p className="mb-1 text-xs font-semibold text-amber-700 dark:text-amber-300">Areas of improvement</p>
            <p className="text-sm">{review.improvements || "—"}</p>
          </div>
        </div>
      )}
    </Section>
  );
}
