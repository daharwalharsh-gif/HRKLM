import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  Building2, CalendarClock, CalendarDays, Copy, Database, Download, Fingerprint, GitBranch, Hash, Layers, Loader2, Megaphone, MoreHorizontal, Pencil, Pin,
  PinOff, Plane, Plus, RotateCcw, Save, Trash2, Upload, Wallet, Briefcase,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell, useFileUrl } from "@/components/common/employee";
import { Field, FileInput, FormDialog, SelectField, type FieldDef, type Values } from "@/components/common/form";
import { EmptyState, PageHeader, Section } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, dataMode, f, localDb } from "@/data";
import type { Company, CompanySettings, TableName } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ANNOUNCEMENT_PRIORITIES, DEFAULT_COMPANY_SETTINGS, DEFAULT_LEAVE_POLICY, HOLIDAY_TYPES, bonusRules, labelOf, leavePolicy, payrollMethod, sheetRules, WEEKDAYS } from "@/lib/constants";
import { BONUS_CLASS_LABEL, KLM_BONUS_RULES } from "@/lib/bonus";
import { KLM_SHEET_RULES } from "@/lib/salary-sheet";
import type { BonusClass, BonusRules, SalarySheetRules } from "@/data/types";
import { fmtDate, fmtDateTime, todayISO, weekday } from "@/lib/format";
import { cn } from "@/lib/utils";
import { publishAnnouncement } from "@/services/modules";

type Tab = { key: string; label: string; icon: ComponentType<{ className?: string }> };
const TABS: Tab[] = [
  { key: "company", label: "Company profile", icon: Building2 },
  { key: "branches", label: "Branches", icon: GitBranch },
  { key: "departments", label: "Departments", icon: Layers },
  { key: "designations", label: "Designations", icon: Briefcase },
  { key: "holidays", label: "Holidays", icon: CalendarDays },
  { key: "leave", label: "Leave types", icon: Plane },
  { key: "payroll", label: "Payroll & statutory", icon: Wallet },
  { key: "attendance", label: "Attendance policy", icon: Fingerprint },
  { key: "ids", label: "Employee ID format", icon: Hash },
  { key: "announcements", label: "Announcements", icon: Megaphone },
  { key: "data", label: "Data & backup", icon: Database },
];

/** Merge-safe company settings (keeps keys this page doesn't know about). */
function mergedSettings(c: Company | null): CompanySettings {
  const s = (c?.settings ?? {}) as Partial<CompanySettings>;
  return {
    ...DEFAULT_COMPANY_SETTINGS,
    ...s,
    attendance: { ...DEFAULT_COMPANY_SETTINGS.attendance, ...(s.attendance ?? {}) },
    payroll: { ...DEFAULT_COMPANY_SETTINGS.payroll, ...(s.payroll ?? {}) },
    leave_policy: leavePolicy(s),
  };
}

function useSaveCompany() {
  const { company, reload } = useAuth();
  return useAction(
    async (patch: Partial<Company>) => {
      if (!company) throw new Error("No company loaded");
      return db.update("companies", company.id, patch);
    },
    { success: "Settings saved", onSuccess: () => void reload() },
  );
}

/* ------------------------------------------------------------------ */
/* Generic CRUD section for organisation masters                       */
/* ------------------------------------------------------------------ */

interface CrudProps<T extends { id: string }> {
  table: TableName;
  title: string;
  description?: string;
  noun: string;
  rows: T[];
  loading: boolean;
  error: unknown;
  refetch: () => void;
  columns: Column<T>[];
  fields: FieldDef[];
  toInitial: (row: T | null) => Values;
  toPayload: (v: Values) => Record<string, unknown>;
  deleteGuard?: (row: T) => Promise<string | null> | string | null;
  module?: "settings";
  extraActions?: ReactNode;
  filters?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
}

function CrudSection<T extends { id: string }>(p: CrudProps<T>) {
  const { can } = useAuth();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<T | null>(null);
  const [open, setOpen] = useState(false);
  const save = useAction(
    async (v: Values) => {
      const payload = p.toPayload(v);
      if (editing) return db.update(p.table, editing.id, payload as never);
      return (await db.insert(p.table, [payload as never]))[0];
    },
    { success: () => `${p.noun} ${editing ? "updated" : "added"}` },
  );
  const remove = useAction(
    async (row: T) => {
      const reason = p.deleteGuard ? await p.deleteGuard(row) : null;
      if (reason) throw new Error(reason);
      await db.remove(p.table, row.id);
    },
    { success: `${p.noun} deleted` },
  );

  const cols: Column<T>[] = [
    ...p.columns,
    {
      key: "__actions",
      header: "",
      className: "w-10 text-right",
      cell: (row) =>
        (can("settings", "edit") || can("settings", "delete")) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Row actions">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {can("settings", "edit") && (
                <DropdownMenuItem
                  onClick={() => {
                    setEditing(row);
                    setOpen(true);
                  }}
                >
                  <Pencil /> Edit
                </DropdownMenuItem>
              )}
              {can("settings", "delete") && (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={async () => {
                    if (await confirm({ title: `Delete this ${p.noun.toLowerCase()}?`, description: "This cannot be undone.", destructive: true, confirmText: "Delete" })) remove.mutate(row);
                  }}
                >
                  <Trash2 /> Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ),
    },
  ];

  return (
    <Section
      title={p.title}
      description={p.description}
      actions={
        <>
          {p.extraActions}
          {can("settings", "add") && (
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus /> Add {p.noun.toLowerCase()}
            </Button>
          )}
        </>
      }
      contentClassName="p-0"
    >
      {p.filters && <div className="border-b p-4">{p.filters}</div>}
      <DataTable
        columns={cols}
        rows={p.rows}
        rowKey={(r) => r.id}
        loading={p.loading}
        error={p.error}
        onRetry={p.refetch}
        empty={{ title: `No ${p.noun.toLowerCase()}s yet`, icon: p.icon }}
        dense
      />
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={`${editing ? "Edit" : "Add"} ${p.noun.toLowerCase()}`}
        fields={p.fields}
        initial={p.toInitial(editing)}
        onSubmit={(v) => save.mutateAsync(v)}
      />
    </Section>
  );
}

const ActiveBadge = ({ on }: { on: boolean }) => <StatusBadge status={on ? "active" : "inactive"} label={on ? "Active" : "Inactive"} />;
const Count = ({ n }: { n: number }) => <span className="inline-flex min-w-7 justify-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular">{n}</span>;

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

