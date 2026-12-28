import { useMemo, useState } from "react";
import { Boxes, CheckCircle2, IndianRupee, LayoutList, MoreHorizontal, Package, Pencil, Plus, Trash2, Undo2, UserPlus, Users, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, Field, FormDialog, SearchInput, SelectField, type FieldDef, type Values } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db } from "@/data";
import type { Asset } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, ASSET_CATEGORIES, ASSET_CONDITIONS, ASSET_STATUSES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtDate, fmtMoney, todayISO } from "@/lib/format";
import { exportTablePdf, rs } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { assignAsset, returnAsset } from "@/services/modules";

const CONDITION_TONE: Record<Asset["condition"], string> = {
  new: "text-emerald-700 dark:text-emerald-400",
  good: "text-emerald-700 dark:text-emerald-400",
  fair: "text-amber-700 dark:text-amber-400",
  damaged: "text-red-700 dark:text-red-400",
};

/** Statuses an admin can set directly; "assigned" only comes from the Assign action. */
const EDITABLE_STATUSES = ASSET_STATUSES.filter((s) => s.value !== "assigned");

function assetFields(editing: Asset | null): FieldDef[] {
  return [
    { name: "name", label: "Asset name", type: "text", required: true, span: 2, placeholder: "e.g. Dell Latitude 5440" },
    { name: "asset_code", label: "Asset code", type: "text", placeholder: "Auto (AST-0001)", hint: editing ? undefined : "Leave blank to auto-generate." },
    { name: "category", label: "Category", type: "select", required: true, options: ASSET_CATEGORIES },
    { name: "brand", label: "Brand", type: "text" },
    { name: "model", label: "Model", type: "text" },
    { name: "serial_number", label: "Serial / IMEI no.", type: "text" },
    { name: "purchase_date", label: "Purchase date", type: "date" },
    { name: "purchase_cost", label: "Purchase cost (₹)", type: "number", min: 0 },
    { name: "condition", label: "Condition", type: "select", required: true, options: ASSET_CONDITIONS },
    {
      name: "status",
      label: "Status",
      type: "select",
      required: true,
      options: EDITABLE_STATUSES,
      hint: "Use Assign / Return to hand assets to employees.",
      visible: () => !(editing && editing.status === "assigned"),
    },
    { name: "notes", label: "Notes", type: "textarea", span: 2 },
  ];
}

