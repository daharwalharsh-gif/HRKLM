import { useMemo, useState } from "react";
import { ArchiveRestore, History, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, SearchInput, SelectField } from "@/components/common/form";
import { PeriodFilter, periodFor, type Period } from "@/components/common/period-filter";
import { InfoGrid, PageHeader, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { canRestore, restoreDeleted, type RestoreResult } from "@/services/audit-restore";
import { useQueryClient } from "@tanstack/react-query";
import { db, f, type Filter } from "@/data";
import type { AuditLog } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useList } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { describeAudit, diffKeys, entityLabel } from "@/lib/activity";
import { exportExcel } from "@/lib/excel";
import { addDays, fmtDateTime, parseISODate } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";

const ENTITIES = [
  "employees", "employee_financials", "salary_structures", "attendance", "leave_requests", "leave_balances", "payroll", "payslips", "documents",
  "performance", "tasks", "expenses", "assets", "helpdesk_tickets", "exit_requests", "users", "roles", "permissions", "companies", "branches",
  "departments", "designations", "shifts", "holidays", "leave_types", "salary_components", "workflows", "announcements",
];
const ACTION_OPTIONS = ["create", "update", "delete", "login", "export", "import"].map((a) => ({ value: a, label: a[0].toUpperCase() + a.slice(1) }));
const ACTION_TONE: Record<string, string> = { create: "active", update: "in_progress", delete: "rejected", login: "neutral", export: "pending", import: "pending" };

/** Local-midnight ISO timestamp for a YYYY-MM-DD date. */
const startOf = (iso: string) => parseISODate(iso).toISOString();

const fmtVal = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

