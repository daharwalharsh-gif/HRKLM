/**
 * Excel export of the EL register and EL encashment in the leave sheet's own layout:
 * two header rows with merged month groups (Sheet1) and the titled encashment list (Sheet2).
 * Totals and balances are written as live formulas (with their values cached), like the sheet.
 */
import * as XLSX from "xlsx";
import type { LeavePolicy } from "@/data/types";
import { MONTH_LABELS, paidDays, type ElRow } from "./el";

export interface ElExportRow {
  card: string | number;
  name: string;
  father: string | null;
  doj: string | null;
  /** SALARY / PCR / DAILY */
  salary: string;
  el: ElRow;
}

export interface EncashExportRow {
  card: string | number;
  name: string;
  father: string | null;
  department: string;
  gross: number | null;
  opening: number;
  hold: number;
  excess: number;
  amount: number | null;
}

/** Excel serial for a YYYY-MM-DD date. */
function serial(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

const A = (c: number, r: number) => XLSX.utils.encode_cell({ c, r });
const COL = (c: number) => XLSX.utils.encode_col(c);

/** Card numbers in the sheet are plain numbers: "KLM-0012" → 12 when it carries the company prefix. */
export function cardNo(code: string, prefix: string): string | number {
  if (prefix && code.toUpperCase().startsWith(prefix.toUpperCase())) {
    const rest = code.slice(prefix.length);
    if (/^\d+$/.test(rest)) return Number(rest);
  }
  return code;
}

/**
 * Sheet1 – the EL register. Jan–Apr carry a USED CL column only when someone used CL in that
 * month (the original sheet has none there); every other month has WD / USED EL / USED CL / Paid Day.
 */
export function buildRegisterSheet(year: number, rows: ElExportRow[], p: LeavePolicy): XLSX.WorkSheet {
  const yy = String(year).slice(2);
  const ws: XLSX.WorkSheet = {};
  const merges: XLSX.Range[] = [];
  const set = (c: number, r: number, cell: XLSX.CellObject) => (ws[A(c, r)] = cell);
  const s = (v: string): XLSX.CellObject => ({ t: "s", v });
  const num = (v: number, z?: string): XLSX.CellObject => (z ? { t: "n", v, z } : { t: "n", v });

  const fixed = ["Card No", "EMP. NAME", "Father / Husband", `${year} \n(Opening EL)`, "DOJ", "SALARY"];
  fixed.forEach((h, c) => set(c, 0, s(h)));
  let c = fixed.length;
  const groups = MONTH_LABELS.map((label, i) => {
    const withCl = i >= 4 || rows.some((r) => r.el.months[i]?.used_cl);
    const g = { month: i + 1, start: c, wd: c, el: c + 1, cl: withCl ? c + 2 : -1, paid: withCl ? c + 3 : c + 2 };
    const width = withCl ? 4 : 3;
    set(c, 0, s(`${label}'${yy}`));
    merges.push({ s: { c, r: 0 }, e: { c: c + width - 1, r: 0 } });
    set(g.wd, 1, s("WD"));
    set(g.el, 1, s("USED EL"));
    if (withCl) set(g.cl, 1, s("USED CL"));
    set(g.paid, 1, s("Paid Day"));
    c += width;
    return g;
  });
  const tail = { c240: c, enjoyed: c + 1, balOpen: c + 2, twd: c + 3, earned: c + 4, balance: c + 5, cl: c + 6 };
  set(tail.c240, 0, s("Comp\n240 days"));
  set(tail.enjoyed, 0, s("ENJOYED EL"));
  set(tail.balOpen, 0, s(`EL Bal from open EL -${year}`));
  set(tail.twd, 0, s("TWD"));
  set(tail.earned, 0, s("EL EARN"));
  set(tail.balance, 0, s(`BAL EL IN ${year}`));
  set(tail.cl, 0, s(`BAL CL IN ${year}`));
  set(tail.cl + 1, 1, num(p.cl_per_year)); // the CL quota sits here in the original sheet

  rows.forEach((row, i) => {
    const r = i + 2;
    const R = r + 1; // 1-based row for formulas
    const el = row.el;
    set(0, r, typeof row.card === "number" ? num(row.card) : s(row.card));
    set(1, r, s(row.name));
    if (row.father) set(2, r, s(row.father));
    set(3, r, num(el.opening));
    if (row.doj) set(4, r, num(serial(row.doj), "d/m/yyyy"));
    set(5, r, s(row.salary));
    for (const g of groups) {
      const m = el.months[g.month - 1];
      set(g.wd, r, num(m.worked_days));
      set(g.el, r, num(m.used_el));
      if (g.cl >= 0) set(g.cl, r, num(m.used_cl));
      set(g.paid, r, num(paidDays(m)));
    }
    const list = (k: "wd" | "el") => groups.map((g) => `${COL(g[k])}${R}`).join(",");
    set(tail.c240, r, el.completes_240 ? { t: "n", v: serial(el.completes_240), z: "d/m/yyyy", f: `IF(E${R}="","",E${R}+239)` } : s(""));
    set(tail.enjoyed, r, { t: "n", v: el.enjoyed, f: `SUM(${list("el")})` });
    set(tail.balOpen, r, { t: "n", v: el.bal_from_opening, f: `D${R}-${COL(tail.enjoyed)}${R}` });
    set(tail.twd, r, { t: "n", v: el.twd, f: `SUM(${list("wd")})` });
    set(tail.earned, r, { t: "n", v: el.earned, f: `IF(${COL(tail.twd)}${R}<${p.el_min_days},0,ROUND(${COL(tail.twd)}${R}/${p.el_days_per_earned},0))` });
    set(tail.balance, r, { t: "n", v: el.balance, f: `${COL(tail.balOpen)}${R}+${COL(tail.earned)}${R}` });
    set(tail.cl, r, el.cl_balance === null ? s("Left") : num(el.cl_balance));
  });

  ws["!ref"] = XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: tail.cl + 1, r: Math.max(1, rows.length + 1) } });
  ws["!merges"] = merges;
  ws["!cols"] = [{ wch: 8 }, { wch: 26 }, { wch: 22 }, { wch: 10 }, { wch: 11 }, { wch: 8 }, ...Array.from({ length: tail.cl - 5 }, () => ({ wch: 7 }))];
  ws["!cols"][tail.c240] = { wch: 11 };
  ws["!freeze"] = { xSplit: 2, ySplit: 2 };
  return ws;
}

