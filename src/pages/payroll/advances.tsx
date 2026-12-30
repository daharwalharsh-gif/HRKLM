/**
 * Advance Pay: advances paid to employees ahead of salary. Each one is deducted from the salary
 * of the month chosen for it and shows as "Advance" on that month's salary sheet and payslip.
 */
import { useMemo, useState } from "react";
import { CalendarClock, CheckCircle2, HandCoins, MoreHorizontal, Pencil, Plus, Trash2, Upload, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { Field, FormDialog, SearchInput, SelectField, type FieldDef, type Values } from "@/components/common/form";
import { PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import type { Payroll, SalaryAdvance } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { exportExcel } from "@/lib/excel";
import { addMonths, fmtDate, fmtMoney, fmtMonth, monthStart, todayISO } from "@/lib/format";
import { exportTablePdf, rs } from "@/lib/pdf";
import { installmentPlan, planProblem } from "@/lib/advances";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { addAdvance, deleteAdvance, updateAdvance, type AdvanceResult } from "@/services/advances";
import { AdvanceImportDialog } from "./advance-import-dialog";

type Stage = "pending" | "processed" | "deducted";
const STAGE: Record<Stage, { label: string; tone: string }> = {
  pending: { label: "To be deducted", tone: "pending" },
  processed: { label: "In payroll (not approved)", tone: "processed" },
  deducted: { label: "Deducted", tone: "approved" },
};

/** Where an advance stands: no payroll run for its month yet, in a run not yet approved, or approved. */
function stageOf(a: SalaryAdvance, runs: Map<string, Payroll>): Stage {
  const r = runs.get(a.deduct_month);
  if (r && (r.status === "approved" || r.status === "paid")) return "deducted";
  if (r) return "processed";
  return "pending";
}

const resultText = (verb: string, r: AdvanceResult) =>
  `${verb}${r.slips ? ` · ${r.slips} payslip(s) recalculated` : ""}${r.failed ? ` · re-process payroll for ${r.failed} month(s)` : ""}`;

export function AdvancesPage() {
  const { can, company } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("salary_advances");
  const runsQ = useRows("payroll");
  const [form, setForm] = useState<{ open: boolean; adv: SalaryAdvance | null }>({ open: false, adv: null });
  const [search, setSearch] = useState("");
  const [month, setMonth] = useState("");
  const [stage, setStage] = useState("");
  const [importing, setImporting] = useState(false);
  const canAdd = can("payroll", "add") || can("payroll", "edit");
  const canEdit = can("payroll", "edit");
  const canDelete = can("payroll", "delete") || can("payroll", "edit");

  const runs = useMemo(() => new Map(runsQ.rows.map((r) => [r.month, r])), [runsQ.rows]);
  const isOpen = (m: string) => {
    const r = runs.get(monthStart(m));
    return !(r && (r.status === "approved" || r.status === "paid"));
  };
  /** First month from now whose payroll is still open. */
  const firstOpen = useMemo(() => {
    let m = monthStart(todayISO());
    for (let i = 0; i < 24 && !isOpen(m); i++) m = addMonths(m, 1);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  const all = useMemo(() => [...q.rows].sort((a, b) => b.deduct_month.localeCompare(a.deduct_month) || b.paid_on.localeCompare(a.paid_on)), [q.rows]);
  const filtered = all.filter((a) => {
    const e = L.emp(a.employee_id);
    const t = search.trim().toLowerCase();
    return (!t || `${e?.full_name ?? ""} ${e?.employee_code ?? ""}`.toLowerCase().includes(t)) && (!month || a.deduct_month === month) && (!stage || stageOf(a, runs) === stage);
  });
  const sum = (list: SalaryAdvance[]) => list.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const thisMonth = monthStart(todayISO());
  const monthOptions = [...new Set(all.map((a) => a.deduct_month))].sort().reverse().map((m) => ({ value: m, label: fmtMonth(m, true) }));

  const save = useAction(
    async (v: Values): Promise<{ r: AdvanceResult; adding: boolean }> => {
      const deduct = `${v.deduct_month}-01`;
      if (form.adv) return { r: await updateAdvance(actor, form.adv, { paid_on: v.paid_on, amount: Number(v.amount), deduct_month: deduct, remarks: v.remarks ?? null }), adding: false };
      const n = Math.floor(Number(v.installments) || 1);
      const amounts = n > 1 ? planFor(v).plan : null;
      return { r: await addAdvance(actor, { employee_id: v.employee_id, paid_on: v.paid_on, amount: Number(v.amount), deduct_month: deduct, installments: n, amounts, remarks: v.remarks ?? null }), adding: true };
    },
    { success: ({ r, adding }) => resultText(adding ? (r.rows.length > 1 ? `Advance added in ${r.rows.length} installments` : "Advance added") : "Advance updated", r) },
  );
  const del = useAction((a: SalaryAdvance) => deleteAdvance(actor, a), { success: (r) => resultText("Advance deleted", r) });

  const onDelete = async (a: SalaryAdvance) => {
    const e = L.emp(a.employee_id);
    if (!(await confirm({ title: "Delete advance?", description: `${fmtMoney(a.amount)} paid to ${e?.full_name ?? "the employee"} on ${fmtDate(a.paid_on)} will no longer be deducted from the ${fmtMonth(a.deduct_month, true)} salary.`, confirmText: "Delete", destructive: true }))) return;
    await del.mutateAsync(a);
  };

  const fields: FieldDef[] = [
    { name: "employee_id", label: "Employee", type: "employee", required: true, span: 2, disabled: !!form.adv, employeeFilter: (e) => e.status !== "inactive" },
    { name: "amount", label: "Advance amount (₹)", type: "number", required: true, min: 1, step: 1 },
    { name: "paid_on", label: "Paid on", type: "date", required: true },
    { name: "deduct_month", label: "Deduct from salary of", type: "month", required: true, hint: "That month's salary sheet and payslip show it under Advance." },
    ...(form.adv ? [] : [{ name: "installments", label: "Installments", type: "number", min: 1, max: 24, step: 1, hint: "1 = whole amount that month; 2 or more = set each month's amount below." } as FieldDef]),
    { name: "remarks", label: "Remarks", type: "textarea", span: 2, placeholder: "Optional — e.g. cash, medical, festival" },
  ];

  const columns: Column<SalaryAdvance>[] = [
    { key: "emp", header: "Employee", cell: (a) => <EmployeeCell id={a.employee_id} sub={L.emp(a.employee_id)?.employee_code} />, sort: (a) => L.emp(a.employee_id)?.full_name ?? "" },
    { key: "amount", header: "Amount", cell: (a) => <span className="font-semibold tabular">{fmtMoney(a.amount)}</span>, sort: (a) => Number(a.amount), className: "text-right", headerClassName: "text-right" },
    { key: "paid_on", header: "Paid on", cell: (a) => fmtDate(a.paid_on), sort: (a) => a.paid_on },
    { key: "month", header: "Deduct from", cell: (a) => <span className="font-medium">{fmtMonth(a.deduct_month, true)}</span>, sort: (a) => a.deduct_month },
    { key: "stage", header: "Status", cell: (a) => { const s = STAGE[stageOf(a, runs)]; return <StatusBadge status={s.tone} label={s.label} />; }, sort: (a) => stageOf(a, runs) },
    { key: "remarks", header: "Remarks", cell: (a) => <span className="line-clamp-1 max-w-[16rem] text-muted-foreground">{a.remarks ?? "—"}</span> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "w-10",
      cell: (a) => {
        const open = isOpen(a.deduct_month);
        if (!open || (!canEdit && !canDelete)) return null;
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for advance of ${L.emp(a.employee_id)?.full_name ?? ""}`} onClick={(e) => e.stopPropagation()}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canEdit && <DropdownMenuItem onClick={() => setForm({ open: true, adv: a })}><Pencil /> Edit</DropdownMenuItem>}
              {canDelete && <DropdownMenuItem className="text-red-600" onClick={() => void onDelete(a)}><Trash2 /> Delete</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];

  const exportRows = () =>
    filtered.map((a) => {
      const e = L.emp(a.employee_id);
      return { "Employee ID": e?.employee_code ?? "", Name: e?.full_name ?? "", Amount: Number(a.amount), "Paid on": a.paid_on, "Deduct from": fmtMonth(a.deduct_month, true), Status: STAGE[stageOf(a, runs)].label, Remarks: a.remarks ?? "" };
    });
  const onExcel = () => exportExcel("Advance-pay", [{ name: "Advances", rows: exportRows() }]);
  const onPdf = () =>
    exportTablePdf({
      filename: "Advance-pay",
      title: "Advance Pay",
      subtitle: month ? `Deducted from ${fmtMonth(month, true)}` : undefined,
      company,
      columns: ["Employee ID", "Name", "Amount", "Paid on", "Deduct from", "Status"],
      rows: filtered.map((a) => { const e = L.emp(a.employee_id); return [e?.employee_code ?? "", e?.full_name ?? "", rs(a.amount), fmtDate(a.paid_on), fmtMonth(a.deduct_month, true), STAGE[stageOf(a, runs)].label]; }),
      summary: [["Total", rs(sum(filtered))]],
    });

  const pending = all.filter((a) => stageOf(a, runs) !== "deducted");
  const editing = form.adv;

  return (
    <div>
      <PageHeader
        title="Advance Pay"
        icon={HandCoins}
        description="Advances paid to employees. Each one is deducted from the salary of the month you choose and shows as Advance on that month's salary sheet and payslip."
        actions={
          <>
            {can("payroll", "export") && <ExportMenu entity="advance pay" onExcel={onExcel} onPdf={onPdf} disabled={!filtered.length} />}
            {canAdd && (
              <Button variant="outline" onClick={() => setImporting(true)}>
                <Upload /> Import CSV
              </Button>
            )}
            {canAdd && (
              <Button onClick={() => setForm({ open: true, adv: null })}>
                <Plus /> Add advance
              </Button>
            )}
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="All advances" value={fmtMoney(sum(all))} hint={`${all.length} advance(s)`} icon={Wallet} tone="navy" loading={q.isLoading} onClick={() => { setStage(""); setMonth(""); }} />
        <StatCard label={`Deduct in ${fmtMonth(thisMonth)}`} value={fmtMoney(sum(all.filter((a) => a.deduct_month === thisMonth)))} hint={`${all.filter((a) => a.deduct_month === thisMonth).length} advance(s)`} icon={CalendarClock} tone="blue" loading={q.isLoading} onClick={() => { setMonth(thisMonth); setStage(""); }} />
        <StatCard label="Still to deduct" value={fmtMoney(sum(pending))} hint={`${pending.length} advance(s)`} icon={HandCoins} tone="amber" loading={q.isLoading} onClick={() => { setStage("pending"); setMonth(""); }} />
        <StatCard label="Deducted" value={fmtMoney(sum(all.filter((a) => stageOf(a, runs) === "deducted")))} hint="Approved payroll" icon={CheckCircle2} tone="green" loading={q.isLoading} onClick={() => { setStage("deducted"); setMonth(""); }} />
      </div>

      <Section title="Advances" description={`${filtered.length} of ${all.length} advance(s) · ${fmtMoney(sum(filtered))}`} contentClassName="p-0">
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-3">
          <Field label="Search"><SearchInput value={search} onChange={setSearch} placeholder="Name or employee ID" /></Field>
          <Field label="Deduct from"><SelectField value={month} onChange={setMonth} options={monthOptions} allLabel="All months" /></Field>
          <Field label="Status">
            <SelectField value={stage} onChange={setStage} allLabel="All statuses" options={(Object.keys(STAGE) as Stage[]).map((k) => ({ value: k, label: STAGE[k].label }))} />
          </Field>
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(a) => a.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => q.refetch()}
          onRowClick={canEdit ? (a) => isOpen(a.deduct_month) && setForm({ open: true, adv: a }) : undefined}
          empty={{
            title: all.length ? "No matching advances" : "No advances yet",
            description: all.length ? "Try clearing some filters." : "Add an advance paid to an employee; it is deducted from the salary of the month you choose.",
            icon: HandCoins,
            action: !all.length && canAdd && (
              <Button size="sm" onClick={() => setForm({ open: true, adv: null })}>
                <Plus /> Add advance
              </Button>
            ),
          }}
        />
      </Section>

      <FormDialog
        open={form.open}
        onOpenChange={(o) => !o && setForm({ open: false, adv: null })}
        title={editing ? "Edit advance" : "Add advance"}
        description={editing ? `${L.emp(editing.employee_id)?.full_name ?? ""} · deducted from the salary of the month below.` : "The amount is deducted from the salary of the month you choose (Advance column of the salary sheet)."}
        fields={fields}
        initial={
          editing
            ? { employee_id: editing.employee_id, amount: editing.amount, paid_on: editing.paid_on, deduct_month: editing.deduct_month.slice(0, 7), remarks: editing.remarks ?? "" }
            : { paid_on: todayISO(), deduct_month: firstOpen.slice(0, 7), installments: 1 }
        }
        submitText={editing ? "Save advance" : "Add advance"}
        onSubmit={(v) => save.mutateAsync(v)}
        after={editing ? undefined : (v, set) => <InstallmentPlan values={v} set={set} />}
      />
      {importing && <AdvanceImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}

/** The installments of the advance being added: typed amounts for the first months, the last takes the rest. */
function planFor(v: Values) {
  const amount = Number(v.amount) || 0;
  const n = Math.floor(Number(v.installments) || 1);
  const key = `${amount}|${n}`;
  const typed: string[] | null = v.plan_key === key && Array.isArray(v.plan) ? v.plan : null;
  return { amount, n, key, typed, plan: installmentPlan(amount, n, typed) };
}

function InstallmentPlan({ values, set }: { values: Values; set: (patch: Values) => void }) {
  const { amount, n, key, typed, plan } = planFor(values);
  const month = typeof values.deduct_month === "string" && /^\d{4}-\d{2}$/.test(values.deduct_month) ? values.deduct_month : null;
  if (n < 2 || n > 24 || !(amount > 0) || !month) return null;
  const problem = planProblem(amount, plan);
  const change = (k: number, text: string) => {
    const next = Array.from({ length: n - 1 }, (_, j) => (typed?.[j] ?? String(plan[j])));
    next[k] = text;
    set({ plan: next, plan_key: key });
  };
  return (
    <div className="mt-4 rounded-xl border bg-muted/30 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">Installment plan</p>
        {typed && (
          <button type="button" className="text-xs text-primary hover:underline" onClick={() => set({ plan: null, plan_key: null })}>
            Split equally
          </button>
        )}
      </div>
      <p className="mb-3 text-xs text-muted-foreground">Type how much to deduct each month. The last month takes what is left.</p>
      <ol className="space-y-2">
        {plan.map((p, k) => {
          const last = k === n - 1;
          return (
            <li key={k} className="grid grid-cols-[1.5rem_minmax(0,1fr)_9rem] items-center gap-2">
              <span className="text-xs text-muted-foreground tabular">{k + 1}.</span>
              <span className="truncate text-sm">{fmtMonth(addMonths(`${month}-01`, k), true)}</span>
              {last ? (
                <span aria-label={`Installment ${k + 1} amount`} className={cn("rounded-md border border-dashed px-3 py-1.5 text-right text-sm font-semibold tabular", p <= 0 && "border-red-300 text-red-600")}>
                  {fmtMoney(p)}
                </span>
              ) : (
                <Input
                  type="number"
                  min={1}
                  step={1}
                  aria-label={`Installment ${k + 1} amount`}
                  value={typed?.[k] ?? String(p)}
                  placeholder={String(p)}
                  onChange={(e) => change(k, e.target.value)}
                  className="h-8 text-right tabular"
                />
              )}
            </li>
          );
        })}
      </ol>
      <p className={cn("mt-3 text-xs", problem ? "text-red-600" : "text-muted-foreground")}>
        {problem ?? `Total ${fmtMoney(plan.reduce((a, b) => a + b, 0))} over ${n} months`}
      </p>
    </div>
  );
}