export function AuditPage() {
  const L = useLookups();
  const { can, company } = useAuth();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [restoring, setRestoring] = useState<string | null>(null);
  const [dates, setDates] = useState<Period>(() => periodFor("30d"));
  const { from, to } = dates;
  const [entity, setEntity] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [open, setOpen] = useState<AuditLog | null>(null);

  const filters = useMemo(() => {
    const fl: Filter[] = [];
    if (from) fl.push(f.gte("created_at", startOf(from)));
    if (to) fl.push(f.lt("created_at", startOf(addDays(to, 1))));
    if (entity) fl.push(f.eq("entity", entity));
    if (action) fl.push(f.eq("action", action));
    if (actor.trim()) fl.push(f.ilike("actor_name", actor.trim()));
    if (employeeId) fl.push(f.eq("employee_id", employeeId));
    return fl;
  }, [from, to, entity, action, actor, employeeId]);

  const q = useList("audit_logs", { filters, order: [{ col: "created_at", asc: false }], range: [page * pageSize, page * pageSize + pageSize - 1] });
  const rows = q.data?.rows ?? [];

  const reset = () => {
    setDates(periodFor("30d"));
    setEntity("");
    setAction("");
    setActor("");
    setEmployeeId(null);
    setPage(0);
  };

  const report = (r: RestoreResult) => {
    qc.invalidateQueries();
    const parts = [`${r.restored} record(s) restored`];
    if (r.already) parts.push(`${r.already} were already there`);
    if (r.failed.length) parts.push(`${r.failed.length} could not be restored: ${[...new Set(r.failed.map((x) => x.reason))].slice(0, 2).join("; ")}`);
    (r.failed.length ? toast.warning : toast.success)(parts.join(" · "), { duration: 10000 });
  };
  const restoreOne = async (l: AuditLog) => {
    setRestoring(l.id);
    try {
      report(await restoreDeleted([l]));
    } finally {
      setRestoring(null);
    }
  };
  const restoreAll = async () => {
    const list = (await fetchAll()).filter(canRestore);
    if (!list.length) return toast.info("No restorable deletions for these filters (attendance, holidays and tasks can be restored).");
    const ok = await confirm({
      title: `Restore ${list.length} deleted record(s)?`,
      description: "Every attendance, holiday and task deletion matching the current filters is put back exactly as it was. Records that already exist again are left alone.",
      confirmText: "Restore",
    });
    if (!ok) return;
    setRestoring("all");
    try {
      report(await restoreDeleted(list, (d, t) => toast.loading(`Restoring ${d} of ${t}…`, { id: "restore" })));
    } finally {
      toast.dismiss("restore");
      setRestoring(null);
    }
  };
  const fetchAll = async () => (await db.list("audit_logs", { filters, order: [{ col: "created_at", asc: false }] })).rows;
  const exportRows = (list: AuditLog[]) =>
    list.map((l) => {
      const d = describeAudit(l);
      return {
        Time: fmtDateTime(l.created_at),
        User: l.actor_name ?? "System",
        Action: l.action,
        Module: entityLabel(l.entity),
        Activity: d.title,
        Details: d.detail ?? "",
        Employee: l.employee_id ? `${L.emp(l.employee_id)?.employee_code ?? ""} ${L.empName(l.employee_id)}`.trim() : "",
      };
    });

  const columns: Column<AuditLog>[] = [
    { key: "time", header: "Time", cell: (l) => <span className="text-xs whitespace-nowrap text-muted-foreground tabular">{fmtDateTime(l.created_at)}</span> },
    { key: "actor", header: "User", cell: (l) => <span className="font-medium">{l.actor_name ?? "System"}</span> },
    { key: "action", header: "Action", cell: (l) => <StatusBadge status={ACTION_TONE[l.action] ?? "neutral"} label={l.action[0].toUpperCase() + l.action.slice(1)} dot={false} /> },
    { key: "entity", header: "Module", cell: (l) => <span className="text-sm whitespace-nowrap">{entityLabel(l.entity)}</span> },
    {
      key: "activity",
      header: "Activity",
      cell: (l) => {
        const d = describeAudit(l);
        return (
          <div className="max-w-[340px] min-w-[180px]">
            <p className="truncate text-sm">{d.title}</p>
            {d.detail && <p className="truncate text-xs text-muted-foreground">{d.detail}</p>}
          </div>
        );
      },
    },
    { key: "employee", header: "Employee", cell: (l) => (l.employee_id ? <EmployeeCell id={l.employee_id} size={28} /> : <span className="text-muted-foreground">—</span>) },
  ];

  const keys = open ? (open.action === "update" ? diffKeys(open.old_data, open.new_data) : Object.keys((open.new_data ?? open.old_data ?? {}) as object).filter((k) => !["id", "company_id", "created_at", "updated_at"].includes(k))) : [];

  return (
    <div>
      <PageHeader
        title="Audit Logs"
        description="Every create, update, delete, sign-in, import and export – who did what, and when."
        icon={History}
        actions={
          can("audit", "export") && (
            <ExportMenu
              entity="audit_logs"
              onExcel={async () => exportExcel(`audit-log-${from}-to-${to}`, [{ name: "Audit log", rows: exportRows(await fetchAll()) }])}
              onPdf={async () => {
                const list = exportRows(await fetchAll());
                exportTablePdf({
                  filename: `audit-log-${from}-to-${to}`,
                  title: "AUDIT LOG",
                  subtitle: `${from} to ${to}`,
                  company,
                  landscape: true,
                  columns: ["Time", "User", "Action", "Module", "Activity", "Details", "Employee"],
                  rows: list.map((r) => [r.Time, r.User, r.Action, r.Module, r.Activity, r.Details, r.Employee]),
                });
              }}
            />
          )
        }
      />

      <Section contentClassName="p-0">
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[auto_1fr_1fr_1fr_1fr] [&>*]:min-w-0">
          <Field label="Date" className="sm:col-span-2 lg:col-span-1">
            <PeriodFilter value={dates} onChange={(p) => (setDates(p), setPage(0))} noun="When" />
          </Field>
          <Field label="Module">
            <SelectField value={entity} onChange={(v) => (setEntity(v), setPage(0))} allLabel="All modules" options={ENTITIES.map((e) => ({ value: e, label: entityLabel(e) }))} />
          </Field>
          <Field label="Action">
            <SelectField value={action} onChange={(v) => (setAction(v), setPage(0))} allLabel="All actions" options={ACTION_OPTIONS} />
          </Field>
          <Field label="User">
            <SearchInput value={actor} onChange={(v) => (setActor(v), setPage(0))} placeholder="Name…" />
          </Field>
          <Field label="Employee">
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <EmployeePicker value={employeeId} onChange={(v) => (setEmployeeId(v), setPage(0))} placeholder="Any employee" />
              </div>
              <Button variant="ghost" size="icon" onClick={reset} aria-label="Reset filters" title="Reset filters">
                <RotateCcw />
              </Button>
            </div>
          </Field>
        </div>
        {action === "delete" && can("attendance", "edit") && (
          <div className="flex flex-col gap-2 border-b bg-amber-50/60 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:bg-amber-950/20">
            <p className="text-muted-foreground">Deleted something by mistake? Attendance, holiday and task deletions shown here can be put back exactly as they were.</p>
            <Button size="sm" onClick={restoreAll} disabled={!!restoring || !(q.data?.count ?? 0)}>
              {restoring === "all" ? <Loader2 className="animate-spin" /> : <ArchiveRestore />} Restore deleted records
            </Button>
          </div>
        )}
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(l) => l.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          onRowClick={setOpen}
          server={{ page, pageSize, total: q.data?.count ?? 0, onPage: setPage, onPageSize: (n) => (setPageSize(n), setPage(0)) }}
          empty={{ title: "No activity for these filters", description: "Try widening the date range or clearing filters.", icon: History }}
        />
      </Section>

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {open && (
            <>
              <SheetHeader>
                <SheetTitle>{describeAudit(open).title}</SheetTitle>
                <SheetDescription>
                  {entityLabel(open.entity)} · {fmtDateTime(open.created_at)}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-6 px-4 pb-8">
                <InfoGrid
                  cols={2}
                  items={[
                    { label: "Performed by", value: open.actor_name ?? "System" },
                    { label: "Action", value: <StatusBadge status={ACTION_TONE[open.action] ?? "neutral"} label={open.action} dot={false} /> },
                    { label: "Module", value: entityLabel(open.entity) },
                    { label: "Record ID", value: <span className="font-mono text-xs break-all">{open.entity_id ?? "—"}</span> },
                    { label: "Employee", value: open.employee_id ? <EmployeeCell id={open.employee_id} size={28} /> : "—", full: true },
                    ...(open.summary ? [{ label: "Summary", value: open.summary, full: true }] : []),
                  ]}
                />
                {canRestore(open) && can("attendance", "edit") && (
                  <Button onClick={() => restoreOne(open)} disabled={!!restoring} className="w-full">
                    {restoring === open.id ? <Loader2 className="animate-spin" /> : <ArchiveRestore />} Restore this record
                  </Button>
                )}
                <div>
                  <p className="mb-2 text-sm font-semibold">{open.action === "update" ? "Changed fields" : open.action === "delete" ? "Deleted values" : "Recorded values"}</p>
                  {!keys.length ? (
                    <p className="rounded-lg bg-muted/50 px-3 py-4 text-center text-sm text-muted-foreground">No field-level data for this entry.</p>
                  ) : (
                    <div className="overflow-hidden rounded-lg border">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/60 text-xs text-muted-foreground uppercase">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold">Field</th>
                            {open.action === "update" && <th className="px-3 py-2 text-left font-semibold">Before</th>}
                            <th className="px-3 py-2 text-left font-semibold">{open.action === "update" ? "After" : "Value"}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {keys.map((k) => {
                            const o = (open.old_data ?? {}) as Record<string, unknown>;
                            const n = (open.new_data ?? {}) as Record<string, unknown>;
                            return (
                              <tr key={k} className="border-t align-top">
                                <td className="px-3 py-2 font-medium whitespace-nowrap text-muted-foreground">{k.replace(/_/g, " ")}</td>
                                {open.action === "update" && <td className="px-3 py-2 break-all text-red-700 line-through decoration-red-300 dark:text-red-300">{fmtVal(o[k])}</td>}
                                <td className="px-3 py-2 break-all text-emerald-700 dark:text-emerald-300">{fmtVal(open.action === "delete" ? o[k] : n[k])}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">Aadhaar, PAN, bank and statutory numbers are masked in the audit trail.</p>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
