/** Advance Pay → Import: add many advances from a CSV or Excel list. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileInput } from "@/components/common/form";
import { useActor } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { ADVANCE_IMPORT_HEADERS, advanceTemplateCsv, parseAdvanceSheet, type AdvanceImportParse } from "@/lib/advance-import";
import { fmtDate, fmtMoney, fmtMonth } from "@/lib/format";
import { cn } from "@/lib/utils";
import { importAdvances, planAdvanceImport, type AdvanceImportResult } from "@/services/advances";

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([advanceTemplateCsv()], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "advance-pay-template.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AdvanceImportDialog({ onClose }: { onClose: () => void }) {
  const actor = useActor();
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<AdvanceImportParse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [step, setStep] = useState("");
  const [result, setResult] = useState<(AdvanceImportResult & { left: number }) | null>(null);

  const pick = async (f: File | null) => {
    setFile(f);
    setParsed(null);
    setParseError(null);
    if (!f) return;
    try {
      setParsed(parseAdvanceSheet(new Uint8Array(await f.arrayBuffer()), f.name));
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "Could not read the file.");
    }
  };
  const plan = useQuery({
    queryKey: ["advance_import_plan", file?.name, file?.size, file?.lastModified, parsed?.rows.length],
    queryFn: () => planAdvanceImport(actor, parsed!),
    enabled: !!parsed && !parsed.errors.length,
    staleTime: Infinity,
    gcTime: 0,
  });
  const rows = plan.data ?? [];
  const ready = rows.filter((r) => !r.skip);
  const skipped = rows.length - ready.length;
  const total = ready.reduce((a, r) => a + (r.amount ?? 0), 0);
  // Rows left out are counted now: the preview is checked again after the import.
  const run = useAction(() => importAdvances(actor, rows, setStep).then((r) => ({ ...r, left: skipped })), {
    success: (r) => `${r.advances} advance(s) imported · ${fmtMoney(r.amount)}`,
    onSuccess: (r) => setResult(r),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !run.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Import advances</DialogTitle>
          <DialogDescription>
            Upload a CSV or Excel file with one row per advance. Columns: {ADVANCE_IMPORT_HEADERS.join(", ")}. Dates as dd/mm/yyyy; Deduct from as Dec 2026 or 12/2026 (blank = the month it was paid); Installments blank = 1.
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
              <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" />
              <div className="text-sm">
                <p className="font-medium">{result.advances} advance(s) imported · {fmtMoney(result.amount)}</p>
                <p className="text-muted-foreground">
                  {result.entries} monthly deduction(s){result.slips ? ` · ${result.slips} payslip(s) recalculated` : ""}{result.failed ? ` · re-process payroll for ${result.failed} payslip(s)` : ""}
                  {result.left ? ` · ${result.left} row(s) left out` : ""}
                </p>
              </div>
            </div>
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1"><FileInput value={file} onChange={(f) => void pick(f as File | null)} accept=".csv,.xlsx,.xls" label="Choose CSV or Excel file" /></div>
              <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}><Download /> CSV template</Button>
            </div>
            {parseError && <p className="text-sm text-destructive">{parseError}</p>}
            {parsed?.errors.length ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{parsed.errors[0]}</p>
            ) : null}
            {parsed && !parsed.errors.length && (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Mini label="Rows" value={parsed.rows.length} />
                  <Mini label="To import" value={plan.isLoading ? "…" : ready.length} tone="text-emerald-700 dark:text-emerald-400" />
                  <Mini label="Amount" value={plan.isLoading ? "…" : fmtMoney(total)} />
                  <Mini label="Left out" value={plan.isLoading ? "…" : skipped} tone={skipped ? "text-amber-700 dark:text-amber-400" : undefined} />
                </div>
                {plan.error && <p className="text-sm text-destructive">{plan.error instanceof Error ? plan.error.message : "Could not check the file."}</p>}
                {rows.length > 0 && (
                  <div className="max-h-[45vh] overflow-auto rounded-lg border">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1.5 text-left font-medium">Line</th>
                          <th className="px-2 py-1.5 text-left font-medium">Employee</th>
                          <th className="px-2 py-1.5 text-right font-medium">Amount</th>
                          <th className="px-2 py-1.5 text-left font-medium">Paid on</th>
                          <th className="px-2 py-1.5 text-left font-medium">Deduct from</th>
                          <th className="px-2 py-1.5 text-right font-medium">Inst.</th>
                          <th className="px-2 py-1.5 text-left font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {rows.map((r) => (
                          <tr key={r.line} className={cn(r.skip && "bg-amber-50/60 text-muted-foreground dark:bg-amber-950/20")}>
                            <td className="px-2 py-1 tabular">{r.line}</td>
                            <td className="px-2 py-1">{r.employee ?? <span className="font-mono text-xs">{r.card || "—"}</span>}{r.remarks && <span className="block text-xs text-muted-foreground">{r.remarks}</span>}</td>
                            <td className="px-2 py-1 text-right tabular">{r.amount != null ? fmtMoney(r.amount) : "—"}</td>
                            <td className="px-2 py-1">{r.paid_on ? fmtDate(r.paid_on) : "—"}</td>
                            <td className="px-2 py-1">{r.deduct_month ? fmtMonth(r.deduct_month, true) : "—"}</td>
                            <td className="px-2 py-1 text-right tabular">{r.installments}</td>
                            <td className="px-2 py-1 text-xs">
                              {r.skip ? (
                                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="size-3.5" /> {r.skip}</span>
                              ) : (
                                <span className="text-emerald-700 dark:text-emerald-400">Ready{r.warning && <span className="block text-amber-700 dark:text-amber-400">{r.warning}</span>}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {run.isPending && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {step || "Working"}…</p>}
              </>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={run.isPending} onClick={onClose}>Cancel</Button>
              <Button disabled={!ready.length || run.isPending || plan.isLoading} onClick={() => run.mutate(undefined)}>
                {run.isPending ? <Loader2 className="animate-spin" /> : <Upload />} Import {ready.length} advance(s)
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Mini({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border bg-muted/20 px-3 py-2">
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className={cn("text-lg font-semibold tabular", tone)}>{value}</p>
    </div>
  );
}
