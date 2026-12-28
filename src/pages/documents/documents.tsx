import { useMemo, useState } from "react";
import { BadgeCheck, Check, Download, Eye, FileClock, FilePlus2, FileSignature, FileText, FolderOpen, MoreHorizontal, ShieldAlert, ShieldCheck, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeCell } from "@/components/common/employee";
import { ExportMenu } from "@/components/common/export-menu";
import { EmployeePicker, FormDialog, SearchInput, SelectField, type FieldDef } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { DocumentCategory, EmployeeDocument } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIVE_STATUSES, DOCUMENT_CATEGORIES, labelOf } from "@/lib/constants";
import { exportExcel } from "@/lib/excel";
import { fmtBytes, fmtDate, fmtMoney, todayISO, toISODate } from "@/lib/format";
import { downloadLetter, exportTablePdf } from "@/lib/pdf";
import { uploadDocument } from "@/services/employees";
import { deleteDocument, downloadFile, openFile, verifyDocument } from "@/services/modules";
import { cn } from "@/lib/utils";

const REQUIRED: { key: DocumentCategory; label: string }[] = [
  { key: "aadhaar", label: "Aadhaar" },
  { key: "pan", label: "PAN" },
  { key: "bank_proof", label: "Bank proof" },
  { key: "education", label: "Education" },
  { key: "photo", label: "Photo" },
];
const KEY_DOCS: DocumentCategory[] = ["aadhaar", "pan", "bank_proof"];

export function DocumentsPage() {
  return <DocumentWorkspace mode="admin" />;
}

export function MyDocumentsPage() {
  return <DocumentWorkspace mode="self" />;
}

