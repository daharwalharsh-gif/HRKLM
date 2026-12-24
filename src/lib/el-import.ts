/**
 * Parser for the company's EL register workbook (the leave sheet):
 *
 *   Row 1: Card No | EMP. NAME | Father / Husband | <YEAR> (Opening EL) | DOJ | SALARY | JAN'26 … DEC'26 (merged groups)
 *          | Comp 240 days | ENJOYED EL | EL Bal from open EL | TWD | EL EARN | BAL EL IN <year> | BAL CL IN <year>
 *   Row 2: under each month: WD | USED EL | [USED CL] | Paid Day   (Jan–Apr have no USED CL column)
 *
 * Only figures are kept: names and other personal columns are never read into the result.
 */
import * as XLSX from "xlsx";
import { parseDate } from "./import-map";

export interface ElImportMonth {
  month: number;
  worked_days: number;
  used_el: number;
  used_cl: number;
  /** The sheet's Paid Day when it differs from WD + EL + CL; null otherwise. */
  paid_days: number | null;
}

export interface ElImportRow {
  /** 1-based sheet row, for messages. */
  rowNumber: number;
  card: string;
  /** Opening EL for the year; null when the cell is blank. */
  opening: number | null;
  date_of_joining: string | null;
  /** SALARY / PCR column as written. */
  salary_type: string | null;
  months: ElImportMonth[];
  /** "Left" in the BAL CL column. */
  left: boolean;
  /** The sheet's own cached results, for verification. */
  sheet: { twd: number | null; enjoyed: number | null; earned: number | null; balance: number | null; bal_from_opening: number | null; cl_balance: number | null };
}

