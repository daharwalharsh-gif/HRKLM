/**
 * Bonus sheet export in the company's layout ("Bonus Sheet 2026-27 Payable"):
 * row 2 = each month's divisor above "Bonus Salary", row 3 = the month above "Working Days",
 * row 4 = headers, one row per employee from row 5, with the sheet's formulas kept live.
 */
import * as XLSX from "xlsx";
import type { BonusResult } from "./bonus";

export interface BonusExportRow {
  card: string | number;
  name: string;
  department: string;
  father: string | null;
  cls: string;
  first_rate: number;
  revised_rate: number;
  doj: string | null;
  result: BonusResult;
  advance_due: number;
  paid: number;
  remarks: string | null;
}

const A = (c: number, r: number) => XLSX.utils.encode_cell({ c, r });
const col = (c: number) => XLSX.utils.encode_col(c);
/** "2026-04" → Excel date serial of the 1st. */
const serial = (ym: string) => Math.round((Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1) - Date.UTC(1899, 11, 30)) / 86400000);
const serialOf = (iso: string) => Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - Date.UTC(1899, 11, 30)) / 86400000);

export function buildBonusSheet(fy: number, months: string[], divisors: Record<string, number>, rows: BonusExportRow[], percent: number): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {};
  const set = (c: number, r: number, cell: XLSX.CellObject) => (ws[A(c, r)] = cell);
  const s = (v: string): XLSX.CellObject => ({ t: "s", v });
  const n = (v: number, f?: string, z?: string): XLSX.CellObject => ({ t: "n", v, ...(f ? { f } : {}), ...(z ? { z } : {}) });
  const yy = String(fy + 1).slice(2);
  set(0, 0, s(`List of Employees For Bonus ${fy}-${yy}`));
  const head = ["Sn.", "Emp Id", "Name", "Department", "Faher's/Husband Name", "EMP TYPE", "1st WAGES", "DOJ", "2nd Wages"];
  head.forEach((h, c) => set(c, 3, s(h)));
  // Month blocks: Working Days | Salary Rate | Bonus Salary | (gap) from column J.
  const mc = (k: number) => 9 + k * 4;
  months.forEach((ym, k) => {
    set(mc(k), 2, n(serial(ym), undefined, "mmm-yy"));
    set(mc(k) + 2, 1, n(divisors[ym]));
    set(mc(k), 3, s("Working Days"));
    set(mc(k) + 1, 3, s("Salary Rate"));
    set(mc(k) + 2, 3, s("Bonus Salary"));
  });
  const t = mc(months.length); // Total Days
  ["Total Days", "Total Bonus Salary", `Bonus Amount-${percent}%`, "Advance Due", "Bonus Amount", `Paid ${String(fy).slice(2)}-${yy}`, "Payable Amount", "Remarks"].forEach((h, i) => set(t + i, 3, s(h)));

  rows.forEach((x, i) => {
    const r = 4 + i;
    const R = r + 1; // 1-based row for formulas
    set(0, r, n(i + 1));
    set(1, r, typeof x.card === "number" ? n(x.card) : s(x.card));
    set(2, r, s(x.name));
    set(3, r, s(x.department));
    set(4, r, s(x.father ?? ""));
    set(5, r, s(x.cls));
    set(6, r, n(x.first_rate));
    if (x.doj) set(7, r, n(serialOf(x.doj), undefined, "dd-mm-yyyy"));
    set(8, r, n(x.revised_rate));
    x.result.months.forEach((m, k) => {
      const c = mc(k);
      set(c, r, n(m.days));
      set(c + 1, r, n(m.rate));
      set(c + 2, r, n(m.bonus_salary, `ROUND(${col(c + 1)}${R}/${col(c + 2)}$2*${col(c)}${R},0)`));
    });
    const days = months.map((_, k) => `${col(mc(k))}${R}`).join("+");
    const sal = months.map((_, k) => `${col(mc(k) + 2)}${R}`).join("+");
    set(t, r, n(x.result.total_days, days));
    set(t + 1, r, n(x.result.total_bonus_salary, sal));
    set(t + 2, r, n(x.result.bonus, `ROUNDUP(${col(t + 1)}${R}*${percent}%,0)`));
    set(t + 3, r, n(x.advance_due));
    set(t + 4, r, n(x.result.amount, `MAX(${col(t + 2)}${R}-${col(t + 3)}${R},0)`));
    set(t + 5, r, n(x.paid));
    set(t + 6, r, n(x.result.payable, `${col(t + 4)}${R}-${col(t + 5)}${R}`));
    if (x.remarks) set(t + 7, r, s(x.remarks));
  });
  const last = 4 + rows.length;
  if (rows.length) {
    const tr = last;
    set(2, tr, s("Total"));
    for (const c of [t, t + 1, t + 2, t + 3, t + 4, t + 5, t + 6]) {
      const v = rows.reduce((a, x) => a + (c === t ? x.result.total_days : c === t + 1 ? x.result.total_bonus_salary : c === t + 2 ? x.result.bonus : c === t + 3 ? x.advance_due : c === t + 4 ? x.result.amount : c === t + 5 ? x.paid : x.result.payable), 0);
      set(c, tr, n(v, `SUM(${col(c)}5:${col(c)}${tr})`));
    }
  }
  ws["!ref"] = XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: t + 7, r: Math.max(last, 4) } });
  ws["!cols"] = Array.from({ length: t + 8 }, (_, c) => ({ wch: c === 2 || c === 4 ? 24 : c === 3 ? 14 : c >= t ? 12 : 9 }));
  ws["!merges"] = [{ s: { c: 0, r: 0 }, e: { c: 8, r: 0 } }];
  return ws;
}
