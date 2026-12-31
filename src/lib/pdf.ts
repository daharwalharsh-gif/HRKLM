import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Company, Employee, EmployeeFinancials, Payslip } from "@/data/types";
import { amountInWords, fmtDate, fmtMonth } from "./format";

const NAVY: [number, number, number] = [23, 37, 84];
const BLUE: [number, number, number] = [37, 99, 235];

/** jsPDF core fonts lack the ₹ glyph, so PDFs use "Rs." */
export const rs = (n: number | null | undefined) => (n == null ? "-" : "Rs. " + Math.round(Number(n)).toLocaleString("en-IN"));

function header(doc: jsPDF, company: Pick<Company, "name" | "address" | "city" | "state"> | null, title: string, subtitle?: string) {
  const w = doc.internal.pageSize.getWidth();
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, w, 26, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(company?.name ?? "Company", 14, 12);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text([company?.address, company?.city, company?.state].filter(Boolean).join(", "), 14, 19);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(title, w - 14, 12, { align: "right" });
  if (subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(subtitle, w - 14, 19, { align: "right" });
  }
  doc.setTextColor(30, 41, 59);
}

function footer(doc: jsPDF) {
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    const w = doc.internal.pageSize.getWidth();
    const h = doc.internal.pageSize.getHeight();
    doc.setFontSize(7.5);
    doc.setTextColor(120, 130, 150);
    doc.text(`Generated on ${new Date().toLocaleString("en-IN")}`, 14, h - 8);
    doc.text(`Page ${i} of ${pages}`, w - 14, h - 8, { align: "right" });
  }
}

/** Generic tabular report. */
export function exportTablePdf(opts: {
  filename: string;
  title: string;
  subtitle?: string;
  company: Pick<Company, "name" | "address" | "city" | "state"> | null;
  columns: string[];
  rows: (string | number)[][];
  landscape?: boolean;
  summary?: [string, string][];
}) {
  const doc = new jsPDF({ orientation: opts.landscape ? "landscape" : "portrait", unit: "mm", format: "a4" });
  header(doc, opts.company, opts.title, opts.subtitle);
  let y = 32;
  if (opts.summary?.length) {
    doc.setFontSize(9);
    const w = doc.internal.pageSize.getWidth() - 28;
    const colW = w / Math.min(4, opts.summary.length);
    opts.summary.forEach(([k, v], i) => {
      const x = 14 + (i % 4) * colW;
      const yy = y + Math.floor(i / 4) * 11;
      doc.setTextColor(100, 116, 139);
      doc.text(k, x, yy);
      doc.setTextColor(15, 23, 42);
      doc.setFont("helvetica", "bold");
      doc.text(String(v), x, yy + 5);
      doc.setFont("helvetica", "normal");
    });
    y += Math.ceil(opts.summary.length / 4) * 11 + 2;
  }
  autoTable(doc, {
    startY: y,
    head: [opts.columns],
    body: opts.rows.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c)))),
    styles: { fontSize: opts.landscape ? 7.5 : 8, cellPadding: 1.8, overflow: "linebreak" },
    headStyles: { fillColor: BLUE, textColor: 255, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [245, 248, 255] },
    margin: { left: 14, right: 14 },
  });
  footer(doc);
  doc.save(opts.filename.endsWith(".pdf") ? opts.filename : `${opts.filename}.pdf`);
}

export interface PayslipPdfInput {
  company: Company | null;
  employee: Employee;
  financials?: EmployeeFinancials | null;
  payslip: Payslip;
  department: string;
  designation: string;
  branch: string;
}

