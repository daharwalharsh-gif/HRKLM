import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Ban, CalendarCheck2, Eye, FileSpreadsheet, FileText, Filter, FolderOpen, MoreHorizontal, Pencil, Plane, RefreshCcw, Trash2, Upload, UserCog, UserPlus, Users,
  Wallet, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { FormDialog, SearchInput, SelectField } from "@/components/common/form";
import { PageHeader } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f, type Filter as DbFilter } from "@/data";
import type { Employee } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useList } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, EMPLOYEE_STATUSES, EMPLOYMENT_TYPES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtMoney, tenure } from "@/lib/format";
import { exportTablePdf } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { bulkUpdate, changeStatus, deleteEmployee } from "@/services/employees";
import { ImportEmployeesDialog } from "./import-dialog";

type Filters = { q: string; dept: string; branch: string; desig: string; status: string; type: string; from: string; to: string };
const EMPTY: Filters = { q: "", dept: "", branch: "", desig: "", status: "", type: "", from: "", to: "" };

function toDbFilters(fl: Filters): DbFilter[] {
  const out: DbFilter[] = [];
  if (fl.dept) out.push(f.eq("department_id", fl.dept));
  if (fl.branch) out.push(f.eq("branch_id", fl.branch));
  if (fl.desig) out.push(f.eq("designation_id", fl.desig));
  // "current" / "exited" are filter groups; anything else is an exact status.
  if (fl.status === "current") out.push(f.in("status", [...ACTIVE_STATUSES]));
  else if (fl.status === "exited") out.push(f.in("status", ["inactive", "resigned", "terminated", "absconding"]));
  else if (fl.status) out.push(f.eq("status", fl.status));
  if (fl.type) out.push(f.eq("employment_type", fl.type));
  if (fl.from) out.push(f.gte("date_of_joining", fl.from));
  if (fl.to) out.push(f.lte("date_of_joining", fl.to));
  return out;
}
const SEARCH_COLS = ["full_name", "employee_code", "mobile", "work_email", "personal_email", "sub_department"];

