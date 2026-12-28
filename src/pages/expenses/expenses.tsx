import { useMemo, useState } from "react";
import { CheckCircle2, CircleDollarSign, Clock, Eye, FileText, MoreHorizontal, Paperclip, Pencil, Plus, Receipt, Trash2, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, FormDialog, SearchInput, SelectField, type FieldDef, type Values } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, InfoGrid, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f } from "@/data";
import type { Expense } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups, type Lookups } from "@/hooks/use-lookups";
import { EXPENSE_CATEGORIES, EXPENSE_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtDateTime, fmtMoney, todayISO } from "@/lib/format";
import { exportTablePdf, rs } from "@/lib/pdf";
import { safeFileName } from "@/services/common";
import { decideExpense, openFile, submitExpense } from "@/services/modules";

const MAX_RECEIPT = 10 * 1024 * 1024;

const sum = (xs: Expense[]) => xs.reduce((a, x) => a + Number(x.amount || 0), 0);

function claimFields(opts: { onBehalf?: boolean; editing?: boolean } = {}): FieldDef[] {
  const fields: FieldDef[] = [];
  if (opts.onBehalf) fields.push({ name: "employee_id", label: "Employee", type: "employee", required: true, span: 2 });
  fields.push(
    { name: "title", label: "Title", type: "text", required: true, span: 2, placeholder: "e.g. Client visit – Pune" },
    { name: "category", label: "Category", type: "select", required: true, options: EXPENSE_CATEGORIES },
    { name: "expense_date", label: "Expense date", type: "date", required: true },
    { name: "amount", label: "Amount (₹)", type: "number", required: true, min: 1 },
    {
      name: "receipt",
      label: opts.editing ? "Replace receipt" : "Receipt",
      type: "file",
      accept: "image/*,application/pdf",
      hint: opts.editing ? "Leave empty to keep the current receipt." : "Image or PDF, up to 10 MB.",
    },
    { name: "description", label: "Description", type: "textarea", span: 2, placeholder: "Purpose, travel route, bill number…" },
  );
  return fields;
}

/** Validation that FormDialog's field rules can't express. Toasts and throws so the dialog stays open. */
function checkClaim(v: Values) {
  const msg =
    v.expense_date && v.expense_date > todayISO()
      ? "Expense date cannot be in the future."
      : v.receipt instanceof File && v.receipt.size > MAX_RECEIPT
        ? "Receipt must be 10 MB or smaller."
        : null;
  if (msg) {
    toast.error(msg);
    throw new Error(msg);
  }
}

/** Status badge plus the payroll-reimbursement hint. */
function ClaimStatus({ x }: { x: Expense }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <StatusBadge status={x.status} label={labelOf(EXPENSE_STATUSES, x.status)} />
      {x.status === "approved" &&
        (x.payroll_id ? (
          <Badge variant="secondary" className="text-[10px]">
            In payroll
          </Badge>
        ) : (
          <span className="text-[11px] text-muted-foreground">Next payroll</span>
        ))}
    </div>
  );
}

function ReceiptButton({ path }: { path: string | null }) {
  if (!path) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 px-2 text-xs"
      onClick={(e) => {
        e.stopPropagation();
        openFile("documents", path).catch((err) => toast.error((err as Error).message));
      }}
    >
      <Paperclip /> View
    </Button>
  );
}