function DocumentWorkspace({ mode }: { mode: "admin" | "self" }) {
  const { can, employee } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const confirm = useConfirm();

  const q = useRows("documents", { filters: mode === "self" ? [f.eq("employee_id", employee?.id ?? "__none__")] : [], order: [{ col: "created_at", asc: false }] });
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [verified, setVerified] = useState("");
  const [emp, setEmp] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>(ANY_PERIOD);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [letterOpen, setLetterOpen] = useState(false);

  const canAdd = mode === "self" || can("documents", "add");
  const canEdit = mode === "admin" && can("documents", "edit");
  const canDelete = (d: EmployeeDocument) => (mode === "admin" ? can("documents", "delete") : d.employee_id === employee?.id && !d.verified);

  const upload = useAction(
    (v: { employee_id: string; category: DocumentCategory; title: string; file: File }) => uploadDocument(actor, v.employee_id, { category: v.category, title: v.title, file: v.file }),
    { success: "Document uploaded" },
  );
  const verify = useAction((v: { id: string; verified: boolean }) => verifyDocument(actor, v.id, v.verified), { success: (_r, a) => (a.verified ? "Document verified" : "Verification removed") });
  const remove = useAction((d: EmployeeDocument) => deleteDocument(d.id, d.file_path), { success: "Document deleted" });

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return q.rows.filter((d) => {
      if (category && d.category !== category) return false;
      if (verified === "yes" && !d.verified) return false;
      if (verified === "no" && d.verified) return false;
      if (emp && d.employee_id !== emp) return false;
      if (!inPeriod(d.created_at, period)) return false;
      if (t && !`${d.title} ${d.file_name} ${L.empName(d.employee_id)} ${L.emp(d.employee_id)?.employee_code ?? ""}`.toLowerCase().includes(t)) return false;
      return true;
    });
  }, [q.rows, search, category, verified, emp, period, L]);

  const activeEmployees = useMemo(() => L.directory.filter((e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status)), [L.directory]);
  const docIndex = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const d of q.rows) {
      const s = m.get(d.employee_id) ?? new Set<string>();
      s.add(d.category);
      m.set(d.employee_id, s);
    }
    return m;
  }, [q.rows]);
  const missingKey = activeEmployees.filter((e) => KEY_DOCS.some((k) => !docIndex.get(e.id)?.has(k)));

  const view = async (d: EmployeeDocument) => {
    try {
      await openFile("documents", d.file_path);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const download = async (d: EmployeeDocument) => {
    try {
      await downloadFile("documents", d.file_path, d.file_name);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const columns: Column<EmployeeDocument>[] = [
    { key: "emp", header: "Employee", cell: (d) => <EmployeeCell id={d.employee_id} />, sort: (d) => L.empName(d.employee_id), hidden: mode === "self" },
    {
      key: "title",
      header: "Document",
      cell: (d) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-brand-blue">
            <FileText className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate font-medium">{d.title}</p>
            <p className="truncate text-xs text-muted-foreground">{d.file_name}</p>
          </div>
        </div>
      ),
      sort: (d) => d.title,
    },
    { key: "cat", header: "Category", cell: (d) => labelOf(DOCUMENT_CATEGORIES, d.category), sort: (d) => d.category },
    { key: "size", header: "Size", cell: (d) => <span className="tabular text-muted-foreground">{fmtBytes(d.size_bytes)}</span>, sort: (d) => d.size_bytes ?? 0 },
    { key: "uploaded", header: "Uploaded", cell: (d) => fmtDate(d.created_at.slice(0, 10)), sort: (d) => d.created_at },
    { key: "verified", header: "Status", cell: (d) => (d.verified ? <StatusBadge status="verified" label="Verified" /> : <StatusBadge status="pending" label="Pending" />), sort: (d) => (d.verified ? 1 : 0) },
    {
      key: "actions",
      header: "",
      className: "w-[120px] text-right",
      cell: (d) => (
        <div className="flex items-center justify-end gap-1">
          <Button variant="ghost" size="icon-sm" onClick={() => view(d)} aria-label={`View ${d.title}`}>
            <Eye />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={() => download(d)} aria-label={`Download ${d.title}`}>
            <Download />
          </Button>
          {(canEdit || canDelete(d)) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="More actions">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canEdit && (
                  <DropdownMenuItem onClick={() => verify.mutate({ id: d.id, verified: !d.verified })}>
                    {d.verified ? <X /> : <BadgeCheck />} {d.verified ? "Mark unverified" : "Verify document"}
                  </DropdownMenuItem>
                )}
                {canEdit && canDelete(d) && <DropdownMenuSeparator />}
                {canDelete(d) && (
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={async () => {
                      if (await confirm({ title: "Delete document?", description: `"${d.title}" and its file will be removed permanently.`, destructive: true, confirmText: "Delete" })) remove.mutate(d);
                    }}
                  >
                    <Trash2 /> Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ),
    },
  ];

  const exportDocs = () =>
    rows.map((d) => ({
      "Employee ID": L.emp(d.employee_id)?.employee_code ?? "",
      Employee: L.empName(d.employee_id),
      Department: L.dept(L.emp(d.employee_id)?.department_id),
      Title: d.title,
      Category: labelOf(DOCUMENT_CATEGORIES, d.category),
      "File name": d.file_name,
      Uploaded: fmtDate(d.created_at.slice(0, 10)),
      Verified: d.verified ? "Yes" : "No",
      "Verified on": d.verified_at ? fmtDate(d.verified_at.slice(0, 10)) : "",
    }));

  const complianceRows = () =>
    activeEmployees.map((e) => {
      const have = docIndex.get(e.id);
      const row: Record<string, string> = { "Employee ID": e.employee_code, Employee: e.full_name, Department: L.dept(e.department_id) };
      for (const r of REQUIRED) row[r.label] = have?.has(r.key) || (r.key === "photo" && e.photo_url) ? "Yes" : "Missing";
      return row;
    });

  const uploadFields: FieldDef[] = [
    ...(mode === "admin" ? [{ name: "employee_id", label: "Employee", type: "employee", required: true, span: 2 } as FieldDef] : []),
    { name: "category", label: "Category", type: "select", options: DOCUMENT_CATEGORIES, required: true },
    { name: "title", label: "Title", type: "text", placeholder: "Defaults to the category name" },
    { name: "file", label: "File", type: "file", required: true, span: 2, accept: "image/*,.pdf,.doc,.docx", hint: "PDF, image or Word document, up to 10 MB" },
  ];

  const table = (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:flex-wrap lg:items-center">
        <SearchInput value={search} onChange={setSearch} placeholder="Search title, file or employee…" className="lg:w-72" />
        {mode === "admin" && <EmployeePicker value={emp} onChange={setEmp} placeholder="All employees" className="lg:w-56" />}
        <SelectField value={category} onChange={setCategory} options={DOCUMENT_CATEGORIES} allLabel="All categories" className="lg:w-52" />
        <SelectField
          value={verified}
          onChange={setVerified}
          options={[
            { value: "yes", label: "Verified" },
            { value: "no", label: "Pending verification" },
          ]}
          allLabel="Any status"
          className="lg:w-48"
        />
        <PeriodFilter value={period} onChange={setPeriod} noun="Uploaded" />
      </div>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(d) => d.id}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={{ title: "No documents found", description: canAdd ? "Upload a document to get started." : undefined, icon: FolderOpen }}
      />
    </Card>
  );

  return (
    <div>
      <PageHeader
        title={mode === "self" ? "My Documents" : "Document Management"}
        description={mode === "self" ? "Your identity, education and employment documents." : "Employee documents, verification and compliance tracking."}
        icon={FolderOpen}
        actions={
          <>
            {mode === "admin" && can("documents", "export") && (
              <ExportMenu
                entity="documents"
                onExcel={() => exportExcel(`documents-${todayISO()}`, [{ name: "Documents", rows: exportDocs() }, { name: "Compliance", rows: complianceRows() }])}
                onPdf={() => {
                  const r = exportDocs();
                  exportTablePdf({ filename: `documents-${todayISO()}`, title: "Document Register", subtitle: fmtDate(todayISO()), company: actor.company, columns: Object.keys(r[0] ?? { Title: "" }), rows: r.map((x) => Object.values(x)), landscape: true });
                }}
              />
            )}
            {mode === "admin" && can("documents", "add") && (
              <Button variant="outline" onClick={() => setLetterOpen(true)}>
                <FileSignature /> Generate letter
              </Button>
            )}
            {canAdd && (
              <Button onClick={() => setUploadOpen(true)}>
                <Upload /> Upload document
              </Button>
            )}
          </>
        }
      />

      {mode === "admin" ? (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Total documents" value={q.rows.length} icon={FileText} tone="blue" loading={q.isLoading} />
            <StatCard label="Verified" value={q.rows.filter((d) => d.verified).length} icon={ShieldCheck} tone="green" loading={q.isLoading} />
            <StatCard label="Pending verification" value={q.rows.filter((d) => !d.verified).length} icon={FileClock} tone="amber" loading={q.isLoading} onClick={() => setVerified(verified === "no" ? "" : "no")} hint="Click to filter" />
            <StatCard label="Missing Aadhaar/PAN/Bank" value={missingKey.length} icon={ShieldAlert} tone="red" loading={q.isLoading} hint="Active employees" />
          </div>
          <Tabs defaultValue="all">
            <TabsList className="mb-4">
              <TabsTrigger value="all">All documents</TabsTrigger>
              <TabsTrigger value="compliance">Compliance</TabsTrigger>
            </TabsList>
            <TabsContent value="all">{table}</TabsContent>
            <TabsContent value="compliance">
              <ComplianceMatrix employees={activeEmployees} docIndex={docIndex} loading={q.isLoading} error={q.error} onExport={() => exportExcel(`document-compliance-${todayISO()}`, [{ name: "Compliance", rows: complianceRows() }])} />
            </TabsContent>
          </Tabs>
        </>
      ) : (
        <>
          <MyChecklist have={docIndex.get(employee?.id ?? "") ?? new Set()} hasPhoto={!!employee?.photo_url} />
          {table}
        </>
      )}

      <FormDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        title="Upload document"
        description={mode === "self" ? "HR will verify the document after upload." : undefined}
        fields={uploadFields}
        initial={{ category: "other" }}
        submitText="Upload"
        onSubmit={async (v) => {
          const employeeId = mode === "self" ? employee?.id : v.employee_id;
          if (!employeeId) throw new Error("No employee");
          await upload.mutateAsync({ employee_id: employeeId, category: v.category, title: v.title || labelOf(DOCUMENT_CATEGORIES, v.category), file: v.file as File });
        }}
      />
      {mode === "admin" && <LetterDialog open={letterOpen} onOpenChange={setLetterOpen} />}
    </div>
  );
}

function MyChecklist({ have, hasPhoto }: { have: Set<string>; hasPhoto: boolean }) {
  return (
    <Section title="Document checklist" description="Keep your key documents on file." className="mb-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {REQUIRED.map((r) => {
          const ok = have.has(r.key) || (r.key === "photo" && hasPhoto);
          return (
            <div key={r.key} className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-sm", ok ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/20 dark:bg-emerald-500/5" : "border-dashed")}>
              {ok ? <Check className="size-4 text-emerald-600" /> : <FilePlus2 className="size-4 text-muted-foreground" />}
              <span className={cn(!ok && "text-muted-foreground")}>{r.label}</span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function ComplianceMatrix({ employees, docIndex, loading, error, onExport }: { employees: ReturnType<typeof useLookups>["directory"]; docIndex: Map<string, Set<string>>; loading: boolean; error: unknown; onExport: () => void }) {
  const L = useLookups();
  const [dept, setDept] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  type Row = (typeof employees)[number];
  const has = (e: Row, k: DocumentCategory) => !!docIndex.get(e.id)?.has(k) || (k === "photo" && !!e.photo_url);
  const rows = employees.filter((e) => (!dept || e.department_id === dept) && (!onlyMissing || REQUIRED.some((r) => !has(e, r.key))));
  const total = employees.length * REQUIRED.length;
  const filled = employees.reduce((a, e) => a + REQUIRED.filter((r) => has(e, r.key)).length, 0);
  const columns: Column<Row>[] = [
    { key: "emp", header: "Employee", cell: (e) => <EmployeeCell id={e.id} />, sort: (e) => e.full_name },
    { key: "dept", header: "Department", cell: (e) => L.dept(e.department_id), sort: (e) => L.dept(e.department_id) },
    ...REQUIRED.map((r) => ({
      key: r.key,
      header: r.label,
      className: "text-center",
      headerClassName: "text-center",
      cell: (e: Row) =>
        has(e, r.key) ? (
          <span className="inline-flex size-6 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" aria-label="Available">
            <Check className="size-3.5" />
          </span>
        ) : (
          <span className="inline-flex size-6 items-center justify-center rounded-full bg-red-100 text-red-600 dark:bg-red-500/15 dark:text-red-300" aria-label="Missing">
            <X className="size-3.5" />
          </span>
        ),
      sort: (e: Row) => (has(e, r.key) ? 1 : 0),
    })),
    { key: "score", header: "Complete", cell: (e) => `${REQUIRED.filter((r) => has(e, r.key)).length}/${REQUIRED.length}`, sort: (e) => REQUIRED.filter((r) => has(e, r.key)).length },
  ];
  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
        <div className="mr-auto">
          <p className="text-sm font-semibold">Document compliance</p>
          <p className="text-xs text-muted-foreground">{total ? Math.round((filled / total) * 100) : 0}% of required documents on file across {employees.length} active employees</p>
        </div>
        <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" className="sm:w-48" />
        <Button variant={onlyMissing ? "secondary" : "outline"} onClick={() => setOnlyMissing(!onlyMissing)}>
          <ShieldAlert /> {onlyMissing ? "Showing gaps" : "Only gaps"}
        </Button>
        <Button variant="outline" onClick={onExport}>
          <Download /> Export
        </Button>
      </div>
      <DataTable columns={columns} rows={rows} rowKey={(e) => e.id} loading={loading} error={error} dense empty={{ title: "Everyone is compliant", icon: ShieldCheck }} />
    </Card>
  );
}

const LETTERS = [
  { value: "experience", label: "Experience letter" },
  { value: "relieving", label: "Relieving letter" },
  { value: "salary", label: "Salary certificate" },
  { value: "employment", label: "Employment verification" },
];

function LetterDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { company, user, canSeeSalary } = useAuth();
  const L = useLookups();
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Generate HR letter"
      description="Creates a ready-to-sign PDF on company letterhead."
      fields={[
        { name: "employee_id", label: "Employee", type: "employee", required: true, span: 2 },
        { name: "type", label: "Letter type", type: "select", options: canSeeSalary ? LETTERS : LETTERS.filter((l) => l.value !== "salary"), required: true, span: 2 },
        { name: "signatory", label: "Signatory", type: "text", span: 2, placeholder: "e.g. HR Manager" },
      ]}
      initial={{ type: "employment", signatory: user?.full_name ? `${user.full_name}, HR` : "" }}
      submitText="Download PDF"
      onSubmit={async (v) => {
        const e = await db.get("employees", v.employee_id);
        if (!e) {
          toast.error("Employee not found");
          throw new Error("not found");
        }
        const title = e.gender === "female" ? "Ms." : e.gender === "male" ? "Mr." : "";
        const desig = L.desig(e.designation_id);
        const dept = L.dept(e.department_id);
        const name = `${title} ${e.full_name}`.trim();
        const pron = e.gender === "female" ? ["She", "her"] : e.gender === "male" ? ["He", "his"] : ["They", "their"];
        let body: string[];
        if (v.type === "experience" || v.type === "relieving") {
          const to = e.date_of_exit ? fmtDate(e.date_of_exit, "long") : "the present date";
          body =
            v.type === "experience"
              ? [
                  `This is to certify that ${name} (Employee ID ${e.employee_code}) was employed with ${company?.name} as ${desig} in the ${dept} department from ${fmtDate(e.date_of_joining, "long")} to ${to}.`,
                  `During ${pron[1]} tenure, ${pron[0].toLowerCase()} discharged ${pron[1]} duties sincerely and diligently. We found ${pron[1] === "their" ? "them" : pron[1] === "her" ? "her" : "him"} hardworking and honest.`,
                  `We wish ${pron[1] === "their" ? "them" : pron[1] === "her" ? "her" : "him"} every success in future endeavours.`,
                ]
              : [
                  `This is to confirm that ${name} (Employee ID ${e.employee_code}), ${desig}, ${dept}, has been relieved from the services of ${company?.name} with effect from the close of business on ${to}.`,
                  `${pron[0]} ${pron[0] === "They" ? "have" : "has"} completed all exit formalities, including handover and clearance of company assets and dues.`,
                ];
        } else if (v.type === "salary") {
          const { rows } = await db.list("salary_structures", { filters: [f.eq("employee_id", e.id), f.eq("is_current", true)] });
          const s = rows[0];
          if (!s) {
            toast.error("No salary structure on file for this employee");
            throw new Error("no salary");
          }
          body = [
            `This is to certify that ${name} (Employee ID ${e.employee_code}) is employed with ${company?.name} as ${desig} in the ${dept} department since ${fmtDate(e.date_of_joining, "long")}.`,
            `${pron[0]} currently draw${pron[0] === "They" ? "" : "s"} a gross monthly salary of ${fmtMoney(s.gross_monthly).replace("₹", "Rs. ")} (annual CTC ${fmtMoney(s.ctc_annual).replace("₹", "Rs. ")}).`,
            "This certificate is issued on the request of the employee for whatever purpose it may serve.",
          ];
        } else {
          body = [
            `This is to certify that ${name} (Employee ID ${e.employee_code}) is employed with ${company?.name} as ${desig} in the ${dept} department since ${fmtDate(e.date_of_joining, "long")}.`,
            `${pron[0]} ${pron[0] === "They" ? "are" : "is"} a ${e.employment_type.replace(/_/g, "-")} employee and ${pron[1]} current employment status is "${e.status.replace(/_/g, " ")}".`,
            "This letter is issued on the request of the employee.",
          ];
        }
        const label = LETTERS.find((l) => l.value === v.type)?.label ?? "Letter";
        downloadLetter({ company, title: label, to: name, body, filename: `${label.replace(/\s+/g, "-")}-${e.employee_code}-${toISODate(new Date())}.pdf`, signatory: v.signatory || undefined });
        toast.success(`${label} generated`);
      }}
    />
  );
}
