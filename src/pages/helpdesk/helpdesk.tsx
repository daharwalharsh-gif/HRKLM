import { useMemo, useState } from "react";
import { CheckCircle2, CircleDot, Clock3, Headset, Inbox, LifeBuoy, Loader2, Plus, Send, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { FormDialog, SearchInput, SelectField } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, InfoGrid, LoadingState, PageHeader, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { f } from "@/data";
import type { HelpdeskTicket } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { PRIORITIES, TICKET_CATEGORIES, TICKET_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtDateTime, timeAgo, todayISO } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { commentTicket, raiseTicket, updateTicket } from "@/services/modules";
import { cn } from "@/lib/utils";

function resolutionHours(t: HelpdeskTicket): number | null {
  if (!t.resolved_at) return null;
  return (new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / 3_600_000;
}
function fmtDuration(h: number | null): string {
  if (h == null || isNaN(h)) return "—";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${h.toFixed(1)}h`;
  return `${(h / 24).toFixed(1)}d`;
}

export function HelpdeskPage() {
  const { can } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const q = useRows("helpdesk_tickets", { order: [{ col: "created_at", asc: false }] });
  const users = useRows("users", { filters: [f.eq("is_active", true)], order: [{ col: "full_name", asc: true }] });
  const userName = (id: string | null | undefined) => (id ? users.rows.find((u) => u.id === id)?.full_name ?? "—" : "Unassigned");

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState("");
  const [assignee, setAssignee] = useState("");
  const [period, setPeriod] = useState<Period>(ANY_PERIOD);
  const [selected, setSelected] = useState<string | null>(null);
  const [raiseOpen, setRaiseOpen] = useState(false);

  const raise = useAction((v: Partial<HelpdeskTicket>) => raiseTicket(actor, v), { success: (r) => `Ticket ${r.ticket_no} created` });

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return q.rows.filter((r) => {
      if (status === "active" ? !["open", "in_progress"].includes(r.status) : status && r.status !== status) return false;
      if (category && r.category !== category) return false;
      if (priority && r.priority !== priority) return false;
      if (assignee === "__unassigned" ? !!r.assigned_to : assignee && r.assigned_to !== assignee) return false;
      if (!inPeriod(r.created_at, period)) return false;
      if (t && !`${r.ticket_no} ${r.subject} ${L.empName(r.employee_id)}`.toLowerCase().includes(t)) return false;
      return true;
    });
  }, [q.rows, search, status, category, priority, assignee, period, L]);

  const resolved = q.rows.filter((r) => r.status === "resolved" || r.status === "closed");
  const hours = resolved.map(resolutionHours).filter((h): h is number => h != null);
  const avg = hours.length ? hours.reduce((a, b) => a + b, 0) / hours.length : null;
  const ticket = q.rows.find((r) => r.id === selected) ?? null;

  const exportRows = () =>
    rows.map((r) => ({
      Ticket: r.ticket_no,
      Employee: L.empName(r.employee_id),
      "Employee ID": L.emp(r.employee_id)?.employee_code ?? "",
      Subject: r.subject,
      Category: labelOf(TICKET_CATEGORIES, r.category),
      Priority: labelOf(PRIORITIES, r.priority),
      Status: labelOf(TICKET_STATUSES, r.status),
      "Assigned to": userName(r.assigned_to),
      Raised: fmtDate(r.created_at.slice(0, 10)),
      "Resolution time": fmtDuration(resolutionHours(r)),
    }));

  const columns: Column<HelpdeskTicket>[] = [
    { key: "no", header: "Ticket", cell: (r) => <span className="font-mono text-xs font-medium text-brand-blue">{r.ticket_no}</span>, sort: (r) => r.ticket_no },
    { key: "emp", header: "Employee", cell: (r) => <EmployeeCell id={r.employee_id} />, sort: (r) => L.empName(r.employee_id) },
    { key: "subject", header: "Subject", cell: (r) => <p className="max-w-[280px] truncate font-medium">{r.subject}</p>, sort: (r) => r.subject },
    { key: "cat", header: "Category", cell: (r) => labelOf(TICKET_CATEGORIES, r.category), sort: (r) => r.category },
    { key: "pri", header: "Priority", cell: (r) => <StatusBadge status={r.priority} label={labelOf(PRIORITIES, r.priority)} dot={false} />, sort: (r) => ["low", "medium", "high", "urgent"].indexOf(r.priority) },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} label={labelOf(TICKET_STATUSES, r.status)} />, sort: (r) => r.status },
    { key: "assigned", header: "Assigned to", cell: (r) => <span className={cn(!r.assigned_to && "text-muted-foreground")}>{userName(r.assigned_to)}</span>, sort: (r) => userName(r.assigned_to) },
    { key: "age", header: "Age", cell: (r) => <span className="text-muted-foreground">{timeAgo(r.created_at)}</span>, sort: (r) => r.created_at },
  ];

  return (
    <div>
      <PageHeader
        title="HR Helpdesk"
        description="Employee queries, grievances and service requests."
        icon={Headset}
        actions={
          <>
            {can("helpdesk", "export") && (
              <ExportMenu
                entity="helpdesk_tickets"
                onExcel={() => exportExcel(`helpdesk-${todayISO()}`, [{ name: "Tickets", rows: exportRows() }])}
                onPdf={() => {
                  const r = exportRows();
                  exportTablePdf({ filename: `helpdesk-${todayISO()}`, title: "Helpdesk Tickets", subtitle: fmtDate(todayISO()), company: actor.company, columns: Object.keys(r[0] ?? { Ticket: "" }), rows: r.map((x) => Object.values(x)), landscape: true });
                }}
              />
            )}
            {can("helpdesk", "add") && (
              <Button onClick={() => setRaiseOpen(true)}>
                <Plus /> Log ticket
              </Button>
            )}
          </>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Open" value={q.rows.filter((r) => r.status === "open").length} icon={Inbox} tone="amber" loading={q.isLoading} onClick={() => setStatus(status === "open" ? "" : "open")} hint="Click to filter" />
        <StatCard label="In progress" value={q.rows.filter((r) => r.status === "in_progress").length} icon={CircleDot} tone="blue" loading={q.isLoading} onClick={() => setStatus(status === "in_progress" ? "" : "in_progress")} hint="Click to filter" />
        <StatCard label="Resolved / closed" value={resolved.length} icon={CheckCircle2} tone="green" loading={q.isLoading} />
        <StatCard label="Avg. resolution time" value={fmtDuration(avg)} icon={Timer} tone="violet" loading={q.isLoading} hint={`${hours.length} resolved ticket(s)`} />
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:flex-wrap lg:items-center">
          <SearchInput value={search} onChange={setSearch} placeholder="Search ticket, subject, employee…" className="lg:w-72" />
          <SelectField value={status} onChange={setStatus} options={[{ value: "active", label: "Open + in progress" }, ...TICKET_STATUSES]} allLabel="All statuses" className="lg:w-44" />
          <SelectField value={category} onChange={setCategory} options={TICKET_CATEGORIES} allLabel="All categories" className="lg:w-44" />
          <SelectField value={priority} onChange={setPriority} options={PRIORITIES} allLabel="All priorities" className="lg:w-40" />
          <SelectField value={assignee} onChange={setAssignee} options={[{ value: "__unassigned", label: "Unassigned" }, ...users.rows.map((u) => ({ value: u.id, label: u.full_name }))]} allLabel="Any assignee" className="lg:w-48" />
          <PeriodFilter value={period} onChange={setPeriod} noun="Raised" />
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          onRowClick={(r) => setSelected(r.id)}
          empty={{ title: "No tickets", description: "Employee tickets raised from the portal appear here.", icon: LifeBuoy }}
        />
      </Card>

      <TicketSheet ticket={ticket} onClose={() => setSelected(null)} mode="admin" userName={userName} users={users.rows.map((u) => ({ value: u.id, label: u.full_name }))} />

      <FormDialog
        open={raiseOpen}
        onOpenChange={setRaiseOpen}
        title="Log a ticket on behalf of an employee"
        fields={[
          { name: "employee_id", label: "Employee", type: "employee", required: true, span: 2 },
          { name: "category", label: "Category", type: "select", options: TICKET_CATEGORIES, required: true },
          { name: "priority", label: "Priority", type: "select", options: PRIORITIES, required: true },
          { name: "subject", label: "Subject", type: "text", required: true, span: 2 },
          { name: "description", label: "Description", type: "textarea", span: 2 },
        ]}
        initial={{ category: "other", priority: "medium" }}
        submitText="Create ticket"
        onSubmit={async (v) => {
          await raise.mutateAsync({ employee_id: v.employee_id, category: v.category, priority: v.priority, subject: v.subject, description: v.description });
        }}
      />
    </div>
  );
}

export function MyTicketsPage() {
  const { employee } = useAuth();
  const actor = useActor();
  const q = useRows("helpdesk_tickets", { filters: [f.eq("employee_id", employee?.id ?? "__none__")], order: [{ col: "created_at", asc: false }] });
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const raise = useAction((v: Partial<HelpdeskTicket>) => raiseTicket(actor, v), { success: (r) => `Ticket ${r.ticket_no} raised. HR will get back to you soon.` });
  const ticket = q.rows.find((r) => r.id === selected) ?? null;
  const active = q.rows.filter((r) => r.status === "open" || r.status === "in_progress");

  return (
    <div>
      <PageHeader
        title="HR Tickets"
        description="Ask HR anything – payroll, leave, attendance, documents or a grievance."
        icon={LifeBuoy}
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus /> Raise a ticket
          </Button>
        }
      />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <StatCard label="Active" value={active.length} icon={Clock3} tone="amber" loading={q.isLoading} />
        <StatCard label="Resolved" value={q.rows.filter((r) => r.status === "resolved").length} icon={CheckCircle2} tone="green" loading={q.isLoading} />
        <StatCard label="All tickets" value={q.rows.length} icon={Inbox} tone="blue" loading={q.isLoading} />
      </div>
      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <LoadingState />
      ) : !q.rows.length ? (
        <Card className="py-0 shadow-xs">
          <EmptyState icon={LifeBuoy} title="No tickets yet" description="Raise a ticket and HR will respond here." action={<Button onClick={() => setOpen(true)}><Plus /> Raise a ticket</Button>} />
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.rows.map((t) => (
            <button key={t.id} type="button" onClick={() => setSelected(t.id)} className="card-hover rounded-xl border bg-card p-4 text-left shadow-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs text-brand-blue">{t.ticket_no}</p>
                  <p className="mt-0.5 truncate font-medium">{t.subject}</p>
                </div>
                <StatusBadge status={t.status} label={labelOf(TICKET_STATUSES, t.status)} />
              </div>
              {t.description && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{t.description}</p>}
              <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
                <span>{labelOf(TICKET_CATEGORIES, t.category)}</span>
                <span>·</span>
                <span>{timeAgo(t.created_at)}</span>
                {t.comments?.length > 0 && (
                  <>
                    <span>·</span>
                    <span>{t.comments.length} repl{t.comments.length === 1 ? "y" : "ies"}</span>
                  </>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
      <TicketSheet ticket={ticket} onClose={() => setSelected(null)} mode="self" userName={() => "HR team"} users={[]} />
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Raise an HR ticket"
        fields={[
          { name: "category", label: "Category", type: "select", options: TICKET_CATEGORIES, required: true },
          { name: "priority", label: "Priority", type: "select", options: PRIORITIES, required: true },
          { name: "subject", label: "Subject", type: "text", required: true, span: 2, placeholder: "Short summary of your query" },
          { name: "description", label: "Details", type: "textarea", required: true, span: 2 },
        ]}
        initial={{ category: "other", priority: "medium" }}
        submitText="Submit ticket"
        onSubmit={async (v) => {
          await raise.mutateAsync({ employee_id: employee!.id, category: v.category, priority: v.priority, subject: v.subject, description: v.description });
        }}
      />
    </div>
  );
}

function TicketSheet({
  ticket,
  onClose,
  mode,
  userName,
  users,
}: {
  ticket: HelpdeskTicket | null;
  onClose: () => void;
  mode: "admin" | "self";
  userName: (id: string | null | undefined) => string;
  users: { value: string; label: string }[];
}) {
  const { can, user } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const [reply, setReply] = useState("");
  const [edit, setEdit] = useState<{ id: string; status: string; priority: string; assigned_to: string; resolution: string } | null>(null);

  const comment = useAction((v: { t: HelpdeskTicket; text: string }) => commentTicket(actor, v.t, v.text), { success: "Reply sent", onSuccess: () => setReply("") });
  const update = useAction((v: { t: HelpdeskTicket; patch: Partial<HelpdeskTicket> }) => updateTicket(actor, v.t, v.patch), { success: "Ticket updated" });

  const canManage = mode === "admin" && can("helpdesk", "edit");
  const form = ticket && (edit?.id === ticket.id ? edit : { id: ticket.id, status: ticket.status, priority: ticket.priority, assigned_to: ticket.assigned_to ?? "", resolution: ticket.resolution ?? "" });
  const dirty = !!ticket && !!form && (form.status !== ticket.status || form.priority !== ticket.priority || (form.assigned_to || null) !== ticket.assigned_to || (form.resolution || null) !== (ticket.resolution || null));
  const closedForReply = ticket?.status === "closed";

  return (
    <Sheet open={!!ticket} onOpenChange={(o) => !o && (onClose(), setEdit(null), setReply(""))}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        {ticket && form && (
          <>
            <SheetHeader className="border-b pb-4">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-brand-blue">{ticket.ticket_no}</span>
                <StatusBadge status={ticket.status} label={labelOf(TICKET_STATUSES, ticket.status)} />
                <StatusBadge status={ticket.priority} label={labelOf(PRIORITIES, ticket.priority)} dot={false} />
              </div>
              <SheetTitle className="text-lg">{ticket.subject}</SheetTitle>
              <SheetDescription>
                {labelOf(TICKET_CATEGORIES, ticket.category)} · raised {fmtDateTime(ticket.created_at)}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              {mode === "admin" && (
                <div className="rounded-lg border p-3">
                  <EmployeeCell id={ticket.employee_id} sub={`${L.emp(ticket.employee_id)?.employee_code ?? ""} · ${L.dept(L.emp(ticket.employee_id)?.department_id)}`} />
                </div>
              )}
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Description</p>
                <p className="text-sm whitespace-pre-wrap">{ticket.description || "—"}</p>
              </div>
              {ticket.resolution && mode === "self" && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-sm dark:border-emerald-500/20 dark:bg-emerald-500/5">
                  <p className="mb-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">Resolution</p>
                  {ticket.resolution}
                </div>
              )}

              {canManage && (
                <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
                  <p className="text-sm font-semibold">Manage ticket</p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Status</Label>
                      <SelectField value={form.status} onChange={(v) => setEdit({ ...form, status: v })} options={TICKET_STATUSES} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Priority</Label>
                      <SelectField value={form.priority} onChange={(v) => setEdit({ ...form, priority: v })} options={PRIORITIES} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Assigned to</Label>
                      <SelectField value={form.assigned_to} onChange={(v) => setEdit({ ...form, assigned_to: v })} options={users} noneLabel="Unassigned" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Resolution note</Label>
                    <Textarea rows={2} value={form.resolution} onChange={(e) => setEdit({ ...form, resolution: e.target.value })} placeholder="Shared with the employee when resolved" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={!dirty || update.isPending}
                      onClick={() =>
                        update
                          .mutateAsync({ t: ticket, patch: { status: form.status as HelpdeskTicket["status"], priority: form.priority as HelpdeskTicket["priority"], assigned_to: form.assigned_to || null, resolution: form.resolution || null } })
                          .then(() => setEdit(null))
                      }
                    >
                      {update.isPending && <Loader2 className="animate-spin" />} Save changes
                    </Button>
                    {!ticket.assigned_to && user && (
                      <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate({ t: ticket, patch: { assigned_to: user.id, status: ticket.status === "open" ? "in_progress" : ticket.status } })}>
                        Assign to me
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {mode === "admin" && !canManage && <InfoGrid cols={2} items={[{ label: "Assigned to", value: userName(ticket.assigned_to) }, { label: "Resolved", value: ticket.resolved_at ? fmtDateTime(ticket.resolved_at) : "—" }]} />}

              <div>
                <p className="mb-3 text-sm font-semibold">Conversation</p>
                <ol className="space-y-3">
                  {(ticket.comments ?? []).length === 0 && <li className="rounded-lg border border-dashed py-6 text-center text-xs text-muted-foreground">No replies yet</li>}
                  {(ticket.comments ?? []).map((c, i) => {
                    const mine = c.by === user?.id;
                    return (
                      <li key={i} className={cn("flex gap-2.5", mine && "flex-row-reverse")}>
                        <EmployeeAvatar name={c.by_name} size={28} />
                        <div className={cn("max-w-[85%] rounded-xl px-3 py-2 text-sm", mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                          <p className={cn("mb-0.5 text-[11px] font-medium", mine ? "text-primary-foreground/80" : "text-muted-foreground")}>
                            {c.by_name} · {timeAgo(c.at)}
                          </p>
                          <p className="whitespace-pre-wrap">{c.text}</p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                {!closedForReply ? (
                  <div className="mt-3 space-y-2">
                    <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply…" />
                    <div className="flex justify-between gap-2">
                      {mode === "self" && ticket.status === "resolved" ? (
                        <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate({ t: ticket, patch: { status: "closed" } })}>
                          <CheckCircle2 /> Close ticket
                        </Button>
                      ) : (
                        <span />
                      )}
                      <Button size="sm" disabled={!reply.trim() || comment.isPending} onClick={() => comment.mutate({ t: ticket, text: reply.trim() })}>
                        {comment.isPending ? <Loader2 className="animate-spin" /> : <Send />} Send reply
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-3 text-center text-xs text-muted-foreground">This ticket is closed.</p>
                )}
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
