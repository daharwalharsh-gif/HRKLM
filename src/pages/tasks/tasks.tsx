import { useMemo, useState } from "react";
import { CalendarClock, ClipboardList, Columns3, List, ListChecks, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, FormDialog, SearchInput, SelectField, type FieldDef, type Values } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, PageHeader, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { Task, TaskStatus } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { PRIORITIES, TASK_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { addDays, fmtDate, todayISO } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { saveTask, setTaskStatus } from "@/services/modules";
import { cn } from "@/lib/utils";
import { CheckCircle2, AlertTriangle, Timer } from "lucide-react";

const BOARD: { status: TaskStatus; label: string; accent: string }[] = [
  { status: "todo", label: "To do", accent: "bg-amber-500" },
  { status: "in_progress", label: "In progress", accent: "bg-blue-500" },
  { status: "review", label: "In review", accent: "bg-violet-500" },
  { status: "done", label: "Done", accent: "bg-emerald-500" },
];
const CANCELLED = { status: "cancelled" as TaskStatus, label: "Cancelled", accent: "bg-slate-400" };

const PRIORITY_STYLE: Record<string, string> = {
  urgent: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-300",
  high: "bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300",
  medium: "bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-500/10 dark:text-blue-300",
  low: "bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300",
};

const isOverdue = (t: Task) => !!t.due_date && t.due_date < todayISO() && t.status !== "done" && t.status !== "cancelled";

function PriorityPill({ p }: { p: string }) {
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset", PRIORITY_STYLE[p] ?? PRIORITY_STYLE.low)}>{labelOf(PRIORITIES, p)}</span>;
}

export function TasksPage() {
  const { can, employee } = useAuth();
  const L = useLookups();
  const isManager = !!employee && L.directory.some((d) => d.reporting_manager_id === employee.id);
  if (L.loading && !can("tasks", "view")) return <BoardSkeleton />;
  if (!can("tasks", "view") && !isManager) return <MyTasksPage />;
  return <TaskWorkspace mode="admin" isManager={isManager} />;
}

export function MyTasksPage() {
  return <TaskWorkspace mode="self" isManager={false} />;
}

function BoardSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-64 rounded-xl" />
      ))}
    </div>
  );
}