export function AssetsPage() {
  const { can, company } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("assets", { order: [{ col: "asset_code" }] });
  const assets = q.rows;

  const [view, setView] = useState("list");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [period, setPeriod] = useState<Period>(ANY_PERIOD);
  const [form, setForm] = useState<{ open: boolean; asset: Asset | null }>({ open: false, asset: null });
  const [assignFor, setAssignFor] = useState<Asset | null>(null);
  const [returnFor, setReturnFor] = useState<Asset | null>(null);

  const canEdit = can("assets", "edit");

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return assets.filter(
      (a) =>
        (!category || a.category === category) &&
        (!status || a.status === status) &&
        inPeriod(a.purchase_date, period) &&
        (!s || `${a.asset_code} ${a.name} ${a.brand ?? ""} ${a.model ?? ""} ${a.serial_number ?? ""} ${a.employee_id ? L.empName(a.employee_id) : ""}`.toLowerCase().includes(s)),
    );
  }, [assets, category, status, search, period, L]);

  const count = (st: Asset["status"]) => assets.filter((a) => a.status === st).length;
  const totalValue = assets.filter((a) => a.status !== "retired" && a.status !== "lost").reduce((s, a) => s + Number(a.purchase_cost || 0), 0);

  const saveA = useAction(
    async ({ asset, v }: { asset: Asset | null; v: Values }) => {
      const patch: Partial<Asset> = {
        name: v.name,
        category: v.category,
        brand: v.brand,
        model: v.model,
        serial_number: v.serial_number,
        purchase_date: v.purchase_date,
        purchase_cost: v.purchase_cost,
        condition: v.condition,
        notes: v.notes,
      };
      if (v.asset_code) patch.asset_code = v.asset_code;
      if (!asset || asset.status !== "assigned") patch.status = v.status || "available";
      if (asset) return db.update("assets", asset.id, patch);
      const [row] = await db.insert("assets", [{ ...patch, employee_id: null, assigned_date: null }]);
      return row;
    },
    { success: (r) => `Asset ${r.asset_code} saved` },
  );
  const deleteA = useAction((a: Asset) => db.remove("assets", a.id), { success: "Asset deleted" });
  const assignA = useAction((x: { a: Asset; emp: string; date: string }) => assignAsset(x.a, x.emp, x.date), {
    success: (_r, x) => `${x.a.asset_code} assigned to ${L.empName(x.emp)}`,
    onSuccess: () => setAssignFor(null),
  });
  const returnA = useAction((x: { a: Asset; condition: Asset["condition"]; note: string | null }) => returnAsset(x.a, x.condition, x.note), {
    success: (_r, x) => `${x.a.asset_code} returned${x.condition === "damaged" ? " and sent for repair" : ""}`,
    onSuccess: () => setReturnFor(null),
  });

  const remove = async (a: Asset) => {
    if (a.status === "assigned") return;
    if (!(await confirm({ title: "Delete asset?", description: `${a.asset_code} · ${a.name} will be removed from the register. Retire it instead if you want to keep its history.`, confirmText: "Delete", destructive: true }))) return;
    deleteA.mutate(a);
  };

  const rowActions = (a: Asset) => {
    if (!canEdit && !can("assets", "delete")) return null;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label="Asset actions" onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          {canEdit && (
            <DropdownMenuItem onClick={() => setForm({ open: true, asset: a })}>
              <Pencil /> Edit
            </DropdownMenuItem>
          )}
          {canEdit && a.status === "available" && (
            <DropdownMenuItem onClick={() => setAssignFor(a)}>
              <UserPlus /> Assign to employee
            </DropdownMenuItem>
          )}
          {canEdit && a.status === "assigned" && (
            <DropdownMenuItem onClick={() => setReturnFor(a)}>
              <Undo2 /> Mark returned
            </DropdownMenuItem>
          )}
          {can("assets", "delete") && a.status !== "assigned" && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={deleteA.isPending} onClick={() => remove(a)}>
                <Trash2 /> Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const columns: Column<Asset>[] = [
    { key: "code", header: "Code", cell: (a) => <span className="font-mono text-xs font-medium">{a.asset_code}</span>, sort: (a) => a.asset_code, className: "whitespace-nowrap" },
    {
      key: "name",
      header: "Asset",
      cell: (a) => (
        <div className="max-w-60 min-w-0">
          <p className="truncate font-medium">{a.name}</p>
          <p className="truncate text-xs text-muted-foreground">{labelOf(ASSET_CATEGORIES, a.category)}</p>
        </div>
      ),
      sort: (a) => a.name,
    },
    { key: "brand", header: "Brand / model", cell: (a) => [a.brand, a.model].filter(Boolean).join(" · ") || "—", sort: (a) => a.brand ?? "" },
    { key: "serial", header: "Serial no.", cell: (a) => <span className="font-mono text-xs">{a.serial_number || "—"}</span> },
    {
      key: "custodian",
      header: "Custodian",
      cell: (a) => (a.employee_id ? <EmployeeCell id={a.employee_id} sub={L.emp(a.employee_id)?.employee_code} size={30} /> : <span className="text-muted-foreground">—</span>),
      sort: (a) => (a.employee_id ? L.empName(a.employee_id) : ""),
    },
    { key: "assigned", header: "Assigned on", cell: (a) => (a.assigned_date ? fmtDate(a.assigned_date) : "—"), sort: (a) => a.assigned_date ?? "", className: "whitespace-nowrap" },
    { key: "condition", header: "Condition", cell: (a) => <span className={cn("text-xs font-medium", CONDITION_TONE[a.condition])}>{labelOf(ASSET_CONDITIONS, a.condition)}</span>, sort: (a) => a.condition },
    { key: "status", header: "Status", cell: (a) => <StatusBadge status={a.status} label={labelOf(ASSET_STATUSES, a.status)} />, sort: (a) => a.status },
    { key: "value", header: "Cost", cell: (a) => (a.purchase_cost != null ? <span className="tabular">{fmtMoney(a.purchase_cost)}</span> : "—"), sort: (a) => Number(a.purchase_cost ?? 0), className: "text-right", headerClassName: "text-right" },
    { key: "act", header: "", cell: rowActions, className: "w-10" },
  ];

  /* By-employee grouping (assigned assets only) */
  const groups = useMemo(() => {
    const m = new Map<string, Asset[]>();
    for (const a of filtered) if (a.employee_id && a.status === "assigned") m.set(a.employee_id, [...(m.get(a.employee_id) ?? []), a]);
    return [...m.entries()].map(([emp, list]) => ({ emp, list, value: list.reduce((s, a) => s + Number(a.purchase_cost || 0), 0) })).sort((x, y) => L.empName(x.emp).localeCompare(L.empName(y.emp)));
  }, [filtered, L]);

  const onExcel = () =>
    exportExcel(`assets-${todayISO()}`, [
      {
        name: "Assets",
        rows: filtered.map((a) => ({
          "Asset code": a.asset_code,
          Name: a.name,
          Category: labelOf(ASSET_CATEGORIES, a.category),
          Brand: a.brand ?? "",
          Model: a.model ?? "",
          "Serial no.": a.serial_number ?? "",
          "Purchase date": a.purchase_date ?? "",
          "Purchase cost": a.purchase_cost ?? "",
          Condition: labelOf(ASSET_CONDITIONS, a.condition),
          Status: labelOf(ASSET_STATUSES, a.status),
          "Custodian code": a.employee_id ? L.emp(a.employee_id)?.employee_code ?? "" : "",
          Custodian: a.employee_id ? L.empName(a.employee_id) : "",
          Department: a.employee_id ? L.dept(L.emp(a.employee_id)?.department_id) : "",
          "Assigned on": a.assigned_date ?? "",
          Notes: a.notes ?? "",
        })),
      },
    ]);
  const onPdf = () =>
    exportTablePdf({
      filename: `assets-${todayISO()}`,
      title: "Asset register",
      subtitle: `${filtered.length} asset(s)${category ? ` · ${labelOf(ASSET_CATEGORIES, category)}` : ""}${status ? ` · ${labelOf(ASSET_STATUSES, status)}` : ""}`,
      company,
      landscape: true,
      columns: ["Code", "Asset", "Category", "Brand / model", "Serial no.", "Custodian", "Assigned on", "Condition", "Status", "Cost"],
      rows: filtered.map((a) => [
        a.asset_code,
        a.name,
        labelOf(ASSET_CATEGORIES, a.category),
        [a.brand, a.model].filter(Boolean).join(" ") || "-",
        a.serial_number ?? "-",
        a.employee_id ? L.empName(a.employee_id) : "-",
        a.assigned_date ? fmtDate(a.assigned_date) : "-",
        labelOf(ASSET_CONDITIONS, a.condition),
        labelOf(ASSET_STATUSES, a.status),
        a.purchase_cost != null ? rs(Number(a.purchase_cost)) : "-",
      ]),
      summary: [
        ["Total assets", String(filtered.length)],
        ["Assigned", String(filtered.filter((a) => a.status === "assigned").length)],
        ["Available", String(filtered.filter((a) => a.status === "available").length)],
        ["Total value", rs(filtered.reduce((s, a) => s + Number(a.purchase_cost || 0), 0))],
      ],
    });

  const anyFilter = !!(category || status || search || period.from);
  const filters = (
    <div className="grid gap-2 border-b p-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_auto_auto]">
      <SearchInput value={search} onChange={setSearch} placeholder="Search code, name, serial, custodian…" />
      <SelectField value={category} onChange={setCategory} options={ASSET_CATEGORIES} allLabel="All categories" />
      <SelectField value={status} onChange={setStatus} options={ASSET_STATUSES} allLabel="All statuses" />
      <PeriodFilter value={period} onChange={setPeriod} noun="Purchased" />
      <Button
        variant="ghost"
        disabled={!anyFilter}
        onClick={() => {
          setCategory("");
          setStatus("");
          setSearch("");
          setPeriod(ANY_PERIOD);
        }}
      >
        Clear
      </Button>
    </div>
  );

  const editing = form.asset;

  return (
    <div>
      <PageHeader
        title="Assets"
        icon={Package}
        description="Company asset register: issue equipment to employees and track returns."
        actions={
          <>
            {can("assets", "export") && <ExportMenu entity="assets" onExcel={onExcel} onPdf={onPdf} disabled={!filtered.length} />}
            {can("assets", "add") && (
              <Button onClick={() => setForm({ open: true, asset: null })}>
                <Plus /> Add asset
              </Button>
            )}
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Total assets" value={assets.length} icon={Boxes} tone="navy" loading={q.isLoading} onClick={() => setStatus("")} />
        <StatCard label="Assigned" value={count("assigned")} icon={Users} tone="blue" loading={q.isLoading} onClick={() => setStatus("assigned")} />
        <StatCard label="Available" value={count("available")} icon={CheckCircle2} tone="green" loading={q.isLoading} onClick={() => setStatus("available")} />
        <StatCard label="Under repair" value={count("under_repair")} icon={Wrench} tone="amber" loading={q.isLoading} onClick={() => setStatus("under_repair")} />
        <StatCard label="Total value" value={fmtMoney(totalValue)} hint="Excludes retired & lost" icon={IndianRupee} tone="violet" loading={q.isLoading} />
      </div>

      <Tabs value={view} onValueChange={setView}>
        <TabsList className="mb-4">
          <TabsTrigger value="list">
            <LayoutList /> All assets
          </TabsTrigger>
          <TabsTrigger value="by-employee">
            <Users /> By employee
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list">
          <Section title="Asset register" description={`${filtered.length} of ${assets.length} asset(s)`} contentClassName="p-0">
            {filters}
            <DataTable
              columns={columns}
              rows={filtered}
              rowKey={(a) => a.id}
              loading={q.isLoading}
              error={q.error}
              onRetry={() => q.refetch()}
              onRowClick={canEdit ? (a) => setForm({ open: true, asset: a }) : undefined}
              empty={{
                title: anyFilter ? "No matching assets" : "No assets yet",
                description: anyFilter ? "Try clearing some filters." : "Add laptops, phones, tools and other equipment to start tracking custody.",
                icon: Package,
                action: !anyFilter && can("assets", "add") && (
                  <Button size="sm" onClick={() => setForm({ open: true, asset: null })}>
                    <Plus /> Add asset
                  </Button>
                ),
              }}
            />
          </Section>
        </TabsContent>

        <TabsContent value="by-employee">
          <Section title="Assets by employee" description={`${groups.length} employee(s) holding ${groups.reduce((s, g) => s + g.list.length, 0)} asset(s)`} contentClassName="p-0">
            {filters}
            {q.isLoading ? (
              <LoadingState />
            ) : q.error ? (
              <ErrorState error={q.error} retry={() => q.refetch()} />
            ) : !groups.length ? (
              <EmptyState icon={Users} title="No assigned assets" description={anyFilter ? "No assigned assets match these filters." : "Assets issued to employees will be grouped here."} />
            ) : (
              <div className="grid gap-4 p-4 md:grid-cols-2 2xl:grid-cols-3">
                {groups.map((g) => (
                  <div key={g.emp} className="rounded-xl border bg-card">
                    <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
                      <EmployeeCell id={g.emp} sub={`${L.dept(L.emp(g.emp)?.department_id)} · ${g.list.length} asset(s)`} />
                      <span className="text-sm font-semibold tabular">{fmtMoney(g.value)}</span>
                    </div>
                    <ul className="divide-y">
                      {g.list.map((a) => (
                        <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                          <div className="min-w-0">
                            <p className="truncate font-medium">{a.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              <span className="font-mono">{a.asset_code}</span>
                              {a.serial_number && ` · ${a.serial_number}`} · since {a.assigned_date ? fmtDate(a.assigned_date) : "—"}
                            </p>
                          </div>
                          {canEdit && (
                            <Button size="sm" variant="outline" className="h-7 shrink-0" onClick={() => setReturnFor(a)}>
                              <Undo2 /> Return
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </TabsContent>
      </Tabs>

      <FormDialog
        open={form.open}
        onOpenChange={(o) => setForm((s) => ({ ...s, open: o }))}
        title={editing ? `Edit ${editing.asset_code}` : "Add asset"}
        description={editing?.status === "assigned" ? `Currently with ${L.empName(editing.employee_id)}.` : "Record a company asset in the register."}
        fields={assetFields(editing)}
        initial={
          editing
            ? { ...editing }
            : { category: "laptop", condition: "new", status: "available", purchase_date: todayISO() }
        }
        submitText={editing ? "Save changes" : "Add asset"}
        wide
        onSubmit={async (v) => {
          await saveA.mutateAsync({ asset: editing, v });
        }}
      />

      <AssignDialog asset={assignFor} busy={assignA.isPending} onClose={() => setAssignFor(null)} onSubmit={(emp, date) => assignA.mutate({ a: assignFor!, emp, date })} />
      <ReturnDialog asset={returnFor} busy={returnA.isPending} custodian={L.empName(returnFor?.employee_id)} onClose={() => setReturnFor(null)} onSubmit={(condition, note) => returnA.mutate({ a: returnFor!, condition, note })} />
    </div>
  );
}

function AssignDialog({ asset, busy, onClose, onSubmit }: { asset: Asset | null; busy: boolean; onClose: () => void; onSubmit: (emp: string, date: string) => void }) {
  const [emp, setEmp] = useState<string | null>(null);
  const [date, setDate] = useState(todayISO());
  const [key, setKey] = useState<string | null>(null);
  if (asset && key !== asset.id) {
    setKey(asset.id);
    setEmp(null);
    setDate(todayISO());
  } else if (!asset && key !== null) setKey(null);
  const dateError = date > todayISO() ? "Assignment date cannot be in the future." : null;
  return (
    <Dialog open={!!asset} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Assign asset</DialogTitle>
          <DialogDescription>
            {asset?.asset_code} · {asset?.name}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Employee" required>
            <EmployeePicker value={emp} onChange={setEmp} filter={(e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status)} />
          </Field>
          <Field label="Handover date" required error={dateError}>
            <Input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button disabled={busy || !emp || !date || !!dateError} onClick={() => emp && onSubmit(emp, date)}>
            {busy ? "Assigning…" : "Assign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReturnDialog({ asset, busy, custodian, onClose, onSubmit }: { asset: Asset | null; busy: boolean; custodian: string; onClose: () => void; onSubmit: (c: Asset["condition"], note: string | null) => void }) {
  const [condition, setCondition] = useState<Asset["condition"]>("good");
  const [note, setNote] = useState("");
  const [key, setKey] = useState<string | null>(null);
  if (asset && key !== asset.id) {
    setKey(asset.id);
    setCondition(asset.condition === "new" ? "good" : asset.condition);
    setNote("");
  } else if (!asset && key !== null) setKey(null);
  return (
    <Dialog open={!!asset} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Return asset</DialogTitle>
          <DialogDescription>
            {asset?.asset_code} · {asset?.name} from {custodian}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Condition on return" required hint={condition === "damaged" ? "Damaged assets are moved to Under repair." : "The asset becomes Available for reassignment."}>
            <SelectField value={condition} onChange={(v) => setCondition(v as Asset["condition"])} options={ASSET_CONDITIONS} />
          </Field>
          <Field label="Note">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Accessories returned, damage details…" />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => onSubmit(condition, note.trim() || null)}>
            {busy ? "Saving…" : "Confirm return"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
