/**
 * Full & final statement PDF in the company's F&F sheet format, printed on the
 * K.L. Mahajan & Sons letterhead: page 1 is the statement (employee, salary of the
 * last month, leave encashment, bonus, gratuity, notice recovery, total, payment
 * detail, declaration and signatures); page 2 holds the workings behind it
 * (gratuity, leave, bonus and salary calculations).
 */
import { jsPDF } from "jspdf";
import autoTable, { type CellDef, type RowInput } from "jspdf-autotable";
import footerLogosUrl from "@/assets/letterhead/footer-logos.png";
import logoSvg from "@/assets/letterhead/invincible-gold.svg?raw";
import type { FnfWorkings } from "./fnf";
import { sheetMonth } from "./fnf";
import { amountInWords, fmtDate } from "./format";

type RGB = [number, number, number];
const RED: RGB = [237, 31, 36];
const GREY: RGB = [120, 118, 119];
const INK: RGB = [20, 20, 20];
const BAND: RGB = [238, 238, 238];
const BLUE_BAND: RGB = [221, 231, 243];

/* ------------------------------------------------------------------ */
/* Letterhead                                                          */
/* ------------------------------------------------------------------ */

const PAGE_W = 210;
/** The firm on the letterhead; the statement is signed for it. */
const FIRM = "K.L. Mahajan & Sons";
/** Content runs between the letterhead's header and its footer logos (mm). */
const CONTENT_TOP = 26;
const CONTENT_BOTTOM = 234;
const FOOTER_LOGOS = { x: 15, y: 237, w: 60 };

interface Art {
  logo: string;
  logoRatio: number;
  footer: string;
  footerRatio: number;
}
let art: Promise<Art> | null = null;

async function loadImage(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

function toPng(img: HTMLImageElement, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/png");
}

/** The gold INVINCIBLE logo (vector, drawn sharp) and the footer certification logos. */
function loadArt(): Promise<Art> {
  art ??= (async () => {
    const vb = (/viewBox="([^"]+)"/.exec(logoSvg)?.[1] ?? "0 0 257.5 44").trim().split(/\s+/).map(Number);
    const logoRatio = vb[3] / vb[2];
    const W = 1200;
    const H = Math.round(W * logoRatio);
    const svg = logoSvg.replace("<svg ", `<svg width="${W}" height="${H}" `);
    const logo = toPng(await loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)), W, H);
    const f = await loadImage(footerLogosUrl);
    return { logo, logoRatio, footer: toPng(f, f.naturalWidth, f.naturalHeight), footerRatio: f.naturalHeight / f.naturalWidth };
  })();
  art.catch(() => (art = null));
  return art;
}

