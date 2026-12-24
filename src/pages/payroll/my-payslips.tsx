import { useMemo, useState } from "react";
import { Eye, FileDown, Landmark, ReceiptIndianRupee, ShieldCheck, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, InfoGrid, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { f } from "@/data";
import type { Payslip } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { PAYMENT_MODES, PAYROLL_STATUSES, labelOf } from "@/lib/constants";
import { fmtDate, fmtMoney, fmtMonth, maskTail } from "@/lib/format";
import { PayslipDetail, downloadSlipPdf } from "./payroll-run";

export function MyPayslipsPage() {
  const { employee, company } = useAuth();
  const L = useLookups();
  const me = employee?.id ?? "__none__";
  const slipsQ = useRows("payslips", { filters: [f.eq("employee_id", me)], order: [{ col: "month", asc: false }] }, !!employee);
  const structQ = useRows("salary_structures", { filters: [f.eq("employee_id", me), f.eq("is_current", true)] }, !!employee);
  const finQ = useRows("employee_financials", { filters: [f.eq("employee_id", me)] }, !!employee);

  // Only published payslips (RLS enforces this server-side too).
  const slips = useMemo(() => slipsQ.rows.filter((s) => s.status === "approved" || s.status === "paid"), [slipsQ.rows]);
  const years = useMemo(() => [...new Set(slips.map((s) => s.month.slice(0, 4)))].sort().reverse(), [slips]);
  const [year, setYear] = useState("");
  const activeYear = year || years[0] || String(new Date().getFullYear());
  const inYear = slips.filter((s) => s.month.startsWith(activeYear));
  const ytd = {
    gross: inYear.reduce((a, s) => a + s.gross_earnings, 0),
    ded: inYear.reduce((a, s) => a + s.total_deductions, 0),
    net: inYear.reduce((a, s) => a + s.net_pay, 0),
  };
  const [view, setView] = useState<Payslip | null>(null);
  const st = structQ.rows[0];
  const fin = finQ.rows[0];

  const download = (s: Payslip) => downloadSlipPdf(s, company, L).catch((e) => toast.error((e as Error).message));

  return (
    <div>
      <PageHeader
        title="My Payslips"
        icon={Wallet}
        description="Download monthly payslips and review your salary structure."
        actions={years.length > 1 && <SelectField value={activeYear} onChange={setYear} options={years.map((y) => ({ value: y, label: `Year ${y}` }))} className="w-36" />}
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label={`Payslips · ${activeYear}`} value={inYear.length} icon={ReceiptIndianRupee} tone="blue" loading={slipsQ.isLoading} />
        <StatCard label="Gross earnings (YTD)" value={fmtMoney(ytd.gross)} icon={Wallet} tone="navy" loading={slipsQ.isLoading} />
        <StatCard label="Deductions (YTD)" value={fmtMoney(ytd.ded)} icon={ShieldCheck} tone="amber" loading={slipsQ.isLoading} />
        <StatCard label="Net received (YTD)" value={fmtMoney(ytd.net)} icon={Landmark} tone="green" loading={slipsQ.isLoading} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Section title="Payslips" description={`Published payslips for ${activeYear}`}>
          {slipsQ.isLoading ? (
            <LoadingState />
          ) : slipsQ.error ? (
            <ErrorState error={slipsQ.error} retry={() => slipsQ.refetch()} />
          ) : !inYear.length ? (
            <EmptyState icon={ReceiptIndianRupee} title="No payslips yet" description="Payslips appear here once payroll for a month is approved." />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {inYear.map((s) => (
                <div key={s.id} className="card-hover group rounded-xl border bg-card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-muted-foreground uppercase">{fmtMonth(s.month)}</p>
                      <p className="mt-1 text-xl font-semibold tabular">{fmtMoney(s.net_pay)}</p>
                      <p className="text-[11px] text-muted-foreground">Net pay</p>
                    </div>
                    <StatusBadge status={s.status} label={labelOf(PAYROLL_STATUSES, s.status)} />
                  </div>
                  <dl className="mt-3 grid grid-cols-3 gap-2 border-t pt-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Gross</dt>
                      <dd className="font-medium tabular">{fmtMoney(s.gross_earnings)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Deductions</dt>
                      <dd className="font-medium tabular">{fmtMoney(s.total_deductions)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Paid days</dt>
                      <dd className="font-medium tabular">
                        {s.payable_days}/{s.days_in_month}
                      </dd>
                    </div>
                  </dl>
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => setView(s)}>
                      <Eye /> View
                    </Button>
                    <Button size="sm" className="flex-1" onClick={() => download(s)}>
                      <FileDown /> PDF
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>

        <div className="space-y-6">
          <Section title="Current salary structure" description={st ? `Effective ${fmtDate(st.effective_from)}` : undefined}>
            {structQ.isLoading ? (
              <LoadingState />
            ) : !st ? (
              <p className="text-sm text-muted-foreground">No salary structure is visible for your profile yet.</p>
            ) : (
              <dl className="space-y-2 text-sm">
                {(
                  [
                    ["Basic + VDA", st.basic],
                    ["HRA", st.hra],
                    ["Conveyance", st.conveyance],
                    ["Special allowance", st.special_allowance],
                    ["Other allowances", st.other_allowances],
                  ] as [string, number][]
                )
                  .filter(([, v]) => v > 0)
                  .map(([k, v]) => (
                    <div key={k} className="flex justify-between">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="tabular">{fmtMoney(v)}</dd>
                    </div>
                  ))}
                <div className="flex justify-between border-t pt-2 font-medium">
                  <dt>Gross / month</dt>
                  <dd className="tabular">{fmtMoney(st.gross_monthly)}</dd>
                </div>
                {(
                  [
                    ["PF", st.pf_employee],
                    ["ESI", st.esi_employee],
                    ["Professional tax", st.professional_tax],
                    ["TDS", st.tds],
                  ] as [string, number][]
                )
                  .filter(([, v]) => v > 0)
                  .map(([k, v]) => (
                    <div key={k} className="flex justify-between text-muted-foreground">
                      <dt>{k}</dt>
                      <dd className="tabular">− {fmtMoney(v)}</dd>
                    </div>
                  ))}
                <div className="flex justify-between border-t pt-2 font-semibold text-emerald-700 dark:text-emerald-400">
                  <dt>Net / month</dt>
                  <dd className="tabular">{fmtMoney(st.net_monthly)}</dd>
                </div>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <dt>Annual CTC</dt>
                  <dd className="tabular">{fmtMoney(st.ctc_annual)}</dd>
                </div>
              </dl>
            )}
          </Section>

          <Section title="Bank & statutory" description="Contact HR to change these details">
            {finQ.isLoading ? (
              <LoadingState />
            ) : !fin ? (
              <p className="text-sm text-muted-foreground">No bank details on record.</p>
            ) : (
              <InfoGrid
                cols={2}
                items={[
                  { label: "Bank", value: fin.bank_name },
                  { label: "Account no.", value: maskTail(fin.bank_account_number) },
                  { label: "IFSC", value: fin.bank_ifsc },
                  { label: "Payment mode", value: labelOf(PAYMENT_MODES, fin.payment_mode) },
                  { label: "UAN", value: fin.uan_number },
                  { label: "ESIC no.", value: fin.esic_number },
                ]}
              />
            )}
          </Section>
        </div>
      </div>

      <Dialog open={!!view} onOpenChange={(o) => !o && setView(null)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Payslip · {view ? fmtMonth(view.month, true) : ""}</DialogTitle>
            <DialogDescription>
              {employee?.full_name} · {employee?.employee_code} · {L.desig(employee?.designation_id)}
            </DialogDescription>
          </DialogHeader>
          {view && (
            <>
              <PayslipDetail slip={view} />
              <Button className="mt-2 w-full sm:w-auto" onClick={() => download(view)}>
                <FileDown /> Download PDF
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
