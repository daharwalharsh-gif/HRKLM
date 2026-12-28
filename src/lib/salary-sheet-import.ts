/**
 * Reads the company's monthly salary sheet: the SALARY tab (monthly-paid staff, one row per
 * employee with rate, Basic + VDA, HRA, days, advance and arrear) and the tailor (WAGES) tab
 * (piece-rate: gross, production earnings, days, arrears, advance). Columns are found by their
 * header labels; an EPF or ESI typed by hand instead of the sheet's formula is kept as typed.
 */
import * as XLSX from "xlsx";
import type { SkillLevel } from "@/data/types";

export interface SalaryImportRow {
  tab: string;
  row: number;
  card: string;
  kind: "monthly" | "piece_rate";
  esic: string | null;
  uan: string | null;
  department: string | null;
  skill: SkillLevel | null;
  /** Monthly: salary rate; piece-rate: gross salary. */
  rate: number;
  basic_rate: number;
  hra_rate: number;
  earn_wages: number | null;
  working_days: number;
  el: number;
  cl: number;
  holidays: number;
  advance: number;
  arrear: number;
  /** EPF / ESI typed over the formula (null = the sheet's formula). */
  epf_typed: number | null;
  esi_typed: number | null;
  /** The sheet's Salary Payable (null when it shows NA or is empty). */
  payable: number | null;
}

export interface SalaryImportParse {
  /** "YYYY-MM-01" from the tab name (e.g. "SALARY_NOVEMBER- 26"), if it says. */
  month: string | null;
  tabs: { name: string; kind: "monthly" | "piece_rate"; rows: number }[];
  rows: SalaryImportRow[];
  errors: string[];
  warnings: string[];
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const num = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};
const text = (v: unknown) => {
  if (v == null) return null;
  const s = typeof v === "number" ? String(Math.round(v)) : String(v).trim();
  return s || null;
};

export function skillOf(v: unknown): SkillLevel | null {
  const s = norm(v);
  if (s === "highlyskilled") return "highly_skilled";
  if (s === "skilled") return "skilled";
  if (s === "semiskilled") return "semi_skilled";
  if (s === "unskilled") return "unskilled";
  return null;
}

/** "SALARY_NOVEMBER- 26" → "2026-11-01". */
export function monthFromName(name: string): string | null {
  const up = name.toUpperCase();
  const m = MONTHS.findIndex((x) => up.includes(x));
  const y = up.match(/(20\d{2})|[-\s_](\d{2})\s*$/);
  if (m < 0 || !y) return null;
  const year = y[1] ? Number(y[1]) : 2000 + Number(y[2]);
  return `${year}-${String(m + 1).padStart(2, "0")}-01`;
}

export function parseSalarySheet(buf: ArrayBuffer | Uint8Array): SalaryImportParse {
  const wb = XLSX.read(buf, { type: "array", cellFormula: true });
  const out: SalaryImportParse = { month: null, tabs: [], rows: [], errors: [], warnings: [] };
  const seen = new Map<string, string>();
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws?.["!ref"]) continue;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    const cell = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
    let hr = -1;
    for (let r = 0; r <= Math.min(range.e.r, 12) && hr < 0; r++) {
      for (let c = 0; c <= Math.min(range.e.c, 10); c++) if (norm(cell(r, c)?.v) === "cardno") hr = r;
    }
    if (hr < 0) continue;
    const labels = Array.from({ length: range.e.c + 1 }, (_, c) => norm(cell(hr, c)?.v));
    const col = (...names: string[]) => {
      for (const n of names) {
        const i = labels.indexOf(n);
        if (i >= 0) return i;
      }
      return -1;
    };
    const kind: "monthly" | "piece_rate" = col("earnwages") >= 0 ? "piece_rate" : "monthly";
    const C = {
      card: col("cardno"),
      esic: col("esicno"),
      uan: col("uanno"),
      dept: col("department"),
      cls: col("class"),
      rate: kind === "monthly" ? col("salaryrate") : col("grosssalary"),
      basic: col("basicvdarate"),
      hra: col("hra"),
      earn: col("earnwages"),
      wd: col("workingdays"),
      el: col("el"),
      cl: col("cl"),
      hld: col("hld"),
      advance: col("advance"),
      arrear: col("arrear", "arrears"),
      epf: col("epf"),
      esi: col("esi"),
      payable: col("salarypayable"),
    };
    const missing = Object.entries({ "Card No": C.card, [kind === "monthly" ? "Salary Rate" : "Gross Salary"]: C.rate, "Working Days": C.wd, EL: C.el, CL: C.cl, HLD: C.hld })
      .filter(([, c]) => c < 0)
      .map(([k]) => k);
    if (kind === "monthly" && (C.basic < 0 || C.hra < 0)) missing.push("BASIC +VDA RATE / HRA");
    if (missing.length) {
      out.warnings.push(`Tab "${name.trim()}": columns ${missing.join(", ")} not found; tab skipped.`);
      continue;
    }
    out.month ??= monthFromName(name);
    let count = 0;
    for (let r = hr + 1; r <= range.e.r; r++) {
      const card = text(cell(r, C.card)?.v);
      const rate = num(cell(r, C.rate)?.v);
      if (!card || !rate || /total/i.test(card)) continue;
      if (seen.has(card)) {
        out.warnings.push(`Card No ${card} is on "${seen.get(card)}" and "${name.trim()}" (row ${r + 1}); the second row is skipped.`);
        continue;
      }
      seen.set(card, name.trim());
      const typed = (c: number) => {
        if (c < 0) return null;
        const x = cell(r, c);
        return x && !x.f && x.v !== "" && x.v != null && Number.isFinite(Number(x.v)) ? Number(x.v) : null;
      };
      const payCell = C.payable >= 0 ? cell(r, C.payable)?.v : null;
      out.rows.push({
        tab: name.trim(),
        row: r + 1,
        card,
        kind,
        esic: C.esic >= 0 ? text(cell(r, C.esic)?.v) : null,
        uan: C.uan >= 0 ? text(cell(r, C.uan)?.v) : null,
        department: C.dept >= 0 ? text(cell(r, C.dept)?.v) : null,
        skill: C.cls >= 0 ? skillOf(cell(r, C.cls)?.v) : null,
        rate,
        basic_rate: kind === "monthly" ? num(cell(r, C.basic)?.v) : 0,
        hra_rate: kind === "monthly" ? num(cell(r, C.hra)?.v) : 0,
        earn_wages: kind === "piece_rate" ? num(cell(r, C.earn)?.v) : null,
        working_days: num(cell(r, C.wd)?.v),
        el: num(cell(r, C.el)?.v),
        cl: num(cell(r, C.cl)?.v),
        holidays: num(cell(r, C.hld)?.v),
        advance: C.advance >= 0 ? num(cell(r, C.advance)?.v) : 0,
        arrear: C.arrear >= 0 ? num(cell(r, C.arrear)?.v) : 0,
        epf_typed: typed(C.epf),
        esi_typed: typed(C.esi),
        payable: typeof payCell === "number" ? payCell : null,
      });
      count++;
    }
    out.tabs.push({ name: name.trim(), kind, rows: count });
  }
  if (!out.tabs.length) out.errors.push('No salary tab found (a header row with "Card No", rate and day columns).');
  else if (!out.rows.length) out.errors.push("No employee rows were found under the headers.");
  return out;
}