export interface ElImportParse {
  sheet: string;
  year: number | null;
  /** Months that have a column group in the sheet. */
  months: number[];
  /** Months where at least one row has a non-zero WD / USED EL / USED CL. */
  monthsWithData: number[];
  /** The CL quota written beside the BAL CL header (row 2), if any. */
  clQuota: number | null;
  rows: ElImportRow[];
  /** Problems with the layout or with single cells (row number + card only). */
  errors: string[];
  warnings: string[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/,/g, "");
  if (!s || s === "-") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "JAN'26", "Jan 2026", "JANUARY-26" → { month: 1, year: 2026 } */
function monthHeader(v: unknown): { month: number; year: number | null } | null {
  const s = String(v ?? "").trim().toLowerCase();
  const m = /^([a-z]{3})[a-z]*[\s'’`\-.]*(\d{2}|\d{4})?$/.exec(s);
  if (!m) return null;
  const idx = MONTHS.indexOf(m[1]);
  if (idx < 0) return null;
  const y = m[2] ? (m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2])) : null;
  return { month: idx + 1, year: y };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function parseElRegister(buf: ArrayBuffer | Uint8Array, sheetName?: string): ElImportParse {
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  const name = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : wb.SheetNames[0];
  const ws = wb.Sheets[name];
  const out: ElImportParse = { sheet: name, year: null, months: [], monthsWithData: [], clQuota: null, rows: [], errors: [], warnings: [] };
  if (!ws) {
    out.errors.push("The workbook has no sheets.");
    return out;
  }
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: true, blankrows: true });

  // Header row: the first row with a "Card No" cell.
  const h1 = matrix.findIndex((r) => r.some((c) => /^cardno/.test(norm(c))));
  if (h1 < 0) {
    out.errors.push('No "Card No" header found: this does not look like the EL register sheet.');
    return out;
  }
  const top = matrix[h1].map((c) => String(c ?? ""));
  const sub = (matrix[h1 + 1] ?? []).map((c) => String(c ?? ""));
  const width = Math.max(top.length, sub.length);
  const find = (re: RegExp, from = 0) => {
    for (let i = from; i < top.length; i++) if (re.test(norm(top[i]))) return i;
    return -1;
  };

  const col = {
    card: find(/^cardno/),
    opening: find(/openingel/),
    doj: find(/^doj|^dateofjoining/),
    salary: find(/^salary/),
  };
  if (col.opening < 0) out.errors.push('No "(Opening EL)" column found.');
  const yearMatch = col.opening >= 0 ? /(\d{4})/.exec(top[col.opening]) : null;
  if (yearMatch) out.year = Number(yearMatch[1]);

  // Month groups: a month header spans until the next non-empty top-row cell (merged cells).
  const groups: { month: number; wd: number; el: number; cl: number; paid: number }[] = [];
  let lastMonthEnd = -1;
  for (let i = 0; i < top.length; i++) {
    const mh = monthHeader(top[i]);
    if (!mh) continue;
    if (out.year === null && mh.year) out.year = mh.year;
    let end = i + 1;
    while (end < width && !String(top[end] ?? "").trim()) end++;
    const g = { month: mh.month, wd: -1, el: -1, cl: -1, paid: -1 };
    for (let j = i; j < end; j++) {
      const s = norm(sub[j]);
      if (s === "wd" || s === "workingdays" || s === "workeddays") g.wd = j;
      else if (/^usedel|^el$/.test(s)) g.el = j;
      else if (/^usedcl|^cl$/.test(s)) g.cl = j;
      else if (/^paidday/.test(s)) g.paid = j;
    }
    if (g.wd < 0) out.warnings.push(`${MONTHS[mh.month - 1].toUpperCase()}: no WD column under the month header.`);
    if (groups.some((x) => x.month === g.month)) out.warnings.push(`${MONTHS[mh.month - 1].toUpperCase()} appears twice; the first is used.`);
    else groups.push(g);
    lastMonthEnd = end;
  }
  if (!groups.length) out.errors.push("No month columns (JAN'xx … DEC'xx) found.");
  out.months = groups.map((g) => g.month).sort((a, b) => a - b);

  const after = (re: RegExp) => find(re, Math.max(0, lastMonthEnd));
  const tail = {
    enjoyed: after(/enjoyed/),
    balFromOpening: after(/^elbal/),
    twd: after(/^twd/),
    earned: after(/^elearn/),
    balance: after(/^balel/),
    cl: after(/^balcl/),
  };
  if (out.year === null) {
    const m = tail.balance >= 0 ? /(\d{4})/.exec(top[tail.balance]) : null;
    if (m) out.year = Number(m[1]);
  }
  if (out.year === null) out.errors.push("Could not tell which year the sheet is for.");
  if (tail.cl >= 0) {
    // The quota sits on the sub-header row, under or just right of "BAL CL IN <year>".
    for (let i = tail.cl; i <= tail.cl + 1 && out.clQuota === null; i++) {
      const q = num(matrix[h1 + 1]?.[i]);
      if (q !== null && q > 0 && q <= 31) out.clQuota = q;
    }
  }
  if (col.card < 0 || out.errors.length) return out;

  const withData = new Set<number>();
  const seen = new Set<string>();
  for (let r = h1 + 2; r < matrix.length; r++) {
    const row = matrix[r];
    const rawCard = row[col.card];
    const card = (typeof rawCard === "number" ? String(rawCard) : String(rawCard ?? "")).trim();
    if (!card || /^total/i.test(card)) continue;
    const rowNumber = r + 1;
    if (seen.has(card)) {
      out.warnings.push(`Row ${rowNumber}: card ${card} appears more than once; the later row is skipped.`);
      continue;
    }
    seen.add(card);
    const months: ElImportMonth[] = [];
    for (const g of groups) {
      const cell = (i: number) => (i >= 0 ? num(row[i]) : null);
      const wd = cell(g.wd) ?? 0;
      const el = cell(g.el) ?? 0;
      const cl = cell(g.cl) ?? 0;
      const paid = cell(g.paid);
      const bad = [wd, el, cl].some((v) => v < 0 || v > 31);
      if (bad) {
        out.errors.push(`Row ${rowNumber} (card ${card}), ${MONTHS[g.month - 1].toUpperCase()}: days must be between 0 and 31.`);
        continue;
      }
      if (wd || el || cl) withData.add(g.month);
      const computed = r2(wd + el + cl);
      months.push({ month: g.month, worked_days: r2(wd), used_el: r2(el), used_cl: r2(cl), paid_days: paid !== null && r2(paid) !== computed ? Math.round(paid * 10) / 10 : null });
    }
    const clRaw = tail.cl >= 0 ? row[tail.cl] : "";
    const left = /^left/i.test(String(clRaw ?? "").trim());
    const dojRaw = col.doj >= 0 ? row[col.doj] : null;
    const doj = dojRaw === "" || dojRaw == null ? null : parseDate(typeof dojRaw === "number" ? String(dojRaw) : String(dojRaw));
    if (dojRaw !== "" && dojRaw != null && !doj) out.warnings.push(`Row ${rowNumber} (card ${card}): DOJ is not a date.`);
    const t = (i: number) => (i >= 0 ? num(row[i]) : null);
    out.rows.push({
      rowNumber,
      card,
      opening: col.opening >= 0 ? num(row[col.opening]) : null,
      date_of_joining: doj,
      salary_type: col.salary >= 0 ? String(row[col.salary] ?? "").trim() || null : null,
      months,
      left,
      sheet: { twd: t(tail.twd), enjoyed: t(tail.enjoyed), earned: t(tail.earned), balance: t(tail.balance), bal_from_opening: t(tail.balFromOpening), cl_balance: left ? null : t(tail.cl) },
    });
  }
  out.monthsWithData = [...withData].sort((a, b) => a - b);
  return out;
}

/**
 * The sheet types BAL CL in by hand, so it can differ from quota − Σ USED CL (Jan–Apr have no USED CL
 * column). The difference is kept as a CL adjustment so the register shows the sheet's balance.
 */
export function sheetClAdjust(r: Pick<ElImportRow, "left" | "months" | "sheet">, quota: number): number {
  if (r.left || r.sheet.cl_balance === null) return 0;
  const used = r.months.reduce((a, m) => a + m.used_cl, 0);
  return Math.round((r.sheet.cl_balance - (quota - used)) * 100) / 100;
}