/** Draws the letterhead once on the current page (images are embedded once and reused). */
function drawLetterhead(doc: jsPDF, a: Art) {
  const page = doc.getCurrentPageInfo().pageNumber;
  const done = ((doc as unknown as { __letterhead?: Set<number> }).__letterhead ??= new Set<number>());
  if (done.has(page)) return;
  done.add(page);
  // Header: logo left; firm name, rule and line of business right.
  doc.addImage(a.logo, "PNG", 8, 8, 76, 76 * a.logoRatio, "klm-logo", "FAST");
  doc.setFont("times", "bolditalic");
  doc.setFontSize(19);
  doc.setTextColor(...RED);
  doc.text(FIRM, 201, 12.2, { align: "right" });
  doc.setDrawColor(...RED);
  doc.setLineWidth(0.35);
  doc.line(86, 14.6, 203, 14.6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(...GREY);
  doc.text("Manufacturer & Exporter of Finest Quality Combat Equipment & Apparels", 201, 19.2, { align: "right" });
  // Footer: certification logos, then the correspondence address.
  doc.addImage(a.footer, "PNG", FOOTER_LOGOS.x, FOOTER_LOGOS.y, FOOTER_LOGOS.w, FOOTER_LOGOS.w * a.footerRatio, "klm-footer", "FAST");
  doc.setDrawColor(40, 40, 40);
  doc.setLineWidth(0.5);
  doc.line(12, 270.5, 80, 270.5);
  doc.line(130, 270.5, 197, 270.5);
  doc.setFontSize(6.8);
  doc.setTextColor(70, 70, 70);
  doc.text("Correspondence Address", PAGE_W / 2, 271.4, { align: "center" });
  doc.text("Office/Factory : 521 Achronda Road, Gagol Road, Partapur, Meerut - 250103 E-mail :", PAGE_W / 2, 276, { align: "center" });
  doc.text("info@klmahajan.com                    Web : www.klmahajan.com; www.invincible.in", PAGE_W / 2, 280.2, { align: "center" });
  doc.setTextColor(...INK);
}

/* ------------------------------------------------------------------ */
/* Text drawn by the browser (Hindi needs real text shaping)           */
/* ------------------------------------------------------------------ */

async function textImage(text: string, widthMm: number, fontPx = 32): Promise<{ data: string; w: number; h: number }> {
  const pxPerMm = 10;
  const W = Math.round(widthMm * pxPerMm);
  const font = `${fontPx}px "Nirmala UI", "Noto Sans Devanagari", Mangal, "Kohinoor Devanagari", "Devanagari Sangam MN", sans-serif`;
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  g.font = font;
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    const t = cur ? `${cur} ${word}` : word;
    if (cur && g.measureText(t).width > W) {
      lines.push(cur);
      cur = word;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  const lh = Math.round(fontPx * 1.55);
  c.width = W;
  c.height = lines.length * lh + Math.round(fontPx * 0.3);
  g.font = font;
  g.fillStyle = "#141414";
  g.textBaseline = "top";
  lines.forEach((l, i) => g.fillText(l, 0, i * lh + 4));
  return { data: c.toDataURL("image/png"), w: widthMm, h: c.height / pxPerMm };
}

/* ------------------------------------------------------------------ */
/* Statement                                                           */
/* ------------------------------------------------------------------ */

export interface FnfPdfInput {
  employee: { code: string; name: string; father: string | null; designation: string; department: string; joined: string | null };
  dates: { making: string; lwd_as_per_resignation: string | null; resigned: string; leaving: string | null };
  workings: FnfWorkings;
  /** Amounts as settled (HR can adjust the suggested figures). */
  amounts: { pending_salary: number; leave_encashment: number; gratuity: number; bonus: number; other_earnings: number; notice_recovery: number; other_deductions: number; net_payable: number };
  exit_type: string;
  /** false while the exit is not completed: the statement is marked DRAFT. */
  final: boolean;
  filename: string;
}

const num = (n: number | null | undefined, dp = 2) => (n == null ? "" : Number(n).toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
const days = (n: number | null | undefined) => (n == null ? "" : String(Math.round(Number(n) * 100) / 100));
const date = (d: string | null | undefined) => (d ? fmtDate(d).replace(/ /g, "-") : "-");

type Cell = CellDef;
const c = (content: string | number, colSpan = 1, styles: Cell["styles"] = {}): Cell => ({ content: String(content), colSpan, styles });
const lbl = (content: string, colSpan = 1, styles: Cell["styles"] = {}) => c(content, colSpan, { fontStyle: "bold", ...styles });
const amt = (n: number | null | undefined, styles: Cell["styles"] = {}) => c(num(n), 1, { halign: "right", ...styles });
const section = (content: string, fill: RGB = BLUE_BAND): Cell => c(content, 6, { fontStyle: "bold", halign: "center", fillColor: fill });

export async function buildFnfPdf(i: FnfPdfInput): Promise<jsPDF> {
  const a = await loadArt();
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const w = i.workings;
  const e = i.employee;
  const s = i.amounts;
  const sal = w.salary.length ? w.salary[w.salary.length - 1] : null;
  const earlier = w.salary.slice(0, -1);
  const lv = w.leave;
  const elYear = lv?.year ?? Number((i.dates.leaving ?? i.dates.making).slice(0, 4));
  const payable = s.pending_salary + s.leave_encashment + s.gratuity + s.bonus + s.other_earnings;
  const recovery = s.notice_recovery + s.other_deductions;
  const unpaid = { textColor: RED, fontStyle: "bold" as const, halign: "center" as const };

  const decl = await textImage(`मैं ${e.name} ने अपना पूरा और अंतिम विवरण अच्छी तरह से जांच लिया है और घोषणा करता हूं कि इस समझौते के बाद कंपनी के प्रति कोई और बकाया नहीं है।`, 176);

  const body: RowInput[] = [
    [section("F U L L   &   F I N A L   S T A T E M E N T", BAND)],
    ...(i.final ? [] : [[c("DRAFT – exit not completed", 6, { halign: "center", textColor: RED, fontStyle: "bold" })]]),
    [lbl("Employee Code :", 2), c(e.code, 2), lbl("Making Date:"), c(date(i.dates.making))],
    [lbl("Name of the Employee :", 2), c(e.name.toUpperCase(), 2, { fontStyle: "bold" }), lbl("Date of Join:"), c(date(e.joined))],
    [lbl("Father/Husband :", 2), c((e.father ?? "-").toUpperCase(), 2), lbl("Last working Date: (As per Resg.)"), c(date(i.dates.lwd_as_per_resignation))],
    [lbl("Designation :", 2), c(e.designation.toUpperCase(), 2), lbl("Date of Resign:"), c(date(i.dates.resigned))],
    [lbl("Department :", 2), c(e.department, 2), lbl("Date of Leaving:"), c(date(i.dates.leaving))],
    [lbl("Month Working Days  :", 2), c(sal ? sal.working_days : "-", 2), c("", 2)],
    [lbl("Payable Month  :", 2), c(sal ? sheetMonth(sal.month) : "-", 2), lbl("Total Payable Days :"), c(sal ? days(sal.payable_days) : "0", 1, { halign: "right" })],
    [lbl("Salary Particulars   :", 2), lbl("(Rate)", 2, { halign: "center" }), c(""), lbl("Earned", 1, { halign: "right" })],
    [c("BASIC", 2), c(num(sal?.rate.basic ?? 0), 2, { halign: "right" }), c(""), amt(sal?.earned.basic ?? 0)],
    [c("HRA", 2), c(num(sal?.rate.hra ?? 0), 2, { halign: "right" }), c(""), amt(sal?.earned.hra ?? 0)],
    [c("OTHER ALW", 2), c(num(sal?.rate.other ?? 0), 2, { halign: "right" }), c(""), amt(sal?.earned.other ?? 0)],
    [lbl("GROSS SALARY :", 2), lbl(`Rs. ${num(sal?.rate.gross ?? 0)}`, 2, { halign: "right" }), c(""), amt(sal?.earned.gross ?? 0, { fontStyle: "bold" })],
    [lbl("D E D U C T I O N S", 2), c("", 2), c("P.F"), amt(sal?.pf ?? 0)],
    [c("", 4), c("E.S.I"), amt(sal?.esi ?? 0)],
    [c("", 4), c("( IF ADVANCE )"), amt(sal?.advance ?? 0)],
    ...earlier.map((m) => [lbl(`SALARY OF  ${sheetMonth(m.month)}`, 2), c("UNPAID", 2, unpaid), c(`${days(m.payable_days)} day(s)`, 1, { halign: "center" }), amt(m.net, { fontStyle: "bold" })] as RowInput),
    [lbl(`SALARY OF  ${sal ? sheetMonth(sal.month) : "-"}`, 2), c("UNPAID", 2, unpaid), c(""), amt(sal ? sal.net : 0, { fontStyle: "bold" })],
    ...(Math.round(w.salary.reduce((t, m) => t + m.net, 0)) !== Math.round(s.pending_salary) ? [[lbl("Pending salary as settled", 5), amt(s.pending_salary, { fontStyle: "bold" })] as RowInput] : []),
    [lbl("Leave Encashment", 2, { fillColor: BLUE_BAND }), lbl("(Days)", 2, { halign: "center", fillColor: BLUE_BAND }), c("", 1, { fillColor: BLUE_BAND }), lbl("Amount", 1, { halign: "right", fillColor: BLUE_BAND })],
    [c(`Opening Balance EL-${elYear}`, 2), c(days(lv?.opening ?? 0), 2, { halign: "center" }), c(""), amt(lv?.amounts.opening ?? 0)],
    [c(`Earned EL- ${elYear}`, 2), c(days(lv?.earned ?? 0), 2, { halign: "center" }), c(""), amt(lv?.amounts.earned ?? 0)],
    [c("Enjoyed EL", 2), c(days(lv?.enjoyed ?? 0), 2, { halign: "center" }), c(""), amt(lv?.amounts.enjoyed ?? 0)],
    [lbl("TOTAL EL Encashment Rs.  :", 2), lbl(days(lv?.balance ?? 0), 2, { halign: "center" }), c(lv?.carried_into ? `carried into ${lv.carried_into}` : "", 1, { fontSize: 6, textColor: GREY }), amt(s.leave_encashment, { fontStyle: "bold" })],
    [c("", 2, { fillColor: BLUE_BAND }), lbl(`Bonus ${w.bonus?.fy ?? ""}`, 2, { halign: "center", fillColor: BLUE_BAND }), c("UNPAID", 1, { ...unpaid, fillColor: BLUE_BAND }), amt(s.bonus, { fontStyle: "bold", fillColor: BLUE_BAND })],
    [section("Gratuity ( Year )", BAND)],
    [c("Working Year", 2), c(w.gratuity.years, 2, { halign: "center" }), c(w.gratuity.eligible ? "" : "not eligible (< 5 years)", 1, { fontSize: 6, textColor: GREY }), amt(s.gratuity, { fontStyle: "bold" })],
    ...(s.other_earnings ? [[c("Other earnings", 5), amt(s.other_earnings)] as RowInput] : []),
    [lbl("TOTAL Rs. :", 5, { halign: "right" }), amt(payable, { fontStyle: "bold" })],
    [lbl("NOTICE PERIOD / RECOVERY", 2), lbl("(Rate)", 1, { halign: "center" }), c("", 2), lbl("(Actuals)", 1, { halign: "right" })],
    [c("Recovery in lieu of  Notice period:", 2), c(`Rs. ${num(w.notice.rate)}`, 1, { halign: "right" }), c("Recovery Amount Deductable in lieu of  NP", 2), amt(s.notice_recovery)],
    [c("Days of notice period not completed", 2), c(days(w.notice.shortfall), 1, { halign: "right" }), c("Recovery Amount Deductable towards Advance", 2), amt(s.other_deductions)],
    [c("Amount to be waived off (Yes/No):", 2), c(w.notice.shortfall > 0 && s.notice_recovery === 0 ? "Yes" : "No", 1, { halign: "center" }), c("", 3)],
    [lbl("TOTAL Rs. :", 5, { halign: "right" }), amt(payable - recovery, { fontStyle: "bold" })],
    [lbl("TOTAL  AMOUNT ( PAYABLE / RECOVERABLE ) Rs. :", 5, { halign: "right", fontSize: 8.5, fillColor: BAND }), amt(s.net_payable, { fontStyle: "bold", fontSize: 8.5, fillColor: BAND })],
    [c(`${s.net_payable < 0 ? "Recoverable: " : ""}${amountInWords(s.net_payable)}`, 6, { fontStyle: "italic", halign: "right" })],
    [section("Payment  Detail of Employee For Receiving Full and Final", BAND)],
    [lbl("CHEQUE NO.", 2, { halign: "center" }), lbl("AMOUNT", 2, { halign: "center" }), lbl("TO PAY", 1, { halign: "center" }), lbl("DATE", 1, { halign: "center" })],
    [c("", 2, { minCellHeight: 7 }), c("", 2), c(""), c("")],
    [section("D E C L A R A T I O N", BAND)],
    [c("", 6, { minCellHeight: decl.h + 2 })],
    [c("", 4, { minCellHeight: 9 }), c("SIGNATURE   &  DATE", 2, { valign: "bottom", halign: "center", fontStyle: "bold" })],
    [lbl("HR DEPARTMENT", 2, { minCellHeight: 13, valign: "bottom", halign: "center" }), lbl("ACCOUNTS DEPARTMENT", 2, { valign: "bottom", halign: "center" }), lbl(FIRM.toUpperCase(), 2, { valign: "bottom", halign: "center" })],
  ];
  const declRow = body.length - 3;

  autoTable(doc, {
    startY: CONTENT_TOP,
    margin: { left: 15, right: 15, top: CONTENT_TOP, bottom: 297 - CONTENT_BOTTOM },
    theme: "grid",
    body,
    styles: { font: "helvetica", fontSize: 7, cellPadding: { top: 0.65, bottom: 0.65, left: 1.2, right: 1.2 }, textColor: INK, lineColor: [120, 120, 120], lineWidth: 0.15, valign: "middle", overflow: "linebreak" },
    columnStyles: { 0: { cellWidth: 34 }, 1: { cellWidth: 22 }, 2: { cellWidth: 28 }, 3: { cellWidth: 26 }, 4: { cellWidth: 40 }, 5: { cellWidth: 30 } },
    didDrawCell: (d) => {
      if (d.section === "body" && d.row.index === declRow && d.column.index === 0) doc.addImage(decl.data, "PNG", d.cell.x + 1.5, d.cell.y + 1, decl.w, decl.h, "fnf-declaration", "FAST");
    },
    didDrawPage: () => drawLetterhead(doc, a),
  });

  workingsPage(doc, a, i);
  return doc;
}

/** Page 2: the workings behind the statement, as on the right side of the F&F sheet. */
function workingsPage(doc: jsPDF, a: Art, i: FnfPdfInput) {
  const w = i.workings;
  const e = i.employee;
  doc.addPage();
  drawLetterhead(doc, a);
  let y = CONTENT_TOP;
  const box = (title: string, rows: RowInput[]) => {
    autoTable(doc, {
      startY: y,
      margin: { left: 15, right: 15, top: CONTENT_TOP, bottom: 297 - CONTENT_BOTTOM },
      theme: "grid",
      head: [[c(title, 3, { halign: "center", fontStyle: "bold", fillColor: BAND, textColor: INK }), c(date(i.dates.making), 1, { halign: "right", fillColor: BAND, textColor: INK })]],
      body: [[lbl("CODE :"), c(`${e.code}   ·   NAME : ${e.name.toUpperCase()}`, 3)], ...rows],
      styles: { font: "helvetica", fontSize: 7.5, cellPadding: { top: 0.9, bottom: 0.9, left: 1.5, right: 1.5 }, textColor: INK, lineColor: [150, 150, 150], lineWidth: 0.15 },
      columnStyles: { 0: { cellWidth: 62 }, 1: { cellWidth: 44 }, 2: { cellWidth: 44 }, 3: { cellWidth: 30, halign: "right" } },
      didDrawPage: () => drawLetterhead(doc, a),
    });
    y = ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY ?? y) + 5;
  };

  const g = w.gratuity;
  box("GRATUITY WORKING", [
    [lbl("FORMULA"), c("BASIC SALARY  ×  WORKING YEAR", 2), c("× 15/26")],
    [lbl("CALCULATION"), c(`${num(g.basic)}  ×  ${g.years}`, 2), c("× 15/26")],
    [lbl("AMOUNT"), c(g.eligible ? "" : "Not eligible: less than 5 years of service", 2, { textColor: GREY }), amt(i.amounts.gratuity, { fontStyle: "bold" })],
  ]);

  const lv = w.leave;
  if (lv)
    box("LEAVE CALCULATION", [
      [lbl(`OPENING BALANCE AS ON - ${lv.year - 1}`), c("", 2), c(days(lv.opening))],
      [lbl("EARNED LEAVE DURING THE YEAR"), c(String(lv.year), 2), c(days(lv.earned))],
      [lbl("TOTAL EARNED LEAVE"), c("", 2), c(days(lv.opening + lv.earned))],
      [lbl("LESS AVAILED DURING THE YEAR"), c("", 2), c(days(lv.enjoyed))],
      [lbl("LEAVE BALANCE AS ON"), c(`${date(i.dates.leaving)}${lv.carried_into ? `  (${lv.year} balance carried into ${lv.carried_into})` : ""}`, 2), c(days(lv.balance), 1, { fontStyle: "bold" })],
      [lbl("CALCULATION"), c(`${num(lv.rate)}  ×  E.L / ${lv.divisor}`, 2), c("")],
      [lbl("LEAVE AMOUNT"), c("", 2), amt(i.amounts.leave_encashment, { fontStyle: "bold" })],
    ]);

  const b = w.bonus;
  if (b)
    box(`BONUS CALCULATION (${b.fy})`, [
      [lbl("BONUS %"), c("", 2), c(`${b.percent}%`)],
      [lbl("TOTAL WORKING DAY"), c("", 2), c(days(b.days))],
      [lbl("TOTAL BONUS SALARY"), c("", 2), amt(b.salary)],
      [lbl("CALCULATION"), c(`${num(b.salary)}  ×  ${b.percent}%`, 2), amt(b.bonus)],
      ...(b.advance ? [[lbl("LESS ADVANCE BONUS"), c("", 2), amt(b.advance)] as RowInput] : []),
      ...(b.paid ? [[lbl("LESS ALREADY PAID"), c("", 2), amt(b.paid)] as RowInput] : []),
      [lbl("BONUS AMOUNT"), c(b.error ?? "", 2, { textColor: RED }), amt(i.amounts.bonus, { fontStyle: "bold" })],
    ]);

  for (const m of w.salary)
    box(`SALARY CALCULATION (${sheetMonth(m.month)})`, [
      [lbl("SOURCE"), c(m.source === "payslip" ? "Payroll payslip of the month" : "Attendance (paid days)", 2), c("")],
      [lbl("MONTH WORKING DAYS / PAYABLE DAYS"), c(`${m.working_days} / ${days(m.payable_days)}`, 2), c("")],
      [lbl("GROSS (RATE)"), c(`${num(m.rate.gross)}  ÷ ${m.working_days} × ${days(m.payable_days)}`, 2), amt(m.earned.gross)],
      [lbl("LESS P.F / E.S.I / ADVANCE"), c(`${num(m.pf)} / ${num(m.esi)} / ${num(m.advance)}`, 2), amt(m.pf + m.esi + m.advance)],
      [lbl("SALARY PAYABLE"), c("", 2), amt(m.net, { fontStyle: "bold" })],
    ]);

  if (!i.final) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...RED);
    doc.text("DRAFT – exit not completed", PAGE_W / 2, CONTENT_BOTTOM - 2, { align: "center" });
    doc.setTextColor(...INK);
  }
}

export async function downloadFnfPdf(i: FnfPdfInput) {
  (await buildFnfPdf(i)).save(i.filename);
}