function CompanyTab() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const [form, setForm] = useState<Partial<Company>>({});
  const [logo, setLogo] = useState<File | null>(null);
  const logoUrl = useFileUrl("avatars", form.logo_url);
  useEffect(() => setForm(company ?? {}), [company]);
  const editable = can("settings", "edit");
  const set = (k: keyof Company) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((s) => ({ ...s, [k]: e.target.value }));
  const fields: [keyof Company, string, string?][] = [
    ["name", "Company name"], ["legal_name", "Legal name"], ["email", "Email", "email"], ["phone", "Phone"], ["website", "Website"],
    ["gstin", "GSTIN"], ["pan", "PAN"], ["tan", "TAN"], ["city", "City"], ["state", "State"], ["country", "Country"], ["pincode", "PIN code"],
    ["currency", "Currency"], ["timezone", "Time zone"],
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name?.trim()) return toast.error("Company name is required");
    let logo_url = form.logo_url ?? null;
    if (logo && company) {
      logo_url = `${company.id}/company/${crypto.randomUUID()}-${logo.name.replace(/[^\w.-]+/g, "_")}`;
      await db.storage.upload("avatars", logo_url, logo).catch((err) => {
        toast.error(`Logo upload failed: ${err.message}`);
        logo_url = form.logo_url ?? null;
      });
    }
    const patch: Partial<Company> = { logo_url };
    for (const [k] of fields) (patch as Record<string, unknown>)[k] = (form[k] as string | null | undefined)?.toString().trim() || null;
    patch.address = form.address?.trim() || null;
    patch.currency = patch.currency || "INR";
    patch.timezone = patch.timezone || "Asia/Kolkata";
    await save.mutateAsync(patch).catch(() => undefined);
    setLogo(null);
  };

  return (
    <Section title="Company profile" description="Shown on payslips, letters and reports.">
      <form onSubmit={submit} className="space-y-6">
        <div className="flex items-center gap-4">
          <div className="flex size-16 items-center justify-center overflow-hidden rounded-xl border bg-muted">
            {logoUrl ? <img src={logoUrl} alt="Company logo" className="size-full object-contain" /> : <Building2 className="size-7 text-muted-foreground" />}
          </div>
          {editable && (
            <div className="w-64">
              <FileInput value={logo} onChange={(v) => setLogo(v as File | null)} accept="image/*" label="Upload logo" compact />
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {fields.map(([k, label, type]) => (
            <Field key={k} label={label} required={k === "name"} htmlFor={`co-${k}`}>
              <Input id={`co-${k}`} type={type ?? "text"} value={(form[k] as string | null | undefined) ?? ""} onChange={set(k)} disabled={!editable} />
            </Field>
          ))}
          <Field label="Registered address" className="sm:col-span-2 lg:col-span-3" htmlFor="co-address">
            <Textarea id="co-address" rows={2} value={form.address ?? ""} onChange={set("address")} disabled={!editable} />
          </Field>
        </div>
        {editable && (
          <div className="flex justify-end">
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save profile
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

function BranchesTab() {
  const q = useRows("branches", { order: [{ col: "name" }] });
  const L = useLookups();
  const count = (id: string) => L.directory.filter((e) => e.branch_id === id).length;
  type B = (typeof q.rows)[number];
  return (
    <CrudSection<B>
      table="branches"
      title="Branches & locations"
      noun="Branch"
      icon={GitBranch}
      rows={q.rows}
      loading={q.isLoading}
      error={q.error}
      refetch={() => void q.refetch()}
      columns={[
        { key: "name", header: "Branch", sort: (r) => r.name, cell: (r) => <span className="font-medium">{r.name}{r.is_head_office && <span className="ml-2 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold text-secondary-foreground uppercase">HQ</span>}</span> },
        { key: "code", header: "Code", cell: (r) => r.code ?? "—" },
        { key: "loc", header: "Location", cell: (r) => [r.city, r.state].filter(Boolean).join(", ") || "—" },
        { key: "emps", header: "Employees", sort: (r) => count(r.id), cell: (r) => <Count n={count(r.id)} /> },
        { key: "status", header: "Status", cell: (r) => <ActiveBadge on={r.is_active} /> },
      ]}
      fields={[
        { name: "name", label: "Branch name", type: "text", required: true },
        { name: "code", label: "Code", type: "text" },
        { name: "address", label: "Address", type: "textarea", span: 2 },
        { name: "city", label: "City", type: "text" },
        { name: "state", label: "State", type: "text" },
        { name: "is_head_office", label: "Head office", type: "switch" },
        { name: "is_active", label: "Active", type: "switch" },
      ]}
      toInitial={(r) => (r ? { ...r } : { is_active: true, is_head_office: false })}
      toPayload={(v) => ({ name: v.name, code: v.code, address: v.address, city: v.city, state: v.state, is_head_office: !!v.is_head_office, is_active: !!v.is_active })}
      deleteGuard={(r) => (count(r.id) ? `${count(r.id)} employee(s) are assigned to this branch. Reassign them or mark the branch inactive.` : null)}
    />
  );
}

function DepartmentsTab() {
  const q = useRows("departments", { order: [{ col: "name" }] });
  const L = useLookups();
  const count = (id: string) => L.directory.filter((e) => e.department_id === id).length;
  type D = (typeof q.rows)[number];
  return (
    <CrudSection<D>
      table="departments"
      title="Departments"
      noun="Department"
      icon={Layers}
      rows={q.rows}
      loading={q.isLoading}
      error={q.error}
      refetch={() => void q.refetch()}
      columns={[
        { key: "name", header: "Department", sort: (r) => r.name, cell: (r) => <div><p className="font-medium">{r.name}</p>{r.description && <p className="max-w-xs truncate text-xs text-muted-foreground">{r.description}</p>}</div> },
        { key: "code", header: "Code", cell: (r) => r.code ?? "—" },
        { key: "head", header: "Head", cell: (r) => (r.head_employee_id ? <EmployeeCell id={r.head_employee_id} size={28} /> : <span className="text-muted-foreground">—</span>) },
        { key: "emps", header: "Employees", sort: (r) => count(r.id), cell: (r) => <Count n={count(r.id)} /> },
        { key: "status", header: "Status", cell: (r) => <ActiveBadge on={r.is_active} /> },
      ]}
      fields={[
        { name: "name", label: "Department name", type: "text", required: true },
        { name: "code", label: "Code", type: "text" },
        { name: "head_employee_id", label: "Department head", type: "employee", span: 2 },
        { name: "description", label: "Description", type: "textarea", span: 2 },
        { name: "is_active", label: "Active", type: "switch" },
      ]}
      toInitial={(r) => (r ? { ...r } : { is_active: true })}
      toPayload={(v) => ({ name: v.name, code: v.code, head_employee_id: v.head_employee_id || null, description: v.description, is_active: !!v.is_active })}
      deleteGuard={(r) => (count(r.id) ? `${count(r.id)} employee(s) belong to this department. Move them first or mark it inactive.` : null)}
    />
  );
}

function DesignationsTab() {
  const q = useRows("designations", { order: [{ col: "level" }, { col: "name" }] });
  const L = useLookups();
  const count = (id: string) => L.directory.filter((e) => e.designation_id === id).length;
  type G = (typeof q.rows)[number];
  return (
    <CrudSection<G>
      table="designations"
      title="Designations"
      description="Level 1 is the most senior."
      noun="Designation"
      icon={Briefcase}
      rows={q.rows}
      loading={q.isLoading}
      error={q.error}
      refetch={() => void q.refetch()}
      columns={[
        { key: "name", header: "Designation", sort: (r) => r.name, cell: (r) => <span className="font-medium">{r.name}</span> },
        { key: "level", header: "Level", sort: (r) => r.level ?? 99, cell: (r) => r.level ?? "—" },
        { key: "dept", header: "Department", cell: (r) => (r.department_id ? L.dept(r.department_id) : <span className="text-muted-foreground">Any</span>) },
        { key: "emps", header: "Employees", sort: (r) => count(r.id), cell: (r) => <Count n={count(r.id)} /> },
        { key: "status", header: "Status", cell: (r) => <ActiveBadge on={r.is_active} /> },
      ]}
      fields={[
        { name: "name", label: "Designation", type: "text", required: true },
        { name: "level", label: "Level", type: "number", min: 1, max: 20 },
        { name: "department_id", label: "Department", type: "select", options: L.deptOptions, noneLabel: "Any department" },
        { name: "is_active", label: "Active", type: "switch" },
        { name: "description", label: "Description", type: "textarea", span: 2 },
      ]}
      toInitial={(r) => (r ? { ...r } : { is_active: true })}
      toPayload={(v) => ({ name: v.name, level: v.level, department_id: v.department_id || null, description: v.description, is_active: !!v.is_active })}
      deleteGuard={(r) => (count(r.id) ? `${count(r.id)} employee(s) hold this designation. Reassign them or mark it inactive.` : null)}
    />
  );
}

function HolidaysTab() {
  const thisYear = Number(todayISO().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const q = useRows("holidays", { filters: [f.gte("date", `${year}-01-01`), f.lte("date", `${year}-12-31`)], order: [{ col: "date" }] });
  const L = useLookups();
  const confirm = useConfirm();
  const { can } = useAuth();
  type H = (typeof q.rows)[number];
  const copy = useAction(
    async () => {
      const next = year + 1;
      const { rows: existing } = await db.list("holidays", { filters: [f.gte("date", `${next}-01-01`), f.lte("date", `${next}-12-31`)] });
      const have = new Set(existing.map((h) => h.name.toLowerCase()));
      const rows = q.rows
        .filter((h) => !have.has(h.name.toLowerCase()))
        .map((h) => {
          const md = h.date.slice(5);
          const date = md === "02-29" ? `${next}-02-28` : `${next}-${md}`;
          return { name: h.name, date, type: h.type, branch_id: h.branch_id, description: h.description };
        });
      if (!rows.length) throw new Error(`All ${year} holidays already exist in ${next}.`);
      await db.insert("holidays", rows);
      return rows.length;
    },
    { success: (n) => `${n} holiday(s) copied to ${year + 1}` },
  );
  return (
    <CrudSection<H>
      table="holidays"
      title={`Holiday calendar ${year}`}
      description={`${q.rows.length} holidays · used for attendance, leave day counts and payroll`}
      noun="Holiday"
      icon={CalendarDays}
      rows={q.rows}
      loading={q.isLoading}
      error={q.error}
      refetch={() => void q.refetch()}
      filters={
        <div className="flex flex-wrap items-center gap-2">
          {[thisYear - 1, thisYear, thisYear + 1].map((y) => (
            <Button key={y} size="sm" variant={y === year ? "default" : "outline"} onClick={() => setYear(y)}>
              {y}
            </Button>
          ))}
        </div>
      }
      extraActions={
        can("settings", "add") && (
          <Button
            size="sm"
            variant="outline"
            disabled={!q.rows.length || copy.isPending}
            onClick={async () => {
              if (await confirm({ title: `Copy ${year} holidays to ${year + 1}?`, description: "Dates are copied as-is. Festival dates (Holi, Diwali, Eid…) change every year – review them after copying.", confirmText: "Copy" }))
                copy.mutate();
            }}
          >
            <Copy /> Copy to {year + 1}
          </Button>
        )
      }
      columns={[
        { key: "date", header: "Date", sort: (r) => r.date, cell: (r) => <span className="tabular">{fmtDate(r.date)}</span> },
        { key: "day", header: "Day", cell: (r) => <span className="text-muted-foreground">{WEEKDAYS[weekday(r.date)]}</span> },
        { key: "name", header: "Holiday", sort: (r) => r.name, cell: (r) => <span className="font-medium">{r.name}</span> },
        { key: "type", header: "Type", cell: (r) => <StatusBadge status={r.type === "optional" ? "pending" : r.type === "national" ? "in_progress" : "holiday"} label={labelOf(HOLIDAY_TYPES, r.type)} dot={false} /> },
        { key: "branch", header: "Applies to", cell: (r) => (r.branch_id ? L.branch(r.branch_id) : "All branches") },
      ]}
      fields={[
        { name: "name", label: "Holiday name", type: "text", required: true },
        { name: "date", label: "Date", type: "date", required: true },
        { name: "type", label: "Type", type: "select", required: true, options: HOLIDAY_TYPES },
        { name: "branch_id", label: "Branch", type: "select", options: L.branchOptions, noneLabel: "All branches" },
        { name: "description", label: "Description", type: "textarea", span: 2 },
      ]}
      toInitial={(r) => (r ? { ...r } : { type: "festival", date: `${year}-01-01` })}
      toPayload={(v) => ({ name: v.name, date: v.date, type: v.type, branch_id: v.branch_id || null, description: v.description })}
    />
  );
}

/** EL register rules (Leave → EL Register / EL Encashment). Saved merge-safe into settings.leave_policy. */
function ElPolicySection() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const [p, setP] = useState(() => leavePolicy(company?.settings));
  useEffect(() => setP(leavePolicy(company?.settings)), [company]);
  const editable = can("settings", "edit");
  const set = (k: keyof typeof p, n: number) => setP((s) => ({ ...s, [k]: n }));
  const invalid = p.el_days_per_earned <= 0 || p.el_encash_divisor <= 0 || p.el_min_days < 0 || p.el_hold_limit < 0 || p.cl_per_year < 0;
  return (
    <Section
      title="Earned leave (EL) register"
      description={`EL earned = total worked days ÷ ${p.el_days_per_earned || "…"}, rounded (none below ${p.el_min_days} days). Opening EL above ${p.el_hold_limit} days is encashed at monthly gross × days ÷ ${p.el_encash_divisor || "…"}.`}
      actions={
        editable && (
          <>
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => setP({ ...DEFAULT_LEAVE_POLICY })}>
              <RotateCcw /> Defaults
            </Button>
            <Button size="sm" disabled={save.isPending || invalid} onClick={() => save.mutate({ settings: { ...mergedSettings(company), leave_policy: p } })}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <NumberField label="Worked days per EL day" value={p.el_days_per_earned} onChange={(n) => set("el_days_per_earned", n)} disabled={!editable} step={1} hint="1 EL for every N days worked" />
        <NumberField label="Minimum worked days" value={p.el_min_days} onChange={(n) => set("el_min_days", n)} disabled={!editable} step={1} hint="No EL below this in a year" />
        <NumberField label="EL hold limit" suffix="days" value={p.el_hold_limit} onChange={(n) => set("el_hold_limit", n)} disabled={!editable} step={0.5} hint="Excess opening EL is encashed" />
        <NumberField label="Encashment divisor" value={p.el_encash_divisor} onChange={(n) => set("el_encash_divisor", n)} disabled={!editable} step={1} hint="Gross ÷ N = one day's pay" />
        <NumberField label="CL per year" suffix="days" value={p.cl_per_year} onChange={(n) => set("cl_per_year", n)} disabled={!editable} step={0.5} hint="Casual leave quota" />
      </div>
      {invalid && <p className="mt-3 text-sm text-destructive">Days per EL and the divisor must be above 0; other values cannot be negative.</p>}
    </Section>
  );
}

function LeaveTypesTab() {
  const q = useRows("leave_types", { order: [{ col: "name" }] });
  type T = (typeof q.rows)[number];
  return (
    <CrudSection<T>
      table="leave_types"
      title="Leave types & policy"
      description="Annual quota is pro-rated for joiners. Paid types count as payable days in payroll."
      noun="Leave type"
      icon={Plane}
      rows={q.rows}
      loading={q.isLoading}
      error={q.error}
      refetch={() => void q.refetch()}
      columns={[
        {
          key: "name",
          header: "Leave type",
          sort: (r) => r.name,
          cell: (r) => (
            <span className="flex items-center gap-2 font-medium">
              <span className="size-2.5 rounded-full" style={{ background: r.color ?? "#64748b" }} />
              {r.name} <span className="text-xs font-normal text-muted-foreground">{r.code}</span>
            </span>
          ),
        },
        { key: "quota", header: "Annual quota", sort: (r) => r.annual_quota, cell: (r) => <span className="tabular">{r.annual_quota} days</span> },
        { key: "paid", header: "Paid", cell: (r) => (r.is_paid ? "Paid" : "Unpaid (LOP)") },
        { key: "cf", header: "Carry forward", cell: (r) => (r.carry_forward ? `Yes (max ${r.max_carry_forward ?? "∞"})` : "No") },
        { key: "gender", header: "Applies to", cell: (r) => (r.applicable_gender === "all" ? "Everyone" : r.applicable_gender === "female" ? "Women" : "Men") },
        { key: "status", header: "Status", cell: (r) => <ActiveBadge on={r.is_active} /> },
      ]}
      fields={[
        { name: "name", label: "Name", type: "text", required: true },
        { name: "code", label: "Code", type: "text", required: true, placeholder: "CL" },
        { name: "annual_quota", label: "Annual quota (days)", type: "number", required: true, min: 0, max: 366 },
        { name: "applicable_gender", label: "Applicable to", type: "select", required: true, options: [{ value: "all", label: "Everyone" }, { value: "female", label: "Women" }, { value: "male", label: "Men" }] },
        { name: "is_paid", label: "Paid leave", type: "switch" },
        { name: "requires_document", label: "Requires document", type: "switch" },
        { name: "carry_forward", label: "Carry forward unused", type: "switch" },
        { name: "max_carry_forward", label: "Max carry forward (days)", type: "number", min: 0, visible: (v) => !!v.carry_forward },
        { name: "color", label: "Colour", type: "color" },
        { name: "is_active", label: "Active", type: "switch" },
      ]}
      toInitial={(r) => (r ? { ...r } : { is_paid: true, is_active: true, applicable_gender: "all", annual_quota: 0, color: "#2563eb", carry_forward: false, requires_document: false })}
      toPayload={(v) => ({
        name: v.name,
        code: String(v.code).toUpperCase(),
        annual_quota: v.annual_quota ?? 0,
        applicable_gender: v.applicable_gender,
        is_paid: !!v.is_paid,
        requires_document: !!v.requires_document,
        carry_forward: !!v.carry_forward,
        max_carry_forward: v.carry_forward ? v.max_carry_forward ?? 0 : 0,
        color: v.color,
        is_active: !!v.is_active,
      })}
      deleteGuard={async (r) => {
        const { count } = await db.list("leave_requests", { filters: [f.eq("leave_type_id", r.id)], limit: 1 });
        return count ? `${count} leave request(s) use this type. Mark it inactive instead.` : null;
      }}
    />
  );
}

function NumberField({ label, value, onChange, suffix, disabled, step, hint }: { label: string; value: number; onChange: (n: number) => void; suffix?: string; disabled?: boolean; step?: number; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <div className="relative">
        <Input type="number" aria-label={label} step={step ?? "any"} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))} disabled={disabled} className={cn(suffix && "pr-10")} />
        {suffix && <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>}
      </div>
    </Field>
  );
}

function ToggleRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-4 rounded-lg border bg-muted/20 px-4 py-3">
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );
}

function PayrollTab() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const base = mergedSettings(company);
  const [p, setP] = useState(base.payroll);
  useEffect(() => setP(mergedSettings(company).payroll), [company]);
  const editable = can("settings", "edit");
  const set = <K extends keyof typeof p>(k: K, v: (typeof p)[K]) => setP((s) => ({ ...s, [k]: v }));
  const comps = useRows("salary_components", { order: [{ col: "type" }, { col: "name" }] });
  type C = (typeof comps.rows)[number];

  const sheet = payrollMethod(company?.settings) === "sheet";
  return (
    <div className="space-y-6">
      <SheetRulesSection />
      <BonusRulesSection />
      <Section
        title={sheet ? "Standard payroll rules (not in use)" : "Payroll & statutory rules"}
        description={sheet ? "Used only when the payroll method above is set to Standard." : "Applied when salary structures are calculated and payroll is processed."}
        actions={
          editable && (
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ settings: { ...mergedSettings(company), payroll: p } })}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
            </Button>
          )
        }
      >
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Salary proration" hint="How loss-of-pay days reduce monthly salary.">
              <SelectField
                value={p.proration}
                onChange={(v) => set("proration", v as typeof p.proration)}
                disabled={!editable}
                options={[
                  { value: "calendar_days", label: "Calendar days in month" },
                  { value: "fixed_26", label: "Fixed 26 days" },
                  { value: "fixed_30", label: "Fixed 30 days" },
                ]}
              />
            </Field>
            <NumberField label="Salary pay day" value={p.pay_day} onChange={(n) => set("pay_day", Math.min(28, Math.max(1, n)))} disabled={!editable} hint="Day of the following month" />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-3 rounded-xl border p-4">
              <ToggleRow label="Provident Fund (EPF)" checked={p.pf_enabled} onChange={(v) => set("pf_enabled", v)} disabled={!editable} />
              <NumberField label="Employee contribution" suffix="%" value={p.pf_employee_rate} onChange={(n) => set("pf_employee_rate", n)} disabled={!editable || !p.pf_enabled} />
              <NumberField label="Employer contribution" suffix="%" value={p.pf_employer_rate} onChange={(n) => set("pf_employer_rate", n)} disabled={!editable || !p.pf_enabled} />
              <NumberField label="PF wage ceiling (₹/month)" value={p.pf_wage_ceiling} onChange={(n) => set("pf_wage_ceiling", n)} disabled={!editable || !p.pf_enabled} hint="0 = no ceiling" />
            </div>
            <div className="space-y-3 rounded-xl border p-4">
              <ToggleRow label="ESI" checked={p.esi_enabled} onChange={(v) => set("esi_enabled", v)} disabled={!editable} />
              <NumberField label="Employee contribution" suffix="%" value={p.esi_employee_rate} onChange={(n) => set("esi_employee_rate", n)} disabled={!editable || !p.esi_enabled} />
              <NumberField label="Employer contribution" suffix="%" value={p.esi_employer_rate} onChange={(n) => set("esi_employer_rate", n)} disabled={!editable || !p.esi_enabled} />
              <NumberField label="Gross wage ceiling (₹/month)" value={p.esi_wage_ceiling} onChange={(n) => set("esi_wage_ceiling", n)} disabled={!editable || !p.esi_enabled} />
            </div>
            <div className="space-y-3 rounded-xl border p-4">
              <ToggleRow label="Professional Tax" hint="Not levied in Uttar Pradesh" checked={p.pt_enabled} onChange={(v) => set("pt_enabled", v)} disabled={!editable} />
              <NumberField label="Monthly PT amount (₹)" value={p.pt_amount} onChange={(n) => set("pt_amount", n)} disabled={!editable || !p.pt_enabled} />
              <NumberField label="Applies above gross (₹)" value={p.pt_threshold} onChange={(n) => set("pt_threshold", n)} disabled={!editable || !p.pt_enabled} />
            </div>
          </div>
        </div>
      </Section>

      <CrudSection<C>
        table="salary_components"
        title="Salary components"
        description="System components drive the salary structure. Active custom components apply to every payslip."
        noun="Component"
        icon={Wallet}
        rows={comps.rows}
        loading={comps.isLoading}
        error={comps.error}
        refetch={() => void comps.refetch()}
        columns={[
          { key: "name", header: "Component", sort: (r) => r.name, cell: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-muted-foreground">{r.code}{r.is_system && " · system"}{r.is_statutory && " · statutory"}</p></div> },
          { key: "type", header: "Type", cell: (r) => <StatusBadge status={r.type === "earning" ? "active" : "rejected"} label={r.type === "earning" ? "Earning" : "Deduction"} dot={false} /> },
          {
            key: "calc",
            header: "Calculation",
            cell: (r) =>
              r.is_system ? (
                <span className="text-xs text-muted-foreground">{r.is_statutory ? "Statutory rules above" : "From salary structure"}</span>
              ) : r.calculation === "fixed" ? (
                `₹${r.value.toLocaleString("en-IN")} fixed`
              ) : (
                `${r.value}% of ${r.calculation === "percent_of_basic" ? "basic" : "gross"}`
              ),
          },
          { key: "tax", header: "Taxable", cell: (r) => (r.taxable ? "Yes" : "No") },
          { key: "status", header: "Status", cell: (r) => <ActiveBadge on={r.is_active} /> },
        ]}
        fields={[
          { name: "name", label: "Name", type: "text", required: true },
          { name: "code", label: "Code", type: "text", required: true, placeholder: "ATTBONUS" },
          { name: "type", label: "Type", type: "select", required: true, options: [{ value: "earning", label: "Earning" }, { value: "deduction", label: "Deduction" }] },
          { name: "calculation", label: "Calculation", type: "select", required: true, options: [{ value: "fixed", label: "Fixed amount (₹)" }, { value: "percent_of_basic", label: "% of basic" }, { value: "percent_of_gross", label: "% of gross" }] },
          { name: "value", label: "Value", type: "number", required: true, min: 0 },
          { name: "taxable", label: "Taxable", type: "switch" },
          { name: "is_active", label: "Active", type: "switch" },
        ]}
        toInitial={(r) => (r ? { ...r } : { type: "earning", calculation: "fixed", value: 0, taxable: true, is_active: true })}
        toPayload={(v) => ({ name: v.name, code: String(v.code).toUpperCase().replace(/\s+/g, "_"), type: v.type, calculation: v.calculation, value: v.value ?? 0, taxable: !!v.taxable, is_active: !!v.is_active, is_system: false, is_statutory: false })}
        deleteGuard={(r) => (r.is_system ? "System components can't be deleted. Deactivate a custom component instead." : null)}
      />
      <p className="-mt-3 text-xs text-muted-foreground">Editing a system component changes its label only; its amount always comes from each employee's salary structure or the statutory rules.</p>
    </div>
  );
}