export function EmployeeListPage() {
  const { can, canSeeSalary, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [params] = useSearchParams();
  const [fl, setFl] = useState<Filters>({ ...EMPTY, status: params.get("status") ?? "" });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<{ col: string; asc: boolean }>({ col: "employee_code", asc: true });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showFilters, setShowFilters] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [bulk, setBulk] = useState<null | "status" | "department" | "shift" | "manager" | "branch">(null);
  const [statusFor, setStatusFor] = useState<Employee | null>(null);

  const set = (k: keyof Filters, v: string) => {
    setFl((s) => ({ ...s, [k]: v }));
    setPage(0);
  };
  const filters = useMemo(() => toDbFilters(fl), [fl]);
  const list = useList("employees", { filters, search: fl.q ? { columns: SEARCH_COLS, term: fl.q } : undefined, order: [sort], range: [page * pageSize, page * pageSize + pageSize - 1] });
  const salaries = useQuery({
    queryKey: ["salary_structures", "current-map"],
    queryFn: () => db.list("salary_structures", { filters: [f.eq("is_current", true)] }),
    enabled: canSeeSalary,
  });
  const salaryOf = useMemo(() => new Map((salaries.data?.rows ?? []).map((s) => [s.employee_id, s])), [salaries.data]);

  const counts = useMemo(() => {
    const c = { total: L.directory.length, active: 0, probation: 0, on_notice: 0, exited: 0 };
    for (const e of L.directory) {
      if (e.status === "active") c.active++;
      else if (e.status === "probation") c.probation++;
      else if (e.status === "on_notice") c.on_notice++;
      else c.exited++;
    }
    return c;
  }, [L.directory]);

  const del = useAction((e: Employee) => deleteEmployee(e.id), { success: "Employee deleted" });
  const statusAct = useAction((v: { e: Employee; status: Employee["status"]; reason: string | null }) => changeStatus(actor, v.e, v.status, v.reason), { success: "Status updated" });
  const bulkAct = useAction((patch: Partial<Employee>) => bulkUpdate([...selected], patch), {
    success: (n) => `${n} employee(s) updated`,
    onSuccess: () => setSelected(new Set()),
  });

  const activeFilters = Object.entries(fl).filter(([k, v]) => k !== "q" && v).length;

  const fetchAll = async (onlySelected = false) => {
    const { rows } = await db.list("employees", {
      filters: onlySelected ? [f.in("id", [...selected])] : filters,
      search: !onlySelected && fl.q ? { columns: SEARCH_COLS, term: fl.q } : undefined,
      order: [sort],
    });
    return rows;
  };
  const exportRows = (rows: Employee[]) =>
    rows.map((e) => ({
      "Employee ID": e.employee_code,
      Name: e.full_name,
      "Father / Husband": e.father_name ?? "",
      Gender: labelOf([], e.gender),
      DOB: e.date_of_birth ?? "",
      Mobile: e.mobile ?? "",
      "Work email": e.work_email ?? "",
      Department: L.dept(e.department_id),
      "Sub department": e.sub_department ?? "",
      Designation: L.desig(e.designation_id),
      Branch: L.branch(e.branch_id),
      "Reporting manager": L.empName(e.reporting_manager_id),
      "Date of joining": e.date_of_joining,
      Tenure: tenure(e.date_of_joining, e.date_of_exit),
      "Employment type": labelOf(EMPLOYMENT_TYPES, e.employment_type),
      Status: labelOf(EMPLOYEE_STATUSES, e.status),
      "Salary type": e.salary_type,
      Shift: L.shift(e.shift_id)?.name ?? "",
      ...(canSeeSalary ? { "Monthly gross": salaryOf.get(e.id)?.gross_monthly ?? "", "Net salary": salaryOf.get(e.id)?.net_monthly ?? "", "CTC (annual)": salaryOf.get(e.id)?.ctc_annual ?? "" } : {}),
      "Date of exit": e.date_of_exit ?? "",
    }));

  const columns: Column<Employee>[] = [
    {
      key: "emp",
      header: "Employee",
      cell: (e) => (
        <div className="flex min-w-[200px] items-center gap-3">
          <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={38} />
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{e.full_name}</p>
            <p className="font-mono text-xs text-muted-foreground">{e.employee_code}</p>
          </div>
        </div>
      ),
    },
    { key: "dept", header: "Department", cell: (e) => <div><p>{L.dept(e.department_id)}</p>{e.sub_department && <p className="text-xs text-muted-foreground">{e.sub_department}</p>}</div> },
    { key: "desig", header: "Designation", cell: (e) => L.desig(e.designation_id) },
    { key: "doj", header: "Joining date", cell: (e) => <div className="whitespace-nowrap"><p>{fmtDate(e.date_of_joining)}</p><p className="text-xs text-muted-foreground">{tenure(e.date_of_joining, e.date_of_exit)}</p></div> },
    { key: "mgr", header: "Reporting manager", cell: (e) => <span className="whitespace-nowrap">{L.empName(e.reporting_manager_id)}</span> },
    { key: "phone", header: "Phone", cell: (e) => <span className="whitespace-nowrap tabular">{e.mobile ?? "—"}</span> },
    { key: "type", header: "Type", cell: (e) => <span className="whitespace-nowrap">{labelOf(EMPLOYMENT_TYPES, e.employment_type)}</span> },
    { key: "status", header: "Status", cell: (e) => <StatusBadge status={e.status} label={labelOf(EMPLOYEE_STATUSES, e.status)} /> },
    {
      key: "salary",
      header: "Monthly salary",
      hidden: !canSeeSalary,
      cell: (e) => {
        const s = salaryOf.get(e.id);
        return s ? <span className="font-medium whitespace-nowrap tabular">{fmtMoney(s.gross_monthly)}</span> : <span className="text-xs text-muted-foreground">Not set</span>;
      },
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "text-right",
      cell: (e) => (
        <div onClick={(ev) => ev.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${e.full_name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel className="text-xs text-muted-foreground">{e.employee_code}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => nav(`/employees/${e.id}`)}><Eye /> View profile</DropdownMenuItem>
              {can("employees", "edit") && <DropdownMenuItem onClick={() => nav(`/employees/${e.id}/edit`)}><Pencil /> Edit employee</DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => nav(`/employees/${e.id}?tab=documents`)}><FolderOpen /> View documents</DropdownMenuItem>
              <DropdownMenuItem onClick={() => nav(`/employees/${e.id}?tab=attendance`)}><CalendarCheck2 /> View attendance</DropdownMenuItem>
              <DropdownMenuItem onClick={() => nav(`/employees/${e.id}?tab=leave`)}><Plane /> View leave history</DropdownMenuItem>
              {canSeeSalary && <DropdownMenuItem onClick={() => nav(`/employees/${e.id}?tab=payroll`)}><Wallet /> View salary history</DropdownMenuItem>}
              {can("employees", "edit") && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setStatusFor(e)}><RefreshCcw /> Change status</DropdownMenuItem>
                  {!["inactive", "resigned", "terminated", "absconding"].includes(e.status) && (
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={async () => {
                        const reason = await confirm({ title: `Deactivate ${e.full_name}?`, description: "The employee becomes inactive, is excluded from attendance & payroll, and their login is disabled.", confirmText: "Deactivate", destructive: true, withInput: { label: "Reason", required: true } });
                        if (typeof reason === "string") statusAct.mutate({ e, status: "inactive", reason });
                      }}
                    >
                      <Ban /> Deactivate employee
                    </DropdownMenuItem>
                  )}
                </>
              )}
              {can("employees", "delete") && (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={async () => {
                    if (await confirm({ title: `Permanently delete ${e.full_name}?`, description: "All linked attendance, leave, payroll, documents and history will be deleted. Prefer Deactivate for employees who have left. Employees with locked payroll attendance cannot be deleted.", confirmText: "Delete permanently", destructive: true }))
                      del.mutate(e);
                  }}
                >
                  <Trash2 /> Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        icon={Users}
        title="Employee Management"
        description="The central employee master — every module is linked to each employee's ID."
        actions={
          <>
            {can("employees", "add") && (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Upload /> Import Excel
              </Button>
            )}
            {can("employees", "export") && (
              <ExportMenu
                entity="employees"
                onExcel={async () => exportExcel(`employees-${new Date().toISOString().slice(0, 10)}`, [{ name: "Employees", rows: exportRows(await fetchAll()) }])}
                onPdf={async () => {
                  const rows = await fetchAll();
                  exportTablePdf({
                    filename: "employees",
                    title: "EMPLOYEE LIST",
                    subtitle: `${rows.length} employees`,
                    company,
                    landscape: true,
                    columns: ["ID", "Name", "Department", "Designation", "Joining", "Manager", "Phone", "Type", "Status", ...(canSeeSalary ? ["Gross"] : [])],
                    rows: rows.map((e) => [e.employee_code, e.full_name, L.dept(e.department_id), L.desig(e.designation_id), fmtDate(e.date_of_joining), L.empName(e.reporting_manager_id), e.mobile ?? "", labelOf(EMPLOYMENT_TYPES, e.employment_type), labelOf(EMPLOYEE_STATUSES, e.status), ...(canSeeSalary ? [String(salaryOf.get(e.id)?.gross_monthly ?? "")] : [])]),
                  });
                }}
              />
            )}
            {can("employees", "add") && (
              <Button onClick={() => nav("/employees/new")} className="bg-gradient-to-r from-[#172554] to-[#2563eb] text-white shadow-lg shadow-blue-900/25 hover:opacity-95">
                <UserPlus /> Add New Employee
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "All employees", value: counts.total, status: "" },
          { label: "Active", value: counts.active, status: "active" },
          { label: "Probation", value: counts.probation, status: "probation" },
          { label: "On notice", value: counts.on_notice, status: "on_notice" },
          { label: "Inactive / exited", value: counts.exited, status: "exited" },
        ].map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={() => set("status", fl.status === c.status ? "" : c.status)}
            className={cn("rounded-xl border bg-card px-4 py-3 text-left shadow-xs transition hover:border-brand-blue", fl.status === c.status && c.status && "border-brand-blue ring-2 ring-brand-blue/15")}
          >
            <p className="text-xs font-medium text-muted-foreground">{c.label}</p>
            <p className="text-xl font-semibold tabular">{c.value}</p>
          </button>
        ))}
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        <div className="space-y-3 border-b p-4">
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <SearchInput value={fl.q} onChange={(v) => set("q", v)} placeholder="Search by name, employee ID, phone or email…" className="md:max-w-sm md:flex-1" />
            <div className="grid flex-1 grid-cols-2 gap-2 md:flex md:flex-none">
              <SelectField value={fl.dept} onChange={(v) => set("dept", v)} options={L.deptOptions} allLabel="All departments" className="md:w-44" />
              <SelectField value={fl.status} onChange={(v) => set("status", v)} options={[{ value: "current", label: "Currently employed" }, { value: "exited", label: "Inactive / exited" }, ...EMPLOYEE_STATUSES]} allLabel="All statuses" className="md:w-44" />
            </div>
            <Button variant="outline" onClick={() => setShowFilters(!showFilters)} className="md:ml-auto">
              <Filter /> More filters {activeFilters > 0 && <span className="rounded-full bg-brand-blue px-1.5 text-[10px] text-white">{activeFilters}</span>}
            </Button>
            {(activeFilters > 0 || fl.q) && (
              <Button variant="ghost" onClick={() => { setFl(EMPTY); setPage(0); }}>
                <X /> Reset
              </Button>
            )}
          </div>
          {showFilters && (
            <div className="grid grid-cols-1 gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-2 lg:grid-cols-5">
              <SelectField value={fl.branch} onChange={(v) => set("branch", v)} options={L.branchOptions} allLabel="All branches" />
              <SelectField value={fl.desig} onChange={(v) => set("desig", v)} options={L.desigOptions} allLabel="All designations" />
              <SelectField value={fl.type} onChange={(v) => set("type", v)} options={EMPLOYMENT_TYPES} allLabel="All employment types" />
              <div className="flex items-center gap-2">
                <span className="text-xs whitespace-nowrap text-muted-foreground">Joined from</span>
                <Input type="date" value={fl.from} onChange={(e) => set("from", e.target.value)} />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="date" value={fl.to} onChange={(e) => set("to", e.target.value)} />
              </div>
            </div>
          )}
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm">
              <span className="font-medium">{selected.size} selected</span>
              {can("employees", "edit") && (
                <>
                  <Button size="sm" variant="outline" onClick={() => setBulk("status")}>Change status</Button>
                  <Button size="sm" variant="outline" onClick={() => setBulk("department")}>Assign department</Button>
                  <Button size="sm" variant="outline" onClick={() => setBulk("branch")}>Assign branch</Button>
                  <Button size="sm" variant="outline" onClick={() => setBulk("shift")}>Assign shift</Button>
                  <Button size="sm" variant="outline" onClick={() => setBulk("manager")}><UserCog /> Assign manager</Button>
                </>
              )}
              {can("employees", "export") && (
                <Button size="sm" variant="outline" onClick={async () => exportExcel("employees-selected", [{ name: "Employees", rows: exportRows(await fetchAll(true)) }])}>
                  <FileSpreadsheet /> Export selected
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            </div>
          )}
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.rows ?? []}
          rowKey={(e) => e.id}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          onRowClick={(e) => nav(`/employees/${e.id}`)}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          server={{ page, pageSize, total: list.data?.count ?? 0, onPage: setPage, onPageSize: (n) => { setPageSize(n); setPage(0); } }}
          empty={{
            title: fl.q || activeFilters ? "No employees match these filters" : "No employees yet",
            description: fl.q || activeFilters ? "Try a different search or reset the filters." : "Add your first employee or import your employee master from Excel.",
            icon: Users,
            action: can("employees", "add") && !fl.q && !activeFilters ? (
              <div className="flex gap-2">
                <Button onClick={() => nav("/employees/new")}><UserPlus /> Add employee</Button>
                <Button variant="outline" onClick={() => setImportOpen(true)}><Upload /> Import Excel</Button>
              </div>
            ) : undefined,
          }}
        />
        <div className="flex items-center justify-between border-t px-4 py-2 text-xs text-muted-foreground">
          <span>
            Sort by{" "}
            <select className="rounded border bg-background px-1 py-0.5" value={`${sort.col}:${sort.asc}`} onChange={(e) => { const [col, asc] = e.target.value.split(":"); setSort({ col, asc: asc === "true" }); }}>
              <option value="employee_code:true">Employee ID</option>
              <option value="full_name:true">Name A–Z</option>
              <option value="date_of_joining:false">Newest joiners</option>
              <option value="date_of_joining:true">Oldest joiners</option>
            </select>
          </span>
          <Link to="/reports" className="hover:text-foreground"><FileText className="mr-1 inline size-3" />Headcount reports</Link>
        </div>
      </Card>

      <ImportEmployeesDialog open={importOpen} onOpenChange={setImportOpen} />

      <FormDialog
        open={!!statusFor}
        onOpenChange={(o) => !o && setStatusFor(null)}
        title={`Change status · ${statusFor?.full_name ?? ""}`}
        description="Leaving statuses set the exit date and disable the employee's login."
        initial={{ status: statusFor?.status, reason: "" }}
        fields={[
          { name: "status", label: "New status", type: "select", options: EMPLOYEE_STATUSES, required: true, span: 2 },
          { name: "reason", label: "Reason / remarks", type: "textarea", span: 2 },
        ]}
        onSubmit={(v) => statusAct.mutateAsync({ e: statusFor!, status: v.status, reason: v.reason })}
      />

      <FormDialog
        open={!!bulk}
        onOpenChange={(o) => !o && setBulk(null)}
        title={`Bulk update · ${selected.size} employee(s)`}
        fields={
          bulk === "status"
            ? [{ name: "status", label: "Status", type: "select", options: EMPLOYEE_STATUSES, required: true, span: 2 }]
            : bulk === "department"
              ? [{ name: "department_id", label: "Department", type: "select", options: L.deptOptions, required: true, span: 2 }]
              : bulk === "branch"
                ? [{ name: "branch_id", label: "Branch", type: "select", options: L.branchOptions, required: true, span: 2 }]
                : bulk === "shift"
                  ? [{ name: "shift_id", label: "Shift", type: "select", options: L.shiftOptions, required: true, span: 2 }]
                  : [{ name: "reporting_manager_id", label: "Reporting manager", type: "employee", required: true, span: 2 }]
        }
        onSubmit={(v) => bulkAct.mutateAsync(v as Partial<Employee>)}
      />
    </div>
  );
}
