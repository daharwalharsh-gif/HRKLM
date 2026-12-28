/**
 * Reads the company bonus sheet ("Bonus Sheet 2026-27 Payable"): one row per employee with
 * EMP TYPE, the paid days of each month (a "Working Days" column under each month's date),
 * Advance Due and the amount already paid. A wage typed by hand instead of the class formula
 * is kept as a per-employee override.
 */
import * as XLSX from "xlsx";
import type { BonusClass } from "@/data/types";

export interface BonusImportRow {
  row: number;
  card: string;
  cls: BonusClass | null;
  /** Paid days by "YYYY-MM" (only months that have data anywhere in the sheet). */
  days: Record<string, number>;
  first_rate: number | null;
  revised_rate: number | null;
  advance_due: number;
  paid: number;
  remarks: string | null;
}

export interface BonusImportParse {
  sheet: string;
  fy_start: number | null;
  months: string[];
  /** Months with at least one non-zero value. */
  months_with_data: string[];
  /** Months filled for most employees (half or more of the fullest month); a month with only a few rows typed is still open. */
  months_complete: string[];
  /** Employees with days in each month. */
  month_counts: Record<string, number>;
  /** Month divisors found in the sheet (row above the headers), by "YYYY-MM". */
  divisors: Record<string, number>;
  rows: BonusImportRow[];
  errors: string[];
  warnings: string[];
}

const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};

export function classOf(v: unknown): BonusClass | null {
  const s = norm(v);
  if (s === "skilled" || s === "highlyskilled") return "skilled";
  if (s === "semiskilled") return "semi_skilled";
  if (s === "unskilled") return "unskilled";
  return null;
}

/** Excel date serial or a date cell → "YYYY-MM". */
function ymOf(v: unknown): string | null {
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, "0")}` : null;
  }
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}`;
  return null;
}

export function parseBonusSheet(buf: ArrayBuffer | Uint8Array, sheetName?: string): BonusImportParse {
  const wb = XLSX.read(buf, { type: "array", cellFormula: true });
  const name = sheetName ?? wb.SheetNames.find((n) => /bonus/i.test(n)) ?? wb.SheetNames[0];
  const ws = wb.Sheets[name];
  const out: BonusImportParse = { sheet: name.trim(), fy_start: null, months: [], months_with_data: [], months_complete: [], month_counts: {}, divisors: {}, rows: [], errors: [], warnings: [] };
  if (!ws?.["!ref"]) {
    out.errors.push("The sheet is empty.");
    return out;
  }
  const range = XLSX.utils.decode_range(ws["!ref"]);
  const cell = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;

  // Header row: the one with "Emp Id" and "EMP TYPE".
  let hr = -1;
  for (let r = 0; r <= Math.min(range.e.r, 15) && hr < 0; r++) {
    const labels = Array.from({ length: range.e.c + 1 }, (_, c) => norm(cell(r, c)?.v));
    if (labels.some((l) => l === "empid" || l === "cardno") && labels.some((l) => l === "emptype")) hr = r;
  }
  if (hr < 0) {
    out.errors.push('No header row with "Emp Id" and "EMP TYPE" was found.');
    return out;
  }
  const col = (re: RegExp) => {
    for (let c = 0; c <= range.e.c; c++) if (re.test(norm(cell(hr, c)?.v))) return c;
    return -1;
  };
  const C = {
    id: col(/^(empid|cardno)$/),
    type: col(/^emptype$/),
    first: col(/^1stwages$/),
    revised: col(/^2ndwages$/),
    advance: col(/^advancedue$/),
    paid: col(/^paid/),
    remarks: col(/^remarks$/),
  };
  if (C.id < 0 || C.type < 0) {
    out.errors.push("The Emp Id / EMP TYPE columns are missing.");
    return out;
  }
  // Month columns: "Working Days" headers, with the month's date in the row above (or two above).
  const monthCols: { c: number; ym: string; salaryCol: number }[] = [];
  for (let c = 0; c <= range.e.c; c++) {
    if (norm(cell(hr, c)?.v) !== "workingdays") continue;
    let ym: string | null = null;
    for (let r = hr - 1; r >= 0 && !ym; r--) ym = ymOf(cell(r, c)?.v);
    if (!ym) {
      out.warnings.push(`Column ${XLSX.utils.encode_col(c)}: no month date above "Working Days"; skipped.`);
      continue;
    }
    // "Bonus Salary" column of the same month (two to the right) carries the divisor above it.
    let salaryCol = -1;
    for (let k = c + 1; k <= Math.min(range.e.c, c + 3); k++) if (norm(cell(hr, k)?.v) === "bonussalary") salaryCol = k;
    monthCols.push({ c, ym, salaryCol });
  }
  if (!monthCols.length) {
    out.errors.push('No month columns ("Working Days" under a month date) were found.');
    return out;
  }
  out.months = monthCols.map((m) => m.ym);
  out.fy_start = Number(out.months[0].slice(0, 4)) - (Number(out.months[0].slice(5)) < 4 ? 1 : 0);
  for (const m of monthCols) {
    if (m.salaryCol < 0) continue;
    for (let r = hr - 1; r >= 0; r--) {
      const v = cell(r, m.salaryCol)?.v;
      if (typeof v === "number" && v >= 20 && v <= 31) {
        out.divisors[m.ym] = v;
        break;
      }
    }
  }

  const withData = new Set<string>();
  const counts: Record<string, number> = {};
  const seen = new Set<string>();
  for (let r = hr + 1; r <= range.e.r; r++) {
    const rawId = cell(r, C.id)?.v;
    const card = (typeof rawId === "number" ? String(rawId) : String(rawId ?? "")).trim();
    if (!card || /total/i.test(card)) continue;
    if (seen.has(card)) {
      out.warnings.push(`Row ${r + 1}: Emp Id ${card} appears more than once; the later row is skipped.`);
      continue;
    }
    seen.add(card);
    const cls = classOf(cell(r, C.type)?.v);
    if (!cls) out.warnings.push(`Row ${r + 1} (Emp Id ${card}): EMP TYPE is not Skilled / Semi-skilled / Unskilled.`);
    const days: Record<string, number> = {};
    for (const m of monthCols) {
      const d = num(cell(r, m.c)?.v);
      days[m.ym] = d;
      if (d) {
        withData.add(m.ym);
        counts[m.ym] = (counts[m.ym] ?? 0) + 1;
      }
    }
    const typed = (c: number) => {
      if (c < 0) return null;
      const x = cell(r, c);
      return x && !x.f && num(x.v) > 0 ? num(x.v) : null;
    };
    out.rows.push({
      row: r + 1,
      card,
      cls,
      days,
      first_rate: typed(C.first),
      revised_rate: typed(C.revised),
      advance_due: C.advance >= 0 ? num(cell(r, C.advance)?.v) : 0,
      paid: C.paid >= 0 ? num(cell(r, C.paid)?.v) : 0,
      remarks: C.remarks >= 0 ? String(cell(r, C.remarks)?.v ?? "").trim() || null : null,
    });
  }
  out.months_with_data = out.months.filter((m) => withData.has(m));
  out.month_counts = Object.fromEntries(out.months.map((m) => [m, counts[m] ?? 0]));
  const fullest = Math.max(0, ...Object.values(counts));
  out.months_complete = out.months_with_data.filter((m) => (counts[m] ?? 0) >= fullest / 2);
  // Only months that carry data are imported, so later months fill in from payroll.
  for (const row of out.rows) for (const m of out.months) if (!withData.has(m)) delete row.days[m];
  if (!out.rows.length) out.errors.push("No employee rows were found under the header.");
  return out;
}