function AttendanceTab() {
  const { company, can } = useAuth();
  const L = useLookups();
  const save = useSaveCompany();
  const [s, setS] = useState(() => mergedSettings(company));
  useEffect(() => setS(mergedSettings(company)), [company]);
  const editable = can("settings", "edit");
  const a = s.attendance;
  const setA = <K extends keyof typeof a>(k: K, v: (typeof a)[K]) => setS((x) => ({ ...x, attendance: { ...x.attendance, [k]: v } }));
  const toggleOff = (d: number) => setS((x) => ({ ...x, weekly_offs: x.weekly_offs.includes(d) ? x.weekly_offs.filter((w) => w !== d) : [...x.weekly_offs, d].sort() }));

  return (
    <Section
      title="Attendance policy"
      description="Company defaults. A shift can override weekly offs and timings."
      actions={
        editable && (
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() => {
              if (a.half_day_hours >= a.full_day_hours) return toast.error("Half-day hours must be less than full-day hours");
              save.mutate({ settings: { ...mergedSettings(company), weekly_offs: s.weekly_offs, attendance: a } });
            }}
          >
            {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
          </Button>
        )
      }
    >
      <div className="space-y-6">
        <Field label="Weekly offs">
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((d, i) => {
              const on = s.weekly_offs.includes(i);
              return (
                <button
                  key={d}
                  type="button"
                  disabled={!editable}
                  aria-pressed={on}
                  onClick={() => toggleOff(i)}
                  className={cn("rounded-full border px-3.5 py-1.5 text-sm font-medium transition", on ? "border-brand-blue bg-brand-blue text-white" : "bg-card hover:bg-muted")}
                >
                  {d.slice(0, 3)}
                </button>
              );
            })}
          </div>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <NumberField label="Late-mark grace" suffix="min" value={a.grace_minutes} onChange={(n) => setA("grace_minutes", n)} disabled={!editable} />
          <NumberField label="Half-day minimum" suffix="hrs" value={a.half_day_hours} onChange={(n) => setA("half_day_hours", n)} disabled={!editable} />
          <NumberField label="Full-day minimum" suffix="hrs" value={a.full_day_hours} onChange={(n) => setA("full_day_hours", n)} disabled={!editable} />
          <NumberField
            label="Late marks for a ½-day cut"
            suffix="late"
            step={1}
            value={a.late_marks_per_half_day ?? 0}
            onChange={(n) => setA("late_marks_per_half_day", Math.max(0, Math.floor(n || 0)))}
            disabled={!editable}
            hint="Every N late marks in a month cut ½ day of pay (4: 4 late = ½ day, 8 = 1 day, 12 = 1½ …). 0 = off. Late = after the shift's start + grace."
          />
          <NumberField
            label="Minimum extra time per day"
            suffix="min"
            step={1}
            value={a.extra_work_min_minutes ?? 0}
            onChange={(n) => setA("extra_work_min_minutes", Math.max(0, Math.floor(n || 0)))}
            disabled={!editable}
            hint="Extra working (after the shift ends) shorter than this on a day is not counted. 0 = every minute counts."
          />
        </div>
        <Field label="No extra working for" hint="People with these designations get no extra working (time after the shift ends) in Payroll → Extra working.">
          <div className="flex flex-wrap gap-2">
            {L.desigOptions.map((d) => {
              const on = (a.no_extra_work_designations ?? []).includes(d.value);
              return (
                <button
                  key={d.value}
                  type="button"
                  disabled={!editable}
                  aria-pressed={on}
                  onClick={() => setA("no_extra_work_designations", on ? (a.no_extra_work_designations ?? []).filter((x) => x !== d.value) : [...(a.no_extra_work_designations ?? []), d.value])}
                  className={cn("rounded-full border px-3 py-1 text-xs font-medium transition", on ? "border-brand-blue bg-brand-blue text-white" : "bg-card hover:bg-muted")}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
        </Field>
        <div className="grid gap-3 lg:grid-cols-2">
          <ToggleRow label="Allow web check-in / check-out" hint="Employees mark attendance from the portal" checked={a.allow_web_checkin} onChange={(v) => setA("allow_web_checkin", v)} disabled={!editable} />
          <Field label="Past working days with no attendance record" hint="Used by monthly summaries and payroll.">
            <SelectField
              value={a.unmarked_as ?? "absent"}
              onChange={(v) => setA("unmarked_as", v as "absent" | "present")}
              disabled={!editable}
              options={[
                { value: "absent", label: "Treat as absent (loss of pay)" },
                { value: "present", label: "Treat as present" },
              ]}
            />
          </Field>
        </div>
      </div>
    </Section>
  );
}

function EmployeeIdTab() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const [prefix, setPrefix] = useState(company?.employee_code_prefix ?? "EMP-");
  const [padding, setPadding] = useState(company?.employee_code_padding ?? 4);
  const [next, setNext] = useState(company?.next_employee_number ?? 1);
  const L = useLookups();
  useEffect(() => {
    setPrefix(company?.employee_code_prefix ?? "EMP-");
    setPadding(company?.employee_code_padding ?? 4);
    setNext(company?.next_employee_number ?? 1);
  }, [company]);
  const editable = can("settings", "edit");
  const preview = (n: number) => `${prefix}${String(n).padStart(padding, "0")}`;
  const maxUsed = L.directory.reduce((m, e) => (e.employee_code.startsWith(prefix) ? Math.max(m, Number(/(\d+)$/.exec(e.employee_code)?.[1] ?? 0)) : m), 0);

  return (
    <Section
      title="Employee ID format"
      description="Every new employee receives the next ID automatically. Existing IDs never change."
      actions={
        editable && (
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() => {
              if (next <= maxUsed) return toast.error(`Next number must be greater than ${maxUsed} (highest ID already issued with this prefix).`);
              save.mutate({ employee_code_prefix: prefix, employee_code_padding: padding, next_employee_number: next });
            }}
          >
            {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
          </Button>
        )
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Prefix" htmlFor="id-prefix">
            <Input id="id-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase())} disabled={!editable} maxLength={10} />
          </Field>
          <NumberField label="Digits" value={padding} onChange={(n) => setPadding(Math.min(8, Math.max(1, Math.round(n))))} disabled={!editable} step={1} />
          <NumberField label="Next number" value={next} onChange={(n) => setNext(Math.max(1, Math.round(n)))} disabled={!editable} step={1} hint={maxUsed ? `Highest issued: ${preview(maxUsed)}` : undefined} />
        </div>
        <div className="bg-hero rounded-xl p-5 text-white">
          <p className="text-xs font-medium tracking-wide text-blue-100/80 uppercase">Next employee IDs</p>
          <p className="mt-2 font-mono text-3xl font-semibold tracking-tight">{preview(next)}</p>
          <p className="mt-1 font-mono text-sm text-blue-100/80">
            then {preview(next + 1)}, {preview(next + 2)}…
          </p>
        </div>
      </div>
    </Section>
  );
}

function AnnouncementsTab() {
  const actor = useActor();
  const { can } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("announcements", { order: [{ col: "is_pinned", asc: false }, { col: "published_at", asc: false }] });
  const [open, setOpen] = useState(false);
  const publish = useAction((v: Values) => publishAnnouncement(actor, { title: v.title, body: v.body, priority: v.priority, is_pinned: !!v.is_pinned, department_id: v.department_id || null, expires_at: v.expires_at || null }), {
    success: "Announcement published to all employees",
  });
  const pin = useAction(({ id, is_pinned }: { id: string; is_pinned: boolean }) => db.update("announcements", id, { is_pinned }), { success: (_r, a) => (a.is_pinned ? "Pinned" : "Unpinned") });
  const del = useAction((id: string) => db.remove("announcements", id), { success: "Announcement deleted" });
  const today = todayISO();

  return (
    <Section
      title="Announcements"
      description="Shown on every employee's dashboard; publishing also sends a notification."
      actions={
        can("settings", "add") && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Megaphone /> Publish
          </Button>
        )
      }
      contentClassName="p-0"
    >
      {q.isLoading ? (
        <div className="p-8 text-center text-sm text-muted-foreground">Loading…</div>
      ) : !q.rows.length ? (
        <EmptyState icon={Megaphone} title="No announcements yet" description="Share news, policy updates or events with everyone." />
      ) : (
        <ul className="divide-y">
          {q.rows.map((a) => {
            const expired = !!a.expires_at && a.expires_at < today;
            return (
              <li key={a.id} className={cn("flex gap-4 px-5 py-4", expired && "opacity-60")}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {a.is_pinned && <Pin className="size-3.5 text-brand-blue" />}
                    <p className="font-medium">{a.title}</p>
                    <StatusBadge status={a.priority} label={labelOf(ANNOUNCEMENT_PRIORITIES, a.priority)} dot={false} />
                    {a.department_id && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{L.dept(a.department_id)}</span>}
                    {expired && <span className="text-[11px] text-muted-foreground">Expired</span>}
                  </div>
                  <p className="mt-1 text-sm whitespace-pre-line text-muted-foreground">{a.body}</p>
                  <p className="mt-1.5 text-xs text-muted-foreground/80">
                    {fmtDateTime(a.published_at)}
                    {a.expires_at && ` · until ${fmtDate(a.expires_at)}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-start gap-1">
                  {can("settings", "edit") && (
                    <Button variant="ghost" size="icon-sm" onClick={() => pin.mutate({ id: a.id, is_pinned: !a.is_pinned })} aria-label={a.is_pinned ? "Unpin" : "Pin"} title={a.is_pinned ? "Unpin" : "Pin to top"}>
                      {a.is_pinned ? <PinOff /> : <Pin />}
                    </Button>
                  )}
                  {can("settings", "delete") && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive"
                      aria-label="Delete announcement"
                      onClick={async () => {
                        if (await confirm({ title: "Delete this announcement?", destructive: true, confirmText: "Delete" })) del.mutate(a.id);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Publish announcement"
        wide
        initial={{ priority: "normal", is_pinned: false }}
        fields={[
          { name: "title", label: "Title", type: "text", required: true, span: 2 },
          { name: "body", label: "Message", type: "textarea", required: true, span: 2 },
          { name: "priority", label: "Priority", type: "select", required: true, options: ANNOUNCEMENT_PRIORITIES },
          { name: "department_id", label: "Audience", type: "select", options: L.deptOptions, noneLabel: "Everyone" },
          { name: "expires_at", label: "Show until (optional)", type: "date" },
          { name: "is_pinned", label: "Pin to top", type: "switch" },
        ]}
        submitText="Publish"
        onSubmit={(v) => publish.mutateAsync(v)}
      />
    </Section>
  );
}

function DataTab() {
  const confirm = useConfirm();
  const local = localDb();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(null);
    }
  };

  if (dataMode === "api")
    return (
      <Section title="Data & backup" description="Connected to the company database (MySQL on Hostinger)">
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            Every record is stored in the MySQL database of your Hostinger plan, and uploaded documents on its disk. Access is checked on the server for every request
            using the roles and permissions above.
          </p>
          <p>
            Hostinger keeps automatic backups (hPanel → Files → Backups). Employee data can also be exported any time from Employee Management → Export Excel, and every
            report offers Excel/PDF export.
          </p>
        </div>
      </Section>
    );

  if (dataMode !== "local" || !local)
    return (
      <Section title="Data & backup" description="Connected to Supabase (PostgreSQL)">
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            All records are stored in your Supabase project with row-level security and company isolation. Use the Supabase dashboard for point-in-time recovery, scheduled backups
            (<span className="font-mono">Database → Backups</span>) and exports.
          </p>
          <p>Employee data can be exported any time from Employee Management → Export Excel, and every report offers Excel/PDF export.</p>
        </div>
      </Section>
    );

  const cards: { key: string; title: string; text: string; icon: ComponentType<{ className?: string }>; action: string; destructive?: boolean; onClick: () => void }[] = [
    {
      key: "backup",
      title: "Download backup",
      text: "Save every record in this browser to a JSON file.",
      icon: Download,
      action: "Download",
      onClick: () =>
        run("backup", async () => {
          const json = await local.exportBackup();
          const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = `hrms-backup-${todayISO()}.json`;
          a.click();
          URL.revokeObjectURL(url);
          toast.success("Backup downloaded");
          setBusy(null);
        }),
    },
    { key: "restore", title: "Restore backup", text: "Replace all data with a previously downloaded backup file.", icon: Upload, action: "Choose file", onClick: () => fileRef.current?.click() },
    {
      key: "reset",
      title: "Reset demo data",
      text: "Reload the sample company with employees, attendance, payroll and more.",
      icon: RotateCcw,
      action: "Reset",
      destructive: true,
      onClick: async () => {
        if (await confirm({ title: "Reset to demo data?", description: "Everything in this browser is replaced with the sample company. Download a backup first if you need it.", destructive: true, confirmText: "Reset" }))
          run("reset", async () => {
            await local.resetDemo(false);
            window.location.reload();
          });
      },
    },
    {
      key: "empty",
      title: "Start with an empty company",
      text: "Clear sample employees and keep the masters, roles and an admin login (admin@klm.demo / Demo@123) – then import your real employee master.",
      icon: CalendarClock,
      action: "Start fresh",
      destructive: true,
      onClick: async () => {
        if (await confirm({ title: "Start with an empty company?", description: "All sample employees and transactions are removed. Afterwards sign in with admin@klm.demo / Demo@123.", destructive: true, confirmText: "Start fresh" }))
          run("empty", async () => {
            await local.resetDemo(true);
            window.location.reload();
          });
      },
    },
  ];

  return (
    <Section title="Data & backup" description="Demo mode stores data in this browser (IndexedDB). Configure Supabase for production use.">
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (!(await confirm({ title: `Restore from ${file.name}?`, description: "All current data in this browser is replaced.", destructive: true, confirmText: "Restore" }))) return;
          run("restore", async () => {
            await local.importBackup(await file.text());
            window.location.reload();
          });
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        {cards.map((c) => (
          <div key={c.key} className="flex flex-col rounded-xl border p-5">
            <div className={cn("mb-3 flex size-10 items-center justify-center rounded-lg", c.destructive ? "bg-red-50 text-red-600 dark:bg-red-500/10" : "bg-secondary text-brand-blue")}>
              <c.icon className="size-5" />
            </div>
            <p className="font-medium">{c.title}</p>
            <p className="mt-1 flex-1 text-sm text-muted-foreground">{c.text}</p>
            <Button variant={c.destructive ? "destructive" : "outline"} className="mt-4 self-start" disabled={!!busy} onClick={c.onClick}>
              {busy === c.key && <Loader2 className="animate-spin" />} {c.action}
            </Button>
          </div>
        ))}
      </div>
    </Section>
  );
}

export function SettingsPage() {
  const [tab, setTab] = useState(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") : null) ?? "company");
  const current = useMemo(() => TABS.find((t) => t.key === tab) ?? TABS[0], [tab]);
  const body: Record<string, ReactNode> = {
    company: <CompanyTab />,
    branches: <BranchesTab />,
    departments: <DepartmentsTab />,
    designations: <DesignationsTab />,
    holidays: <HolidaysTab />,
    leave: (
      <div className="space-y-6">
        <ElPolicySection />
        <LeaveTypesTab />
      </div>
    ),
    payroll: <PayrollTab />,
    attendance: <AttendanceTab />,
    ids: <EmployeeIdTab />,
    announcements: <AnnouncementsTab />,
    data: <DataTab />,
  };
  return (
    <div>
      <PageHeader title="Company Settings" description="Organisation masters, policies and statutory rules used by every module." icon={Building2} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[230px_minmax(0,1fr)]">
        <nav className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:sticky lg:top-20 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium whitespace-nowrap text-muted-foreground transition hover:bg-muted hover:text-foreground",
                current.key === t.key && "bg-secondary text-secondary-foreground ring-1 ring-brand-blue/20",
              )}
            >
              <t.icon className="size-4" /> {t.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">{body[current.key]}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Salary sheet and bonus rules                                        */
/* ------------------------------------------------------------------ */

const MONTH_OPTIONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => ({ value: String(i + 1), label: m }));

function SheetRulesSection() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const editable = can("settings", "edit");
  const [method, setMethod] = useState(payrollMethod(company?.settings));
  const [r, setR] = useState<SalarySheetRules>(sheetRules(company?.settings));
  const [depts, setDepts] = useState(r.nearest_rounding_departments.join(", "));
  useEffect(() => {
    const next = sheetRules(company?.settings);
    setMethod(payrollMethod(company?.settings));
    setR(next);
    setDepts(next.nearest_rounding_departments.join(", "));
  }, [company]);
  const set = <K extends keyof SalarySheetRules>(k: K, v: SalarySheetRules[K]) => setR((x) => ({ ...x, [k]: v }));
  const submit = () => {
    const base = mergedSettings(company);
    const sheet: SalarySheetRules = { ...r, nearest_rounding_departments: depts.split(",").map((d) => d.trim()).filter(Boolean) };
    save.mutate({ settings: { ...base, payroll: { ...base.payroll, method, sheet } } });
  };
  return (
    <Section
      title="Salary sheet rules"
      description="How the monthly salary sheet works out each employee's pay. The defaults are the company's salary sheet."
      actions={
        editable && (
          <>
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => { setR(KLM_SHEET_RULES); setDepts(KLM_SHEET_RULES.nearest_rounding_departments.join(", ")); }}>
              <RotateCcw /> Sheet defaults
            </Button>
            <Button size="sm" disabled={save.isPending} onClick={submit}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Payroll method" hint="Salary sheet = the company's sheet formulas.">
            <SelectField value={method} onChange={(v) => setMethod((v || "sheet") as typeof method)} disabled={!editable} options={[{ value: "sheet", label: "Company salary sheet" }, { value: "standard", label: "Standard (CTC components)" }]} />
          </Field>
          <Field label="Divide monthly rates by" hint="November 2026: 30 days − 5 Sundays = 25.">
            <SelectField
              value={r.divisor === "working_days" ? "working_days" : String(r.divisor)}
              onChange={(v) => set("divisor", v === "working_days" || !v ? "working_days" : Number(v))}
              disabled={!editable || method !== "sheet"}
              options={[{ value: "working_days", label: "Days in month − weekly offs" }, { value: "26", label: "Fixed 26 days" }, { value: "30", label: "Fixed 30 days" }]}
            />
          </Field>
          <Field label="Round to nearest rupee for" hint="Comma-separated departments; all others are rounded up.">
            <Input value={depts} onChange={(e) => setDepts(e.target.value)} disabled={!editable || method !== "sheet"} />
          </Field>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
            <p className="text-sm font-medium sm:col-span-2">Provident Fund (EPF)</p>
            <NumberField label="Employee EPF" suffix="%" value={r.pf_rate} onChange={(n) => set("pf_rate", n)} disabled={!editable || method !== "sheet"} />
            <NumberField label="Employer EPF" suffix="%" value={r.employer_pf_rate} onChange={(n) => set("employer_pf_rate", n)} disabled={!editable || method !== "sheet"} />
            <NumberField label="PF salary cap (₹)" value={r.pf_wage_cap} onChange={(n) => set("pf_wage_cap", n)} disabled={!editable || method !== "sheet"} hint="Earned Basic + VDA above this is capped" />
            <div className="flex items-end">
              <ToggleRow label="Needs a 12-digit UAN" checked={r.pf_needs_uan} onChange={(v) => set("pf_needs_uan", v)} disabled={!editable || method !== "sheet"} />
            </div>
          </div>
          <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
            <p className="text-sm font-medium sm:col-span-2">ESI</p>
            <NumberField label="Employee ESI" suffix="%" step={0.01} value={r.esi_rate} onChange={(n) => set("esi_rate", n)} disabled={!editable || method !== "sheet"} />
            <NumberField label="Employer ESI" suffix="%" step={0.01} value={r.employer_esi_rate} onChange={(n) => set("employer_esi_rate", n)} disabled={!editable || method !== "sheet"} />
            <NumberField label="No ESI above (₹)" value={r.esi_wage_limit} onChange={(n) => set("esi_wage_limit", n)} disabled={!editable || method !== "sheet"} hint="Earned Basic + VDA" />
          </div>
        </div>
      </div>
    </Section>
  );
}

function BonusRulesSection() {
  const { company, can } = useAuth();
  const save = useSaveCompany();
  const editable = can("settings", "edit");
  const [b, setB] = useState<BonusRules>(bonusRules(company?.settings));
  const [divs, setDivs] = useState("");
  const toText = (d: Record<string, number>) => Object.entries(d).sort(([a], [c]) => a.localeCompare(c)).map(([k, v]) => `${k} = ${v}`).join("\n");
  useEffect(() => {
    const next = bonusRules(company?.settings);
    setB(next);
    setDivs(toText(next.divisors));
  }, [company]);
  const parsedDivs = useMemo(() => {
    const out: Record<string, number> = {};
    const bad: string[] = [];
    for (const line of divs.split(/\n/).map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^(\d{4})-(\d{2})\s*[=:]\s*(\d{1,2})$/);
      if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31) out[`${m[1]}-${m[2]}`] = Number(m[3]);
      else bad.push(line);
    }
    return { out, bad };
  }, [divs]);
  const rate = (k: "first_rates" | "revised_rates", c: BonusClass, n: number) => setB((x) => ({ ...x, [k]: { ...x[k], [c]: n } }));
  const submit = () => {
    const base = mergedSettings(company);
    save.mutate({ settings: { ...base, bonus: { ...b, divisors: parsedDivs.out } } });
  };
  const classes = Object.keys(BONUS_CLASS_LABEL) as BonusClass[];
  return (
    <Section
      title="Bonus rules"
      description="Used by the Bonus page. The defaults are the company's bonus sheet 2026-27."
      actions={
        editable && (
          <>
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => { setB(KLM_BONUS_RULES); setDivs(""); }}>
              <RotateCcw /> Sheet defaults
            </Button>
            <Button size="sm" disabled={save.isPending || parsedDivs.bad.length > 0} onClick={submit}>
              {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="Bonus" suffix="%" step={0.01} value={b.percent} onChange={(n) => setB((x) => ({ ...x, percent: n }))} disabled={!editable} hint="Of the year's bonus salary, rounded up" />
            <Field label="2nd (revised) wages from" hint="Earlier months of the year use the 1st wages.">
              <SelectField value={String(b.revised_from_month)} onChange={(v) => setB((x) => ({ ...x, revised_from_month: Number(v) || 10 }))} disabled={!editable} options={MONTH_OPTIONS} />
            </Field>
          </div>
          <div className="overflow-hidden rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr><th className="px-3 py-2 text-left font-medium">Class</th><th className="px-3 py-2 text-left font-medium">1st wages (₹/month)</th><th className="px-3 py-2 text-left font-medium">2nd wages (₹/month)</th></tr>
              </thead>
              <tbody className="divide-y">
                {classes.map((c) => (
                  <tr key={c}>
                    <td className="px-3 py-1.5 font-medium">{BONUS_CLASS_LABEL[c]}</td>
                    <td className="px-3 py-1.5"><Input type="number" aria-label={`1st wages ${BONUS_CLASS_LABEL[c]}`} value={b.first_rates[c]} onChange={(e) => rate("first_rates", c, Number(e.target.value) || 0)} disabled={!editable} /></td>
                    <td className="px-3 py-1.5"><Input type="number" aria-label={`2nd wages ${BONUS_CLASS_LABEL[c]}`} value={b.revised_rates[c]} onChange={(e) => rate("revised_rates", c, Number(e.target.value) || 0)} disabled={!editable} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Field label="Days in month set by hand" hint={parsedDivs.bad.length ? `Not understood: ${parsedDivs.bad.join(", ")}` : "One per line, e.g. 2027-01 = 27. Other months: days in the month − Sundays."} error={parsedDivs.bad.length ? "Use the form YYYY-MM = days" : null}>
          <Textarea rows={6} value={divs} onChange={(e) => setDivs(e.target.value)} disabled={!editable} placeholder="2027-01 = 27" className="font-mono text-sm" />
        </Field>
      </div>
    </Section>
  );
}