export function buildPayslipPdf(i: PayslipPdfInput): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const w = doc.internal.pageSize.getWidth();
  header(doc, i.company, "PAYSLIP", fmtMonth(i.payslip.month, true));

  const p = i.payslip;
  const e = i.employee;
  const masked = (v?: string | null) => (v ? "XXXX" + v.slice(-4) : "-");
  const info: [string, string, string, string][] = [
    ["Employee Name", e.full_name, "Employee ID", e.employee_code],
    ["Department", i.department, "Designation", i.designation],
    ["Branch", i.branch, "Date of Joining", fmtDate(e.date_of_joining)],
    ["Bank", i.financials?.bank_name ?? "-", "Account No.", masked(i.financials?.bank_account_number)],
    ["UAN", i.financials?.uan_number ?? "-", "ESIC No.", i.financials?.esic_number ?? "-"],
    ["PAN", i.financials?.pan_number ?? "-", "Payment Mode", (i.financials?.payment_mode ?? "bank_transfer").replace(/_/g, " ")],
  ];
  autoTable(doc, {
    startY: 32,
    body: info,
    theme: "plain",
    styles: { fontSize: 8.5, cellPadding: 1.4 },
    columnStyles: { 0: { textColor: [100, 116, 139], cellWidth: 32 }, 1: { fontStyle: "bold", cellWidth: 59 }, 2: { textColor: [100, 116, 139], cellWidth: 32 }, 3: { fontStyle: "bold" } },
    margin: { left: 14, right: 14 },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let y = (doc as any).lastAutoTable.finalY + 4;
  autoTable(doc, {
    startY: y,
    head: [["Days in month", "Payable days", "Present days", "Paid leave", "LOP days"]],
    body: [[p.days_in_month, p.payable_days, p.present_days, p.paid_leave_days, p.lop_days].map(String)],
    styles: { fontSize: 8.5, halign: "center" },
    headStyles: { fillColor: [239, 244, 255], textColor: NAVY, fontStyle: "bold" },
    margin: { left: 14, right: 14 },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 4;

  const n = Math.max(p.earnings.length, p.deductions.length);
  const body: string[][] = [];
  for (let k = 0; k < n; k++) {
    const er = p.earnings[k];
    const dd = p.deductions[k];
    body.push([er?.name ?? "", er ? rs(er.amount) : "", dd?.name ?? "", dd ? rs(dd.amount) : ""]);
  }
  body.push(["Gross Earnings", rs(p.gross_earnings), "Total Deductions", rs(p.total_deductions)]);
  autoTable(doc, {
    startY: y,
    head: [["Earnings", "Amount", "Deductions", "Amount"]],
    body,
    styles: { fontSize: 9 },
    headStyles: { fillColor: NAVY, textColor: 255 },
    columnStyles: { 1: { halign: "right" }, 3: { halign: "right" } },
    didParseCell: (d) => {
      if (d.section === "body" && d.row.index === body.length - 1) d.cell.styles.fontStyle = "bold";
    },
    margin: { left: 14, right: 14 },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 6;

  doc.setFillColor(239, 244, 255);
  doc.roundedRect(14, y, w - 28, 18, 2, 2, "F");
  doc.setFontSize(10);
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.text("NET PAY", 19, y + 7);
  doc.setFontSize(14);
  doc.text(rs(p.net_pay), w - 19, y + 8, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(amountInWords(p.net_pay), 19, y + 14);

  y += 26;
  doc.setFontSize(8);
  doc.setTextColor(120, 130, 150);
  doc.text(`Employer contributions (not part of take-home): PF ${rs(p.employer_pf)} · ESI ${rs(p.employer_esi)}`, 14, y);
  doc.text("This is a computer-generated payslip and does not require a signature.", 14, y + 5);
  footer(doc);
  return doc;
}

export function downloadPayslip(i: PayslipPdfInput) {
  buildPayslipPdf(i).save(`Payslip-${i.employee.employee_code}-${i.payslip.month.slice(0, 7)}.pdf`);
}

/** Simple letter (experience / relieving / salary certificate). */
export function downloadLetter(opts: { company: Company | null; title: string; to: string; body: string[]; filename: string; signatory?: string }) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  header(doc, opts.company, opts.title.toUpperCase(), fmtDate(new Date().toISOString().slice(0, 10), "long"));
  doc.setFontSize(10.5);
  doc.setTextColor(30, 41, 59);
  let y = 42;
  doc.setFont("helvetica", "bold");
  doc.text("TO WHOMSOEVER IT MAY CONCERN", 105, y, { align: "center" });
  doc.setFont("helvetica", "normal");
  y += 12;
  for (const para of opts.body) {
    const lines = doc.splitTextToSize(para, 180);
    doc.text(lines, 14, y);
    y += lines.length * 5.5 + 4;
  }
  y += 14;
  doc.text(`For ${opts.company?.name ?? ""}`, 14, y);
  doc.text(opts.signatory ?? "Authorised Signatory", 14, y + 18);
  footer(doc);
  doc.save(opts.filename);
}