function ClaimDetail({ x, L, onClose }: { x: Expense | null; L: Lookups; onClose: () => void }) {
  return (
    <Sheet open={!!x} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {x && (
          <>
            <SheetHeader>
              <SheetTitle>{x.title}</SheetTitle>
              <SheetDescription>
                {L.empName(x.employee_id)} · {labelOf(EXPENSE_CATEGORIES, x.category)}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              <div className="rounded-xl bg-hero p-4 text-white">
                <p className="text-xs text-white/70 uppercase">Amount claimed</p>
                <p className="text-2xl font-semibold tabular">{fmtMoney(x.amount)}</p>
                <div className="mt-2">
                  <ClaimStatus x={x} />
                </div>
              </div>
              <InfoGrid
                cols={2}
                items={[
                  { label: "Expense date", value: fmtDate(x.expense_date) },
                  { label: "Submitted", value: fmtDateTime(x.created_at) },
                  { label: "Decided by", value: x.approver_id ? L.empByUser(x.approver_id)?.full_name ?? "Admin" : "—" },
                  { label: "Decided on", value: x.approved_at ? fmtDateTime(x.approved_at) : "—" },
                  { label: "Reimbursed on", value: x.reimbursed_at ? fmtDateTime(x.reimbursed_at) : "—" },
                  { label: "Receipt", value: <ReceiptButton path={x.receipt_path} /> },
                  { label: "Description", value: x.description || "—", full: true },
                  { label: "Remarks", value: x.remarks || "—", full: true },
                ]}
              />
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Manager / HR view                                                   */
/* ------------------------------------------------------------------ */

export function ExpensesPage() {
  const { can, employee } = useAuth();
  const L = useLookups();
  if (L.loading) return <LoadingState />;
  const hasReports = !!employee && L.directory.some((e) => e.reporting_manager_id === employee.id);
  if (!can("expenses", "view") && !hasReports) return <MyExpensesPage />;
  return <ExpensesAdmin />;
}

function ExpensesAdmin() {
  const { can, employee, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("expenses", { order: [{ col: "expense_date", asc: false }] });
  const all = q.rows;

  const [tab, setTab] = useState("approve");
  const [detail, setDetail] = useState<Expense | null>(null);
  const [onBehalf, setOnBehalf] = useState(false);
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [emp, setEmp] = useState<string | null>(null);
  const [dates, setDates] = useState<Period>(ANY_PERIOD);
  const { from, to } = dates;
  const [search, setSearch] = useState("");

  const me = employee?.id;
  const approveAll = can("expenses", "approve");
  const reportIds = useMemo(() => new Set(L.directory.filter((e) => me && e.reporting_manager_id === me).map((e) => e.id)), [L.directory, me]);
  const canDecide = (x: Expense) => x.status === "pending" && x.employee_id !== me && (approveAll || reportIds.has(x.employee_id));
  const toApprove = all.filter(canDecide);

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter(
      (x) =>
        (!status || x.status === status) &&
        (!category || x.category === category) &&
        (!emp || x.employee_id === emp) &&
        (!from || x.expense_date >= from) &&
        (!to || x.expense_date <= to) &&
        (!s || `${x.title} ${x.description ?? ""} ${L.empName(x.employee_id)} ${L.emp(x.employee_id)?.employee_code ?? ""}`.toLowerCase().includes(s)),
    );
  }, [all, status, category, emp, from, to, search, L]);

  const by = (st: Expense["status"]) => filtered.filter((x) => x.status === st);

  const decideA = useAction((a: { x: Expense; status: "approved" | "rejected" | "reimbursed"; remarks?: string | null }) => decideExpense(actor, a.x, a.status, a.remarks), {
    success: (_r, a) => `Claim ${a.status}`,
  });
  const submitA = useAction((v: Values) => submitExpense(actor, { employee_id: v.employee_id, title: v.title, category: v.category, expense_date: v.expense_date, amount: v.amount, description: v.description }, v.receipt ?? null), {
    success: "Expense claim submitted",
  });
  const deleteA = useAction(
    async (x: Expense) => {
      await db.remove("expenses", x.id);
      if (x.receipt_path) await db.storage.remove("documents", [x.receipt_path]).catch(() => undefined);
    },
    { success: "Claim deleted" },
  );

  const approve = async (x: Expense) => {
    const r = await confirm({ title: "Approve claim?", description: `${x.title} – ${fmtMoney(x.amount)} for ${L.empName(x.employee_id)}. It will be reimbursed with the next payroll.`, confirmText: "Approve", withInput: { label: "Remarks (optional)" } });
    if (r === null || r === false) return;
    decideA.mutate({ x, status: "approved", remarks: typeof r === "string" && r ? r : null });
  };
  const reject = async (x: Expense) => {
    const r = await confirm({ title: "Reject claim?", description: `${x.title} – ${fmtMoney(x.amount)} for ${L.empName(x.employee_id)}.`, confirmText: "Reject", destructive: true, withInput: { label: "Reason", placeholder: "Tell the employee why", required: true } });
    if (typeof r !== "string" || !r) return;
    decideA.mutate({ x, status: "rejected", remarks: r });
  };
  const reimburse = async (x: Expense) => {
    if (!(await confirm({ title: "Mark as reimbursed?", description: `Confirm ${fmtMoney(x.amount)} was paid to ${L.empName(x.employee_id)} outside payroll.`, confirmText: "Mark reimbursed" }))) return;
    decideA.mutate({ x, status: "reimbursed" });
  };
  const remove = async (x: Expense) => {
    if (!(await confirm({ title: "Delete claim?", description: `${x.title} – ${fmtMoney(x.amount)} will be removed permanently.`, confirmText: "Delete", destructive: true }))) return;
    deleteA.mutate(x);
  };

  const busy = decideA.isPending || deleteA.isPending;

  const actions = (x: Expense) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" onClick={(e) => e.stopPropagation()} aria-label="Claim actions">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem onClick={() => setDetail(x)}>
          <Eye /> View details
        </DropdownMenuItem>
        {x.receipt_path && (
          <DropdownMenuItem onClick={() => openFile("documents", x.receipt_path!).catch((e) => toast.error((e as Error).message))}>
            <Paperclip /> View receipt
          </DropdownMenuItem>
        )}
        {canDecide(x) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy} onClick={() => approve(x)}>
              <CheckCircle2 /> Approve
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy} variant="destructive" onClick={() => reject(x)}>
              <XCircle /> Reject
            </DropdownMenuItem>
          </>
        )}
        {x.status === "approved" && can("expenses", "edit") && x.employee_id !== me && (
          <DropdownMenuItem disabled={busy} onClick={() => reimburse(x)}>
            <CircleDollarSign /> Mark reimbursed
          </DropdownMenuItem>
        )}
        {can("expenses", "delete") && x.status !== "reimbursed" && !x.payroll_id && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy} variant="destructive" onClick={() => remove(x)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const empCol: Column<Expense> = { key: "emp", header: "Employee", cell: (x) => <EmployeeCell id={x.employee_id} sub={L.dept(L.emp(x.employee_id)?.department_id)} />, sort: (x) => L.empName(x.employee_id) };
  const claimCol: Column<Expense> = {
    key: "title",
    header: "Claim",
    cell: (x) => (
      <div className="max-w-64 min-w-0">
        <p className="truncate font-medium">{x.title}</p>
        <p className="truncate text-xs text-muted-foreground">{labelOf(EXPENSE_CATEGORIES, x.category)}</p>
      </div>
    ),
    sort: (x) => x.title,
  };
  const dateCol: Column<Expense> = { key: "date", header: "Date", cell: (x) => fmtDate(x.expense_date), sort: (x) => x.expense_date, className: "whitespace-nowrap" };
  const amtCol: Column<Expense> = { key: "amount", header: "Amount", cell: (x) => <span className="font-medium tabular">{fmtMoney(x.amount)}</span>, sort: (x) => Number(x.amount), className: "text-right", headerClassName: "text-right" };
  const receiptCol: Column<Expense> = { key: "receipt", header: "Receipt", cell: (x) => <ReceiptButton path={x.receipt_path} /> };

  const approveCols: Column<Expense>[] = [
    empCol,
    claimCol,
    dateCol,
    amtCol,
    receiptCol,
    {
      key: "act",
      header: "",
      cell: (x) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="outline" className="h-7 text-red-600 hover:text-red-700" disabled={busy} onClick={() => reject(x)}>
            <XCircle /> Reject
          </Button>
          <Button size="sm" className="h-7 bg-emerald-600 text-white hover:bg-emerald-700" disabled={busy} onClick={() => approve(x)}>
            <CheckCircle2 /> Approve
          </Button>
        </div>
      ),
    },
  ];

  const allCols: Column<Expense>[] = [
    empCol,
    claimCol,
    dateCol,
    amtCol,
    { key: "status", header: "Status", cell: (x) => <ClaimStatus x={x} />, sort: (x) => x.status },
    receiptCol,
    { key: "act", header: "", cell: actions, className: "w-10" },
  ];

  const exportRows = () =>
    filtered.map((x) => ({
      "Employee code": L.emp(x.employee_id)?.employee_code ?? "",
      Employee: L.empName(x.employee_id),
      Department: L.dept(L.emp(x.employee_id)?.department_id),
      Title: x.title,
      Category: labelOf(EXPENSE_CATEGORIES, x.category),
      "Expense date": x.expense_date,
      Amount: Number(x.amount),
      Status: labelOf(EXPENSE_STATUSES, x.status),
      "In payroll": x.payroll_id ? "Yes" : "No",
      "Decided on": x.approved_at ? fmtDateTime(x.approved_at) : "",
      "Reimbursed on": x.reimbursed_at ? fmtDateTime(x.reimbursed_at) : "",
      Description: x.description ?? "",
      Remarks: x.remarks ?? "",
    }));
  const period = from || to ? `${from ? fmtDate(from) : "…"} – ${to ? fmtDate(to) : "…"}` : "All dates";
  const onExcel = () => exportExcel(`expense-claims-${todayISO()}`, [{ name: "Expense claims", rows: exportRows() }]);
  const onPdf = () =>
    exportTablePdf({
      filename: `expense-claims-${todayISO()}`,
      title: "Expense claims",
      subtitle: `${period} · ${filtered.length} claim(s)${status ? ` · ${labelOf(EXPENSE_STATUSES, status)}` : ""}`,
      company,
      landscape: true,
      columns: ["Code", "Employee", "Title", "Category", "Date", "Amount", "Status"],
      rows: filtered.map((x) => [L.emp(x.employee_id)?.employee_code ?? "", L.empName(x.employee_id), x.title, labelOf(EXPENSE_CATEGORIES, x.category), fmtDate(x.expense_date), rs(Number(x.amount)), labelOf(EXPENSE_STATUSES, x.status)]),
      summary: [
        ["Total claimed", rs(sum(filtered))],
        ["Pending", rs(sum(by("pending")))],
        ["Approved", rs(sum(by("approved")))],
        ["Reimbursed", rs(sum(by("reimbursed")))],
      ],
    });

  const clearFilters = () => {
    setStatus("");
    setCategory("");
    setEmp(null);
    setDates(ANY_PERIOD);
    setSearch("");
  };
  const anyFilter = !!(status || category || emp || from || to || search);

  return (
    <div>
      <PageHeader
        title="Expenses"
        icon={Receipt}
        description="Review, approve and reimburse employee expense claims."
        actions={
          can("expenses", "add") && (
            <Button onClick={() => setOnBehalf(true)}>
              <Plus /> Submit on behalf
            </Button>
          )
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="approve">
            To approve
            {toApprove.length > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white tabular">{toApprove.length}</span>}
          </TabsTrigger>
          <TabsTrigger value="all">All claims</TabsTrigger>
        </TabsList>

        <TabsContent value="approve">
          <Section title="Pending your decision" description={approveAll ? "Pending claims across the company (your own claims are excluded)." : "Pending claims from your direct reports."} contentClassName="p-0">
            <DataTable
              columns={approveCols}
              rows={toApprove}
              rowKey={(x) => x.id}
              loading={q.isLoading}
              error={q.error}
              onRetry={() => q.refetch()}
              onRowClick={setDetail}
              empty={{ title: "All caught up", description: "There are no expense claims waiting for your approval.", icon: CheckCircle2 }}
              footer={
                toApprove.length > 0 && (
                  <div className="flex justify-between px-4 py-2.5 text-sm">
                    <span className="text-muted-foreground">{toApprove.length} pending claim(s)</span>
                    <span className="font-semibold tabular">{fmtMoney(sum(toApprove))}</span>
                  </div>
                )
              }
            />
          </Section>
        </TabsContent>

        <TabsContent value="all" className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Pending" value={fmtMoney(sum(by("pending")))} hint={`${by("pending").length} claim(s)`} icon={Clock} tone="amber" loading={q.isLoading} onClick={() => setStatus("pending")} />
            <StatCard label="Approved · to pay" value={fmtMoney(sum(by("approved")))} hint={`${by("approved").length} claim(s)`} icon={CheckCircle2} tone="blue" loading={q.isLoading} onClick={() => setStatus("approved")} />
            <StatCard label="Reimbursed" value={fmtMoney(sum(by("reimbursed")))} hint={`${by("reimbursed").length} claim(s)`} icon={Wallet} tone="green" loading={q.isLoading} onClick={() => setStatus("reimbursed")} />
            <StatCard label="Rejected" value={fmtMoney(sum(by("rejected")))} hint={`${by("rejected").length} claim(s)`} icon={XCircle} tone="red" loading={q.isLoading} onClick={() => setStatus("rejected")} />
          </div>

          <Section
            title="All claims"
            description={`${filtered.length} of ${all.length} claim(s) · ${fmtMoney(sum(filtered))}`}
            actions={can("expenses", "export") && <ExportMenu entity="expenses" onExcel={onExcel} onPdf={onPdf} disabled={!filtered.length} />}
            contentClassName="p-0"
          >
            <div className="grid gap-2 border-b p-3 sm:grid-cols-2 lg:grid-cols-[1.3fr_1fr_1fr_1.2fr_auto_auto]">
              <SearchInput value={search} onChange={setSearch} placeholder="Search title, employee…" />
              <SelectField value={status} onChange={setStatus} options={EXPENSE_STATUSES} allLabel="All statuses" />
              <SelectField value={category} onChange={setCategory} options={EXPENSE_CATEGORIES} allLabel="All categories" />
              <EmployeePicker value={emp} onChange={setEmp} placeholder="All employees" />
              <PeriodFilter value={dates} onChange={setDates} noun="Spent" />
              <Button variant="ghost" onClick={clearFilters} disabled={!anyFilter}>
                Clear
              </Button>
            </div>
            <DataTable
              columns={allCols}
              rows={filtered}
              rowKey={(x) => x.id}
              loading={q.isLoading}
              error={q.error}
              onRetry={() => q.refetch()}
              onRowClick={setDetail}
              empty={{ title: anyFilter ? "No matching claims" : "No expense claims yet", description: anyFilter ? "Try clearing some filters." : "Claims submitted by employees will appear here.", icon: FileText }}
            />
          </Section>
        </TabsContent>
      </Tabs>

      <ClaimDetail x={detail} L={L} onClose={() => setDetail(null)} />

      <FormDialog
        open={onBehalf}
        onOpenChange={setOnBehalf}
        title="Submit claim on behalf"
        description="Record an expense for an employee. It starts as pending and follows the normal approval flow."
        fields={claimFields({ onBehalf: true })}
        initial={{ expense_date: todayISO(), category: "travel" }}
        submitText="Submit claim"
        onSubmit={async (v) => {
          checkClaim(v);
          await submitA.mutateAsync(v);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Employee self-service                                               */
/* ------------------------------------------------------------------ */

export function MyExpensesPage() {
  const { employee, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const me = employee?.id ?? "__none__";
  const q = useRows("expenses", { filters: [f.eq("employee_id", me)], order: [{ col: "expense_date", asc: false }] }, !!employee);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [detail, setDetail] = useState<Expense | null>(null);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [dates, setDates] = useState<Period>(ANY_PERIOD);

  const rows = q.rows;
  const of = (st: Expense["status"]) => rows.filter((x) => x.status === st);
  const filtered = rows.filter((x) => (!status || x.status === status) && inPeriod(x.expense_date, dates) && (!search.trim() || `${x.title} ${x.description ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())));

  const submitA = useAction((v: Values) => submitExpense(actor, { employee_id: me, title: v.title, category: v.category, expense_date: v.expense_date, amount: v.amount, description: v.description }, v.receipt ?? null), {
    success: "Claim submitted for approval",
  });
  const updateA = useAction(
    async ({ x, v }: { x: Expense; v: Values }) => {
      if (x.status !== "pending") throw new Error("Only pending claims can be edited.");
      let receipt_path = x.receipt_path;
      if (v.receipt instanceof File) {
        receipt_path = `${company?.id}/${x.employee_id}/expenses/${crypto.randomUUID()}-${safeFileName(v.receipt.name)}`;
        await db.storage.upload("documents", receipt_path, v.receipt);
        if (x.receipt_path) await db.storage.remove("documents", [x.receipt_path]).catch(() => undefined);
      }
      return db.update("expenses", x.id, { title: v.title, category: v.category, expense_date: v.expense_date, amount: v.amount, description: v.description, receipt_path });
    },
    { success: "Claim updated" },
  );
  const deleteA = useAction(
    async (x: Expense) => {
      if (x.status !== "pending") throw new Error("Only pending claims can be deleted.");
      await db.remove("expenses", x.id);
      if (x.receipt_path) await db.storage.remove("documents", [x.receipt_path]).catch(() => undefined);
    },
    { success: "Claim withdrawn" },
  );

  const remove = async (x: Expense) => {
    if (!(await confirm({ title: "Withdraw claim?", description: `${x.title} – ${fmtMoney(x.amount)} will be deleted.`, confirmText: "Delete", destructive: true }))) return;
    deleteA.mutate(x);
  };

  if (!employee)
    return (
      <div>
        <PageHeader title="My Expenses" icon={Receipt} />
        <EmptyState title="No employee profile" description="Your login is not linked to an employee record, so you can't submit expense claims." />
      </div>
    );

  const cols: Column<Expense>[] = [
    {
      key: "title",
      header: "Claim",
      cell: (x) => (
        <div className="max-w-72 min-w-0">
          <p className="truncate font-medium">{x.title}</p>
          <p className="truncate text-xs text-muted-foreground">{labelOf(EXPENSE_CATEGORIES, x.category)}</p>
        </div>
      ),
      sort: (x) => x.title,
    },
    { key: "date", header: "Date", cell: (x) => fmtDate(x.expense_date), sort: (x) => x.expense_date, className: "whitespace-nowrap" },
    { key: "amount", header: "Amount", cell: (x) => <span className="font-medium tabular">{fmtMoney(x.amount)}</span>, sort: (x) => Number(x.amount), className: "text-right", headerClassName: "text-right" },
    {
      key: "status",
      header: "Status",
      cell: (x) => (
        <div className="space-y-0.5">
          <ClaimStatus x={x} />
          {x.status === "rejected" && x.remarks && <p className="max-w-56 truncate text-[11px] text-red-600 dark:text-red-400">{x.remarks}</p>}
        </div>
      ),
      sort: (x) => x.status,
    },
    { key: "receipt", header: "Receipt", cell: (x) => <ReceiptButton path={x.receipt_path} /> },
    {
      key: "act",
      header: "",
      className: "w-24",
      cell: (x) =>
        x.status === "pending" ? (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <Button size="icon-sm" variant="ghost" aria-label="Edit claim" disabled={updateA.isPending} onClick={() => setEditing(x)}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Delete claim" className="text-red-600 hover:text-red-700" disabled={deleteA.isPending} onClick={() => remove(x)}>
              <Trash2 />
            </Button>
          </div>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="My Expenses"
        icon={Receipt}
        description="Submit expense claims and track their approval and reimbursement."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus /> New claim
          </Button>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Pending approval" value={fmtMoney(sum(of("pending")))} hint={`${of("pending").length} claim(s)`} icon={Clock} tone="amber" loading={q.isLoading} />
        <StatCard label="Approved · to be paid" value={fmtMoney(sum(of("approved")))} hint="Paid with the next payroll" icon={CheckCircle2} tone="blue" loading={q.isLoading} />
        <StatCard label="Reimbursed" value={fmtMoney(sum(of("reimbursed")))} hint={`${of("reimbursed").length} claim(s)`} icon={Wallet} tone="green" loading={q.isLoading} />
        <StatCard label="Rejected" value={of("rejected").length} hint={fmtMoney(sum(of("rejected")))} icon={XCircle} tone="red" loading={q.isLoading} />
      </div>

      <Section
        title="My claims"
        actions={
          <div className="hidden gap-2 sm:flex">
            <SearchInput value={search} onChange={setSearch} placeholder="Search claims…" className="w-52" />
            <SelectField value={status} onChange={setStatus} options={EXPENSE_STATUSES} allLabel="All statuses" className="w-36" />
            <PeriodFilter value={dates} onChange={setDates} noun="Spent" className="flex-nowrap" />
          </div>
        }
        contentClassName="p-0"
      >
        <div className="grid gap-2 border-b p-3 sm:hidden">
          <SearchInput value={search} onChange={setSearch} placeholder="Search claims…" />
          <SelectField value={status} onChange={setStatus} options={EXPENSE_STATUSES} allLabel="All statuses" />
          <PeriodFilter value={dates} onChange={setDates} noun="Spent" />
        </div>
        <DataTable
          columns={cols}
          rows={filtered}
          rowKey={(x) => x.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          onRowClick={setDetail}
          empty={{
            title: rows.length ? "No matching claims" : "No claims yet",
            description: rows.length ? "Try a different filter." : "Spent money on company work? Submit a claim with the receipt.",
            icon: Receipt,
            action: !rows.length && (
              <Button size="sm" onClick={() => setOpen(true)}>
                <Plus /> New claim
              </Button>
            ),
          }}
        />
      </Section>

      <ClaimDetail x={detail} L={L} onClose={() => setDetail(null)} />

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="New expense claim"
        description="Your reporting manager will review it. Approved claims are paid with the next payroll."
        fields={claimFields()}
        initial={{ expense_date: todayISO(), category: "travel" }}
        submitText="Submit claim"
        onSubmit={async (v) => {
          checkClaim(v);
          await submitA.mutateAsync(v);
        }}
      />

      <FormDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title="Edit claim"
        description="You can change a claim until it is approved or rejected."
        fields={claimFields({ editing: true })}
        initial={editing ? { title: editing.title, category: editing.category, expense_date: editing.expense_date, amount: editing.amount, description: editing.description } : {}}
        submitText="Save changes"
        onSubmit={async (v) => {
          checkClaim(v);
          if (editing) await updateA.mutateAsync({ x: editing, v });
        }}
      />
    </div>
  );
}