/** Sheet2 – EL encashment: excess opening EL above the hold limit and its amount. */
export function buildEncashSheet(year: number, rows: EncashExportRow[], p: LeavePolicy): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {};
  const set = (c: number, r: number, cell: XLSX.CellObject) => (ws[A(c, r)] = cell);
  set(0, 0, { t: "s", v: `EL ENCASHMENT - ${year - 1}-${String(year).slice(2)}` });
  const headers = ["Sr.no", "Card No", "EMP. NAME", "Father / Husband", "Department", "Gross salary", `Opening EL- ${year}`, `HOLD EL (${p.el_hold_limit})`, "Encash Excess EL", "Amount"];
  headers.forEach((h, c) => set(c, 1, { t: "s", v: h }));
  rows.forEach((row, i) => {
    const r = i + 2;
    const R = r + 1;
    set(0, r, { t: "n", v: i + 1 });
    set(1, r, typeof row.card === "number" ? { t: "n", v: row.card } : { t: "s", v: row.card });
    set(2, r, { t: "s", v: row.name });
    if (row.father) set(3, r, { t: "s", v: row.father });
    set(4, r, { t: "s", v: row.department });
    if (row.gross !== null) set(5, r, { t: "n", v: row.gross });
    set(6, r, { t: "n", v: row.opening });
    set(7, r, { t: "n", v: row.hold });
    set(8, r, { t: "n", v: row.excess, f: `G${R}-H${R}` });
    if (row.amount !== null) set(9, r, { t: "n", v: row.amount, f: `F${R}*I${R}/${p.el_encash_divisor}` });
  });
  const tr = rows.length + 2;
  set(0, tr, { t: "s", v: "TOTAL" });
  const sum = (k: "excess" | "amount") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  if (rows.length) {
    set(8, tr, { t: "n", v: sum("excess"), f: `SUM(I3:I${tr})` });
    if (rows.some((r) => r.amount !== null)) set(9, tr, { t: "n", v: Math.round(sum("amount") * 100) / 100, f: `SUM(J3:J${tr})` });
  }
  ws["!ref"] = XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: 9, r: tr } });
  ws["!merges"] = [{ s: { c: 0, r: 0 }, e: { c: 9, r: 0 } }, { s: { c: 0, r: tr }, e: { c: 7, r: tr } }];
  ws["!cols"] = [{ wch: 6 }, { wch: 8 }, { wch: 26 }, { wch: 22 }, { wch: 16 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 15 }, { wch: 12 }];
  return ws;
}

export function writeWorkbook(sheets: { name: string; sheet: XLSX.WorkSheet }[]): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, s.sheet, s.name.slice(0, 31).replace(/[\\/?*[\]:]/g, "-"));
  return XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true }) as ArrayBuffer;
}

export function downloadWorkbook(filename: string, sheets: { name: string; sheet: XLSX.WorkSheet }[]) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, s.sheet, s.name.slice(0, 31).replace(/[\\/?*[\]:]/g, "-"));
  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`, { compression: true });
}
