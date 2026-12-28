/** Payroll run → Salary sheet → Import: bring the company's monthly salary sheet into the run. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { FileInput } from "@/components/common/form";
import type { Payroll } from "@/data/types";
import { useActor } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { fmtMoney, fmtMonth } from "@/lib/format";
import { parseSalarySheet, type SalaryImportParse } from "@/lib/salary-sheet-import";
import { cn } from "@/lib/utils";
import { importSalarySheet, planSalaryImport, type SalaryImportResult } from "@/services/salary-import";

export function SalaryImportDialog({ run, onClose }: { run: Payroll; onClose: () => void }) {
  const actor = useActor();
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<SalaryImportParse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [opts, setOpts] = useState({ structures: true, statutory: true, classes: true, payType: true });
  const [step, setStep] = useState("");
  const [result, setResult] = useState<SalaryImportResult | null>(null);

  const pick = async (f: File | null) => {
    setFile(f);
    setParsed(null);
    setParseError(null);
    if (!f) return;
    try {
      setParsed(parseSalarySheet(await f.arrayBuffer()));
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "Could not read the file.");
    }
  };
  const plan = useQuery({
    queryKey: ["salary_import_plan", file?.name, file?.size, file?.lastModified, parsed?.rows.length],
    queryFn: () => planSalaryImport(actor, parsed!),
    enabled: !!parsed && !parsed.errors.length,
    staleTime: Infinity,
    gcTime: 0,
  });
  const wrongMonth = !!parsed?.month && parsed.month !== run.month;
  const run_ = useAction(() => importSalarySheet(actor, run, parsed!, opts, setStep), {
    success: (r) => `Salary sheet imported for ${r.matched} employee(s)`,
    onSuccess: (r) => setResult(r),
  });
  const p = plan.data;
  const blocked = !parsed || parsed.errors.length > 0 || wrongMonth || !p?.matched.length;

  return (
    <Dialog open onOpenChange={(o) => !o && !run_.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import salary sheet · {fmtMonth(run.month, true)}</DialogTitle>
          <DialogDescription>Upload the month's salary sheet (SALARY tab and the tailor WAGES tab). Rows are matched to employees by Card No.</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-3">
            <div className={cn("flex items-start gap-3 rounded-lg border p-4", result.same === result.compared ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40" : "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30")}>
              {result.same === result.compared ? <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" /> : <AlertTriangle className="mt-0.5 size-5 text-amber-600" />}
              <div className="text-sm">
                <p className="font-medium">
                  {result.same} of {result.compared} salary payable(s) equal to the sheet
                </p>
                <p className="text-muted-foreground">
                  {result.matched} employee(s) imported · {result.structures} salary revision(s) · {result.statutory} UAN / ESIC update(s) · {result.classes} class(es) · {result.payType} pay type(s)
                </p>
              </div>
            </div>
            {result.differences.length > 0 && (
              <div className="overflow-hidden rounded-lg border text-sm">
                <p className="border-b bg-muted/50 px-3 py-1.5 text-xs font-medium">Payable differs from the sheet</p>
                <table className="w-full">
                  <thead className="text-xs text-muted-foreground"><tr><th className="px-3 py-1 text-left font-medium">Card No</th><th className="px-3 py-1 text-right font-medium">HRMS</th><th className="px-3 py-1 text-right font-medium">Sheet</th></tr></thead>
                  <tbody className="divide-y">
                    {result.differences.slice(0, 25).map((d) => (
                      <tr key={d.card}><td className="px-3 py-1 font-mono text-xs">{d.card}</td><td className="px-3 py-1 text-right tabular">{fmtMoney(d.app)}</td><td className="px-3 py-1 text-right tabular">{fmtMoney(d.sheet)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {result.skipped.length > 0 && <Note title={`${result.skipped.length} employee(s) not in the payroll`} items={result.skipped.map((s) => `${s.name}: ${s.reason}`)} />}
            {result.unmatched.length > 0 && <Note title={`${result.unmatched.length} card number(s) have no matching employee`} items={[result.unmatched.join(", ")]} mono />}
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <FileInput value={file} onChange={(f) => void pick(f as File | null)} accept=".xlsx,.xls" label="Choose the salary sheet" />
            {parseError && <p className="text-sm text-destructive">{parseError}</p>}
            {parsed && (
              <>
                {(parsed.errors.length > 0 || wrongMonth) && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <p className="font-medium text-destructive">The sheet can't be imported into this run</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                      {parsed.errors.map((e) => <li key={e}>{e}</li>)}
                      {wrongMonth && <li>The sheet is for {fmtMonth(parsed.month!, true)}; this run is for {fmtMonth(run.month, true)}.</li>}
                    </ul>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Mini label="Month" value={parsed.month ? fmtMonth(parsed.month) : "—"} />
                  <Mini label="Rows" value={parsed.tabs.map((t) => t.rows).join(" + ") || 0} />
                  <Mini label="Matched" value={plan.isLoading ? "…" : p?.matched.length ?? 0} tone="text-emerald-700 dark:text-emerald-400" />
                  <Mini label="Not matched" value={plan.isLoading ? "…" : p?.unmatched.length ?? 0} tone={p?.unmatched.length ? "text-amber-700 dark:text-amber-400" : undefined} />
                </div>
                {p && p.unmatched.length > 0 && <Note title={`${p.unmatched.length} card number(s) have no matching employee — they are left out`} items={[p.unmatched.join(", ")]} mono />}
                {parsed.warnings.length > 0 && <Note title={`${parsed.warnings.length} warning(s)`} items={parsed.warnings.slice(0, 20)} />}
                {p && (
                  <div className="space-y-3 rounded-lg border p-3">
                    <p className="text-sm font-medium">Bring employee records in line with the sheet</p>
                    <Opt label={`Salary rate / Basic + VDA / HRA — ${p.structures.length} employee(s)`} hint={`A new salary structure from ${fmtMonth(run.month, true)} where the sheet's rates differ.`} checked={opts.structures} onChange={(v) => setOpts((o) => ({ ...o, structures: v }))} />
                    <Opt label={`UAN / ESIC no. — ${p.statutory.length} employee(s)`} hint='Decides PF and ESI ("EXMP." = exempt).' checked={opts.statutory} onChange={(v) => setOpts((o) => ({ ...o, statutory: v }))} />
                    <Opt label={`Class — ${p.classes.length} employee(s)`} hint="Skill level from the CLASS column (also used for bonus)." checked={opts.classes} onChange={(v) => setOpts((o) => ({ ...o, classes: v }))} />
                    <Opt label={`Monthly / piece-rate — ${p.payType.length} employee(s)`} hint="Employees on the tailor tab are paid by production." checked={opts.payType} onChange={(v) => setOpts((o) => ({ ...o, payType: v }))} />
                    <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                      {run.attendance_locked ? "" : "Attendance for the month will be locked. "}The payroll is processed, then each matched employee's working days, EL, CL, holidays, production, advance, arrear and any EPF / ESI typed by hand are put on the salary sheet. You can still change any of them afterwards.
                    </p>
                  </div>
                )}
                {run_.isPending && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {step || "Working"}…</p>}
              </>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={run_.isPending} onClick={onClose}>Cancel</Button>
              <Button disabled={blocked || run_.isPending} onClick={() => run_.mutate(undefined)}>
                {run_.isPending ? <Loader2 className="animate-spin" /> : <Upload />} Import {p?.matched.length ?? 0} employee(s)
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

function Opt({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function Note({ title, items, mono }: { title: string; items: string[]; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
      <p className="font-medium">{title}</p>
      <div className={cn("mt-1 max-h-28 space-y-0.5 overflow-y-auto text-xs break-words text-muted-foreground", mono && "font-mono")}>
        {items.map((x) => <p key={x}>{x}</p>)}
      </div>
    </div>
  );
}
