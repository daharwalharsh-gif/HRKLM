import { useEffect, useMemo, useState, type ComponentType } from "react";
import { CalendarCheck2, ChevronRight, DoorOpen, Loader2, Plane, Save, UserPlus, Wallet, Workflow as WorkflowIcon, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { MiniStat, PageHeader, Section, ErrorState, LoadingState, EmptyState } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f } from "@/data";
import type { AuditLog, Workflow, WorkflowKey, WorkflowSettings } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useList, useRows } from "@/hooks/use-data";
import { describeAudit, entityLabel } from "@/lib/activity";
import { WORKFLOW_DEFINITIONS, type WorkflowDefinition } from "@/lib/constants";
import { fmtMonth, monthStart, parseISODate, timeAgo, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICONS: Record<WorkflowKey, ComponentType<{ className?: string }>> = {
  employee_creation: UserPlus,
  attendance: CalendarCheck2,
  leave: Plane,
  payroll: Wallet,
  exit: DoorOpen,
};

const ACTIVE_EXIT = ["submitted", "manager_approved", "hr_approved", "notice_period", "clearance", "settlement"] as const;

function Pipeline({ steps }: { steps: string[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-y-2">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border bg-secondary/60 py-1 pr-3 pl-1 text-xs font-medium text-secondary-foreground">
            <span className="flex size-5 items-center justify-center rounded-full bg-gradient-to-br from-[#172554] to-[#2563eb] text-[10px] font-semibold text-white">{i + 1}</span>
            {s}
          </span>
          {i < steps.length - 1 && <ChevronRight className="mx-1 size-4 shrink-0 text-muted-foreground/60" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

/** Live counters per workflow, straight from the database. */
function useWorkflowStats() {
  const today = todayISO();
  const m0 = monthStart(today);
  const m0ts = parseISODate(m0).toISOString();
  const y0 = `${today.slice(0, 4)}-01-01`;
  const newEmps = useRows("employees", { filters: [f.gte("created_at", m0ts)] });
  const todayAtt = useRows("attendance", { filters: [f.eq("date", today)] });
  const monthAtt = useList("attendance", { filters: [f.gte("date", m0)], limit: 1 });
  const runs = useRows("payroll", { order: [{ col: "month", asc: false }] });
  const pendingMgr = useList("leave_requests", { filters: [f.eq("status", "pending")], limit: 1 });
  const pendingHr = useList("leave_requests", { filters: [f.eq("status", "manager_approved")], limit: 1 });
  const approvedMonth = useList("leave_requests", { filters: [f.eq("status", "approved"), f.gte("from_date", m0)], limit: 1 });
  const exits = useRows("exit_requests", { filters: [f.in("status", [...ACTIVE_EXIT])] });

  const latest = runs.rows[0];
  const stats: Record<WorkflowKey, { label: string; value: React.ReactNode }[]> = {
    employee_creation: [
      { label: "Onboarded this month", value: newEmps.rows.length },
      { label: "With login", value: newEmps.rows.filter((e) => e.user_id).length },
      { label: "Without login", value: newEmps.rows.filter((e) => !e.user_id).length },
    ],
    attendance: [
      { label: "Checked in today", value: todayAtt.rows.filter((a) => a.check_in).length },
      { label: "Records this month", value: monthAtt.data?.count ?? 0 },
      { label: "Locked months", value: runs.rows.filter((r) => r.attendance_locked).length },
    ],
    leave: [
      { label: "Pending manager", value: pendingMgr.data?.count ?? 0 },
      { label: "Pending HR", value: pendingHr.data?.count ?? 0 },
      { label: "Approved this month", value: approvedMonth.data?.count ?? 0 },
    ],
    payroll: [
      { label: "Latest run", value: latest ? fmtMonth(latest.month) : "—" },
      { label: "Status", value: latest ? <StatusBadge status={latest.status} /> : "—" },
      { label: "Runs this year", value: runs.rows.filter((r) => r.month >= y0).length },
    ],
    exit: ACTIVE_EXIT.filter((s) => s !== "hr_approved").map((s) => ({
      label: s === "manager_approved" ? "Mgr approved" : s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      value: exits.rows.filter((e) => e.status === s).length,
    })),
  };
  const loading = newEmps.isLoading || runs.isLoading || exits.isLoading;
  return { stats, loading };
}

function WorkflowCard({ def, row, stats, canEdit }: { def: WorkflowDefinition; row: Workflow | undefined; stats: { label: string; value: React.ReactNode }[]; canEdit: boolean }) {
  const Icon = ICONS[def.key];
  const current = useMemo<WorkflowSettings>(() => ({ ...def.settings, ...(row?.settings ?? {}) }), [def, row]);
  const [draft, setDraft] = useState<WorkflowSettings>(current);
  useEffect(() => setDraft(current), [current]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);

  const save = useAction(
    async (settings: WorkflowSettings) => {
      if (def.key === "leave" && settings.require_manager_approval === false && settings.require_hr_approval === false)
        throw new Error("Leave needs at least one approval level – keep manager or HR approval on.");
      if (row) return db.update("workflows", row.id, { settings });
      const [r] = await db.insert("workflows", [{ key: def.key, name: def.name, description: def.description, steps: def.steps, settings, is_active: true }]);
      return r;
    },
    { success: `${def.name} workflow saved` },
  );
  const toggle = useAction(
    async (is_active: boolean) => {
      if (row) return db.update("workflows", row.id, { is_active });
      const [r] = await db.insert("workflows", [{ key: def.key, name: def.name, description: def.description, steps: def.steps, settings: def.settings, is_active }]);
      return r;
    },
    { success: (_r, a) => `${def.name} workflow ${a ? "activated" : "paused"}` },
  );
  const active = row?.is_active ?? true;

  return (
    <Section
      className={cn(!active && "opacity-80")}
      title={
        <span className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-secondary text-brand-blue">
            <Icon className="size-4" />
          </span>
          <span>
            Workflow {WORKFLOW_DEFINITIONS.findIndex((d) => d.key === def.key) + 1} – {def.name}
          </span>
        </span>
      }
      description={def.description}
      actions={
        <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <StatusBadge status={active ? "active" : "inactive"} label={active ? "Active" : "Paused"} />
          <Switch checked={active} disabled={!canEdit || toggle.isPending} onCheckedChange={(v) => toggle.mutate(v)} aria-label={`${def.name} active`} />
        </label>
      }
    >
      <div className="space-y-5">
        <Pipeline steps={row?.steps?.length ? row.steps : def.steps} />
        <div className={cn("grid gap-2", stats.length > 3 ? "grid-cols-2 sm:grid-cols-5" : "grid-cols-3")}>
          {stats.map((s) => (
            <MiniStat key={s.label} label={s.label} value={s.value} />
          ))}
        </div>
        <div className="rounded-xl border bg-muted/20">
          <p className="border-b px-4 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Automation rules</p>
          <div className="divide-y">
            {Object.keys(def.settingLabels).map((k) => {
              const v = draft[k];
              const id = `wf-${def.key}-${k}`;
              return (
                <div key={k} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <label htmlFor={id} className="text-sm">
                    {def.settingLabels[k]}
                  </label>
                  {typeof def.settings[k] === "boolean" ? (
                    <Switch id={id} checked={v !== false} disabled={!canEdit} onCheckedChange={(c) => setDraft({ ...draft, [k]: c })} />
                  ) : (
                    <Input
                      id={id}
                      className="h-8 w-40"
                      type={typeof def.settings[k] === "number" ? "number" : "text"}
                      value={String(v ?? "")}
                      disabled={!canEdit}
                      onChange={(e) => setDraft({ ...draft, [k]: typeof def.settings[k] === "number" ? Number(e.target.value) : e.target.value })}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {canEdit && (
          <div className="flex justify-end gap-2">
            {dirty && (
              <Button variant="outline" onClick={() => setDraft(current)}>
                Discard
              </Button>
            )}
            <Button disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save rules
            </Button>
          </div>
        )}
      </div>
    </Section>
  );
}

export function WorkflowsPage() {
  const { can } = useAuth();
  const wf = useRows("workflows");
  const { stats } = useWorkflowStats();
  const feed = useRows("audit_logs", { order: [{ col: "created_at", asc: false }], limit: 30 });
  const canEdit = can("workflows", "edit");

  return (
    <div>
      <PageHeader
        title="Workflow Automation"
        description="The five automated HR workflows – each step runs on real records and notifies the right people."
        icon={WorkflowIcon}
      />
      {wf.isLoading ? (
        <LoadingState />
      ) : wf.error ? (
        <ErrorState error={wf.error} retry={() => wf.refetch()} />
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-6">
            {WORKFLOW_DEFINITIONS.map((def) => (
              <WorkflowCard key={def.key} def={def} row={wf.rows.find((r) => r.key === def.key)} stats={stats[def.key]} canEdit={canEdit} />
            ))}
          </div>
          <div className="xl:sticky xl:top-20 xl:self-start">
            <Section title="Recent automation activity" description="Latest 30 events across every workflow" contentClassName="p-0">
              {feed.isLoading ? (
                <LoadingState />
              ) : feed.error ? (
                <p className="p-5 text-sm text-muted-foreground">Activity feed requires audit-log access.</p>
              ) : !feed.rows.length ? (
                <EmptyState icon={Zap} title="No activity yet" />
              ) : (
                <ol className="scrollbar-thin max-h-[calc(100vh-12rem)] overflow-y-auto">
                  {feed.rows.map((l: AuditLog) => {
                    const d = describeAudit(l);
                    return (
                      <li key={l.id} className="relative border-b px-5 py-3 last:border-0">
                        <p className="text-sm font-medium">{d.title}</p>
                        {d.detail && <p className="truncate text-xs text-muted-foreground">{d.detail}</p>}
                        <p className="mt-1 text-[11px] text-muted-foreground/80">
                          {l.actor_name ?? "System"} · {entityLabel(l.entity)} · {timeAgo(l.created_at)}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              )}
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}