function TaskWorkspace({ mode, isManager }: { mode: "admin" | "self"; isManager: boolean }) {
  const { can, employee } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();

  const filters = mode === "self" ? [f.eq("employee_id", employee?.id ?? "__none__")] : [];
  const q = useRows("tasks", { filters, order: [{ col: "due_date", asc: true }] });

  const [view, setView] = useState<"board" | "list">("board");
  const [search, setSearch] = useState("");
  const [assignee, setAssignee] = useState<string | null>(null);
  const [priority, setPriority] = useState("");
  const [dept, setDept] = useState("");
  const [due, setDue] = useState("");
  const [period, setPeriod] = useState<Period>(ANY_PERIOD);
  const [showCancelled, setShowCancelled] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const canCreate = mode === "admin" && (can("tasks", "add") || isManager);
  const canDelete = mode === "admin" && can("tasks", "delete");
  const canEditTask = (t: Task) => mode === "admin" && (can("tasks", "edit") || L.emp(t.employee_id)?.reporting_manager_id === employee?.id);

  const save = useAction((v: { values: Partial<Task>; id?: string }) => saveTask(actor, v.values, v.id), { success: (_r, a) => (a.id ? "Task updated" : "Task assigned") });
  const move = useAction((v: { task: Task; status: TaskStatus }) => setTaskStatus(actor, v.task, v.status), { success: (_r, a) => `Moved to ${labelOf(TASK_STATUSES, a.status)}` });
  const remove = useAction((id: string) => db.remove("tasks", id), { success: "Task deleted" });

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    const week = addDays(todayISO(), 7);
    return q.rows.filter((r) => {
      if (assignee && r.employee_id !== assignee) return false;
      if (priority && r.priority !== priority) return false;
      if (dept && L.emp(r.employee_id)?.department_id !== dept) return false;
      if (due === "overdue" && !isOverdue(r)) return false;
      if (due === "week" && !(r.due_date && r.due_date >= todayISO() && r.due_date <= week)) return false;
      if (due === "none" && r.due_date) return false;
      if (!inPeriod(r.due_date, period)) return false;
      if (t && !`${r.title} ${r.description ?? ""} ${L.empName(r.employee_id)}`.toLowerCase().includes(t)) return false;
      return true;
    });
  }, [q.rows, search, assignee, priority, dept, due, period, L]);

  const columns = showCancelled ? [...BOARD, CANCELLED] : BOARD;
  const open = q.rows.filter((r) => r.status !== "done" && r.status !== "cancelled");
  const overdue = q.rows.filter(isOverdue);
  const doneThisWeek = q.rows.filter((r) => r.status === "done" && r.completed_at && r.completed_at.slice(0, 10) >= addDays(todayISO(), -7));

  const reportFilter = useMemo(
    () => (can("tasks", "add") ? undefined : (e: { reporting_manager_id: string | null }) => e.reporting_manager_id === employee?.id),
    [can, employee?.id],
  );

  const fields: FieldDef[] = [
    { name: "employee_id", label: "Assign to", type: "employee", required: true, span: 2, employeeFilter: reportFilter as never },
    { name: "title", label: "Title", type: "text", required: true, span: 2, placeholder: "e.g. Complete 120 pcs of style KL-2214" },
    { name: "description", label: "Description", type: "textarea", span: 2 },
    { name: "priority", label: "Priority", type: "select", options: PRIORITIES, required: true },
    { name: "due_date", label: "Due date", type: "date" },
    ...(editing ? [{ name: "status", label: "Status", type: "select", options: TASK_STATUSES, required: true } as FieldDef] : []),
  ];

  const onDelete = async (t: Task) => {
    if (await confirm({ title: "Delete task?", description: `"${t.title}" will be permanently removed.`, destructive: true, confirmText: "Delete" })) await remove.mutateAsync(t.id);
  };

  const exportRows = () =>
    rows.map((r) => ({
      Title: r.title,
      Assignee: L.empName(r.employee_id),
      "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
      Department: L.dept(L.emp(r.employee_id)?.department_id),
      Priority: labelOf(PRIORITIES, r.priority),
      Status: labelOf(TASK_STATUSES, r.status),
      "Due date": r.due_date ? fmtDate(r.due_date) : "",
      Overdue: isOverdue(r) ? "Yes" : "",
      Completed: r.completed_at ? fmtDate(r.completed_at.slice(0, 10)) : "",
    }));

  const listColumns: Column<Task>[] = [
    { key: "title", header: "Task", cell: (r) => <div className="max-w-[320px]"><p className="truncate font-medium">{r.title}</p>{r.description && <p className="truncate text-xs text-muted-foreground">{r.description}</p>}</div>, sort: (r) => r.title },
    { key: "emp", header: "Assignee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id), hidden: mode === "self" },
    { key: "priority", header: "Priority", cell: (r) => <PriorityPill p={r.priority} />, sort: (r) => ["low", "medium", "high", "urgent"].indexOf(r.priority) },
    { key: "due", header: "Due", cell: (r) => <span className={cn(isOverdue(r) && "font-medium text-red-600")}>{fmtDate(r.due_date)}</span>, sort: (r) => r.due_date ?? "9999" },
    { key: "status", header: "Status", cell: (r) => <StatusMenu task={r} onMove={(s) => move.mutate({ task: r, status: s })} />, sort: (r) => r.status },
    {
      key: "actions",
      header: "",
      className: "w-10",
      cell: (r) => <TaskActions task={r} canEdit={canEditTask(r)} canDelete={canDelete} onEdit={() => { setEditing(r); setFormOpen(true); }} onDelete={() => onDelete(r)} />,
    },
  ];

  return (
    <div>
      <PageHeader
        title={mode === "self" ? "My Tasks" : "Task Management"}
        description={mode === "self" ? "Work assigned to you. Update the status as you progress." : "Assign, track and close work across teams."}
        icon={ListChecks}
        actions={
          <>
            {mode === "admin" && (
              <ExportMenu
                entity="tasks"
                onExcel={() => exportExcel(`tasks-${todayISO()}`, [{ name: "Tasks", rows: exportRows() }])}
                onPdf={() => {
                  const r = exportRows();
                  exportTablePdf({ filename: `tasks-${todayISO()}`, title: "Task Report", subtitle: fmtDate(todayISO()), company: actor.company, columns: Object.keys(r[0] ?? { Title: "" }), rows: r.map((x) => Object.values(x)), landscape: true });
                }}
              />
            )}
            {canCreate && (
              <Button onClick={() => { setEditing(null); setFormOpen(true); }}>
                <Plus /> New task
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Open tasks" value={open.length} icon={ClipboardList} tone="blue" loading={q.isLoading} />
        <StatCard label="In progress" value={q.rows.filter((r) => r.status === "in_progress").length} icon={Timer} tone="violet" loading={q.isLoading} />
        <StatCard label="Overdue" value={overdue.length} icon={AlertTriangle} tone="red" loading={q.isLoading} onClick={() => setDue(due === "overdue" ? "" : "overdue")} hint={due === "overdue" ? "Filter applied" : "Click to filter"} />
        <StatCard label="Done (7 days)" value={doneThisWeek.length} icon={CheckCircle2} tone="green" loading={q.isLoading} />
      </div>

      <Card className="mb-5 gap-0 p-3 shadow-xs">
        <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
          <SearchInput value={search} onChange={setSearch} placeholder="Search tasks…" className="lg:w-64" />
          {mode === "admin" && (
            <>
              <EmployeePicker value={assignee} onChange={setAssignee} placeholder="All assignees" className="lg:w-56" />
              <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" className="lg:w-44" />
            </>
          )}
          <SelectField value={priority} onChange={setPriority} options={PRIORITIES} allLabel="All priorities" className="lg:w-40" />
          <SelectField
            value={due}
            onChange={setDue}
            options={[
              { value: "overdue", label: "Overdue" },
              { value: "week", label: "Due this week" },
              { value: "none", label: "No due date" },
            ]}
            allLabel="Any deadline"
            className="lg:w-40"
          />
          <PeriodFilter value={period} onChange={setPeriod} noun="Due" />
          <div className="flex items-center gap-3 lg:ml-auto">
            <div className="flex items-center gap-2">
              <Switch id="show-cancelled" checked={showCancelled} onCheckedChange={setShowCancelled} />
              <Label htmlFor="show-cancelled" className="text-xs text-muted-foreground">Cancelled</Label>
            </div>
            <div className="flex rounded-lg border p-0.5">
              <Button size="icon-sm" variant={view === "board" ? "secondary" : "ghost"} onClick={() => setView("board")} aria-label="Board view">
                <Columns3 />
              </Button>
              <Button size="icon-sm" variant={view === "list" ? "secondary" : "ghost"} onClick={() => setView("list")} aria-label="List view">
                <List />
              </Button>
            </div>
          </div>
        </div>
      </Card>

      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <BoardSkeleton />
      ) : view === "board" ? (
        <div className={cn("grid gap-4", showCancelled ? "md:grid-cols-2 xl:grid-cols-5" : "md:grid-cols-2 xl:grid-cols-4")}>
          {columns.map((col) => {
            const items = rows.filter((r) => r.status === col.status);
            return (
              <div key={col.status} className="flex min-h-[200px] flex-col rounded-xl border bg-muted/30 p-3">
                <div className="mb-3 flex items-center gap-2 px-1">
                  <span className={cn("size-2 rounded-full", col.accent)} />
                  <p className="text-sm font-semibold">{col.label}</p>
                  <span className="ml-auto rounded-full bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border">{items.length}</span>
                </div>
                <div className="flex flex-1 flex-col gap-2.5">
                  {items.length === 0 && <p className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">No tasks</p>}
                  {items.map((t) => (
                    <TaskCard
                      key={t.id}
                      task={t}
                      showAssignee={mode === "admin"}
                      canEdit={canEditTask(t)}
                      canDelete={canDelete}
                      onMove={(s) => move.mutate({ task: t, status: s })}
                      onEdit={() => {
                        setEditing(t);
                        setFormOpen(true);
                      }}
                      onDelete={() => onDelete(t)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <DataTable
            columns={listColumns}
            rows={showCancelled ? rows : rows.filter((r) => r.status !== "cancelled")}
            rowKey={(r) => r.id}
            loading={q.isLoading}
            empty={{ title: "No tasks found", description: "Try changing the filters.", icon: ListChecks }}
          />
        </Card>
      )}
      {!q.isLoading && !q.error && q.rows.length === 0 && view === "board" && (
        <EmptyState icon={ListChecks} title={mode === "self" ? "No tasks assigned to you" : "No tasks yet"} description={canCreate ? "Create the first task and assign it to an employee." : undefined} className="mt-4" />
      )}

      <FormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title={editing ? "Edit task" : "Assign a new task"}
        description={editing ? undefined : "The assignee is notified instantly."}
        fields={fields}
        initial={
          editing
            ? { employee_id: editing.employee_id, title: editing.title, description: editing.description, priority: editing.priority, due_date: editing.due_date, status: editing.status }
            : { priority: "medium", due_date: addDays(todayISO(), 3) }
        }
        submitText={editing ? "Save changes" : "Assign task"}
        onSubmit={async (v: Values) => {
          const values: Partial<Task> = { employee_id: v.employee_id, title: v.title, description: v.description, priority: v.priority, due_date: v.due_date };
          if (editing) {
            values.status = v.status;
            if (v.status !== editing.status) values.completed_at = v.status === "done" ? new Date().toISOString() : null;
          }
          await save.mutateAsync({ values, id: editing?.id });
        }}
      />
    </div>
  );
}

function StatusMenu({ task, onMove }: { task: Task; onMove: (s: TaskStatus) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="rounded-full focus-visible:ring-2 focus-visible:ring-ring" onClick={(e) => e.stopPropagation()} aria-label="Change status">
          <StatusBadge status={task.status} label={labelOf(TASK_STATUSES, task.status)} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Move to</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={task.status} onValueChange={(v) => v !== task.status && onMove(v as TaskStatus)}>
          {TASK_STATUSES.map((s) => (
            <DropdownMenuRadioItem key={s.value} value={s.value}>
              {s.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TaskActions({ task, canEdit, canDelete, onEdit, onDelete }: { task: Task; canEdit: boolean; canDelete: boolean; onEdit: () => void; onDelete: () => void }) {
  if (!canEdit && !canDelete) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${task.title}`} onClick={(e) => e.stopPropagation()}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canEdit && (
          <DropdownMenuItem onClick={onEdit}>
            <Pencil /> Edit
          </DropdownMenuItem>
        )}
        {canEdit && canDelete && <DropdownMenuSeparator />}
        {canDelete && (
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TaskCard({ task, showAssignee, canEdit, canDelete, onMove, onEdit, onDelete }: { task: Task; showAssignee: boolean; canEdit: boolean; canDelete: boolean; onMove: (s: TaskStatus) => void; onEdit: () => void; onDelete: () => void }) {
  const L = useLookups();
  const e = L.emp(task.employee_id);
  const overdue = isOverdue(task);
  return (
    <div className={cn("group rounded-lg border bg-card p-3 shadow-xs transition hover:shadow-md", overdue && "border-red-300 dark:border-red-500/40")}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <PriorityPill p={task.priority} />
        <TaskActions task={task} canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete} />
      </div>
      <p className={cn("text-sm leading-snug font-medium", task.status === "done" && "text-muted-foreground line-through")}>{task.title}</p>
      {task.description && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{task.description}</p>}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className={cn("inline-flex items-center gap-1 text-xs", overdue ? "font-medium text-red-600" : "text-muted-foreground")}>
          <CalendarClock className="size-3.5" />
          {task.due_date ? (overdue ? `Overdue · ${fmtDate(task.due_date)}` : fmtDate(task.due_date)) : "No due date"}
        </span>
        {showAssignee && e && (
          <span className="flex items-center gap-1.5" title={e.full_name}>
            <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={22} />
            <span className="max-w-[90px] truncate text-xs text-muted-foreground">{e.full_name.split(" ")[0]}</span>
          </span>
        )}
      </div>
      <div className="mt-3 border-t pt-2">
        <StatusMenu task={task} onMove={onMove} />
      </div>
    </div>
  );
}
