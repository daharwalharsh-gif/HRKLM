import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload, XCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { SelectField } from "@/components/common/form";
import { db } from "@/data";
import { useActor } from "@/hooks/use-auth";
import { exportExcel, readExcel, type ParsedSheet } from "@/lib/excel";
import { IMPORT_FIELDS, autoMap, mapRows, type ImportField } from "@/lib/import-map";
import { cn } from "@/lib/utils";
import { importEmployees, type ImportSummary } from "@/services/import";

type Step = "upload" | "map" | "review" | "running" | "done";

const TEMPLATE_HEADERS = [
  "Emp ID", "Employee Name", "Father Name / Husband Name", "Mother Name", "DOB", "DOJ", "Marital Status", "Gender", "PHONE NO", "Email", "PRAMENENT ADD",
  "Current Address", "DEPARTMENT", "SUB DEPARTMENT", "DESIGNATION", "Branch", "Reporting Manager", "Blood Group", "AADHAR NO", "PAN NUMBER", "Education",
  "Skill Level", "SALARY TYPE", "SALARY", "BASIC +VDA RATE", "HRA", "OTHER AL", "SB Account No.", "IFSC CODE", "BANK NAME", "UAN No", "ESIC No", "Gratuity",
  "Working Status",
];

export function ImportEmployeesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const actor = useActor();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("upload");
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<Record<string, ImportField | "">>({});
  const [opts, setOpts] = useState({ keepCodes: true, createMasters: true, updateExisting: false, initLeave: true });
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setStep("upload");
    setSheet(null);
    setMapping({});
    setResult(null);
    setProgress(0);
    setFileName("");
  };

  const records = useMemo(
    () => (sheet ? mapRows(sheet.rows, mapping, { prefix: actor.company.employee_code_prefix, padding: actor.company.employee_code_padding, keepCodes: opts.keepCodes }) : []),
    [sheet, mapping, actor.company, opts.keepCodes],
  );
  const valid = records.filter((r) => !r.errors.length);
  const invalid = records.filter((r) => r.errors.length);
  const warned = records.filter((r) => r.warnings.length);
  const mappedCount = Object.values(mapping).filter(Boolean).length;
  const hasName = Object.values(mapping).includes("full_name");
  const hasDoj = Object.values(mapping).includes("date_of_joining");

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const s = await readExcel(file);
      if (!s.rows.length) throw new Error("No data rows found in the first sheet.");
      setSheet(s);
      setMapping(autoMap(s.headers));
      setFileName(file.name);
      setStep("map");
    } catch (e) {
      toast.error((e as Error).message || "Could not read the file");
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setStep("running");
    try {
      const r = await importEmployees(actor, records, opts, (d, t) => setProgress(Math.round((d / t) * 100)));
      setResult(r);
      setStep("done");
      await db.flush?.();
      await qc.invalidateQueries();
      toast.success(`Import complete: ${r.created} created, ${r.updated} updated`);
    } catch (e) {
      toast.error((e as Error).message);
      setStep("review");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (step === "running") return;
        onOpenChange(o);
        if (!o) setTimeout(reset, 200);
      }}
    >
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="size-5 text-emerald-600" /> Import employees from Excel
          </DialogTitle>
          <DialogDescription>
            Works with your existing employee master: Employee IDs, personal, employment, salary, bank and statutory columns are recognised automatically.
          </DialogDescription>
        </DialogHeader>

        <ol className="flex gap-2 text-xs">
          {(["upload", "map", "review", "done"] as const).map((s, i) => {
            const idx = ["upload", "map", "review", "running", "done"].indexOf(step);
            const me = ["upload", "map", "review", "done"].indexOf(s);
            return (
              <li key={s} className={cn("flex-1 rounded-full px-3 py-1 text-center font-medium", (idx >= me && !(s === "done" && step !== "done")) || (s === "review" && step === "running") ? "bg-brand-blue text-white" : "bg-muted text-muted-foreground")}>
                {i + 1}. {s === "upload" ? "Upload" : s === "map" ? "Map columns" : s === "review" ? "Validate" : "Done"}
              </li>
            );
          })}
        </ol>

        {step === "upload" && (
          <div className="space-y-4">
            <label
              className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-input bg-muted/30 px-6 py-14 text-center transition hover:border-brand-blue hover:bg-secondary"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void onFile(e.dataTransfer.files[0]);
              }}
            >
              {busy ? <Loader2 className="size-8 animate-spin text-brand-blue" /> : <Upload className="size-8 text-brand-blue" />}
              <div>
                <p className="font-medium">Drop your .xlsx / .xls / .csv file here or click to browse</p>
                <p className="mt-1 text-sm text-muted-foreground">The first sheet is read; the header row is detected automatically.</p>
              </div>
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
            <Button variant="outline" onClick={() => exportExcel("employee-import-template", [{ name: "Employees", rows: [Object.fromEntries(TEMPLATE_HEADERS.map((h) => [h, ""]))] }])}>
              <Download /> Download template
            </Button>
          </div>
        )}

        {step === "map" && sheet && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{fileName}</span> · {sheet.rows.length} rows · {mappedCount} of {sheet.headers.length} columns mapped. Unmapped columns are kept as custom fields.
            </p>
            {(!hasName || !hasDoj) && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">Map at least the employee name and date of joining columns.</p>
            )}
            <div className="scrollbar-thin max-h-[48vh] overflow-y-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted">
                  <tr className="text-left text-xs text-muted-foreground uppercase">
                    <th className="px-3 py-2">Column in file</th>
                    <th className="px-3 py-2">Sample</th>
                    <th className="px-3 py-2">Maps to</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.headers.map((h) => (
                    <tr key={h} className="border-t">
                      <td className="px-3 py-1.5 font-medium">{h}</td>
                      <td className="max-w-[220px] truncate px-3 py-1.5 text-muted-foreground">{sheet.rows.find((r) => r[h])?.[h] ? "••••" + String(sheet.rows.find((r) => r[h])?.[h]).slice(-4) : "—"}</td>
                      <td className="px-3 py-1.5">
                        <SelectField
                          size="sm"
                          value={mapping[h]}
                          onChange={(v) => setMapping({ ...mapping, [h]: v as ImportField })}
                          noneLabel="— Keep as custom field —"
                          options={IMPORT_FIELDS.map((x) => ({ value: x.field, label: x.label }))}
                          className="w-56"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">Samples are masked to protect personal data.</p>
          </div>
        )}

        {step === "review" && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border bg-emerald-50 p-3 dark:bg-emerald-500/10"><p className="text-xs text-emerald-700 dark:text-emerald-300">Ready to import</p><p className="text-2xl font-semibold text-emerald-700 dark:text-emerald-300">{valid.length}</p></div>
              <div className="rounded-xl border bg-amber-50 p-3 dark:bg-amber-500/10"><p className="text-xs text-amber-700 dark:text-amber-300">With warnings</p><p className="text-2xl font-semibold text-amber-700 dark:text-amber-300">{warned.length}</p></div>
              <div className="rounded-xl border bg-red-50 p-3 dark:bg-red-500/10"><p className="text-xs text-red-700 dark:text-red-300">Will be skipped</p><p className="text-2xl font-semibold text-red-700 dark:text-red-300">{invalid.length}</p></div>
            </div>
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              {[
                ["keepCodes", "Keep Employee IDs exactly as written in the sheet (no prefix or zero-padding)"],
                ["createMasters", "Create missing departments, designations and branches automatically"],
                ["updateExisting", "Update employees whose Employee ID already exists (otherwise they are skipped)"],
                ["initLeave", "Allocate pro-rated leave balances for the current year"],
              ].map(([k, label]) => (
                <label key={k} className="flex items-center gap-2">
                  <Checkbox checked={opts[k as keyof typeof opts]} onCheckedChange={(c) => setOpts({ ...opts, [k]: !!c })} />
                  {label}
                </label>
              ))}
            </div>
            {(invalid.length > 0 || warned.length > 0) && (
              <div className="scrollbar-thin max-h-[34vh] overflow-y-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground uppercase">
                    <tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Employee</th><th className="px-3 py-2">Issues</th></tr>
                  </thead>
                  <tbody>
                    {[...invalid, ...warned.filter((w) => !w.errors.length)].slice(0, 200).map((r) => (
                      <tr key={r.row} className="border-t align-top">
                        <td className="px-3 py-1.5 tabular">{r.row}</td>
                        <td className="px-3 py-1.5">{r.employee.full_name || "—"} <span className="text-xs text-muted-foreground">{r.employee.employee_code}</span></td>
                        <td className="px-3 py-1.5">
                          {r.errors.map((e) => <p key={e} className="flex items-center gap-1 text-red-600"><XCircle className="size-3.5 shrink-0" />{e}</p>)}
                          {r.warnings.map((e) => <p key={e} className="flex items-center gap-1 text-amber-600"><AlertTriangle className="size-3.5 shrink-0" />{e}</p>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {step === "running" && (
          <div className="space-y-3 py-10 text-center">
            <Loader2 className="mx-auto size-8 animate-spin text-brand-blue" />
            <p className="font-medium">Importing {valid.length} employees…</p>
            <Progress value={progress} className="mx-auto max-w-md" />
            <p className="text-sm text-muted-foreground">{progress}% · creating profiles, salary structures, bank details and leave balances</p>
          </div>
        )}

        {step === "done" && result && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl bg-emerald-50 p-4 dark:bg-emerald-500/10">
              <CheckCircle2 className="size-8 text-emerald-600" />
              <div>
                <p className="font-semibold">Import finished</p>
                <p className="text-sm text-muted-foreground">
                  {result.created} created · {result.updated} updated · {result.skipped} skipped · {result.failed.length} with errors
                </p>
              </div>
            </div>
            {result.mastersCreated.length > 0 && <p className="text-sm text-muted-foreground">Created masters: {result.mastersCreated.join(", ")}</p>}
            {result.failed.length > 0 && (
              <div className="scrollbar-thin max-h-[30vh] overflow-y-auto rounded-lg border text-sm">
                {result.failed.map((x) => (
                  <p key={x.row} className="border-b px-3 py-1.5 last:border-0">Row {x.row} · {x.name}: <span className="text-red-600">{x.error}</span></p>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {step === "map" && (
            <>
              <Button variant="outline" onClick={reset}>Back</Button>
              <Button disabled={!hasName || !hasDoj} onClick={() => setStep("review")}>Validate {sheet?.rows.length} rows</Button>
            </>
          )}
          {step === "review" && (
            <>
              <Button variant="outline" onClick={() => setStep("map")}>Back</Button>
              <Button disabled={!valid.length} onClick={run}>
                <Upload /> Import {valid.length} employees
              </Button>
            </>
          )}
          {step === "done" && (
            <Button onClick={() => { onOpenChange(false); setTimeout(reset, 200); }}>Close</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
