/**
 * Advance Pay import: a CSV or Excel list with one row per advance.
 *
 * Columns (found by name, any order): Employee ID, Name (only to check the match), Amount,
 * Paid on, Deduct from, Installments, Remarks. Dates are read Indian style (dd/mm/yyyy);
 * a blank "Paid on" is today and a blank "Deduct from" is the month it was paid.
 */
import * as XLSX from "xlsx";
import { parseDate, parseMoney } from "./import-map";
import { monthStart, todayISO } from "./format";

export const ADVANCE_IMPORT_HEADERS = ["Employee ID", "Name", "Amount", "Paid on", "Deduct from", "Installments", "Remarks"];

export interface AdvanceImportRow {
  /** Row number in the file (1 = first line). */
  line: number;
  card: string;
  name: string;
  amount: number | null;
  paid_on: string | null;
  /** First day of the first month to deduct from. */
  deduct_month: string | null;
  installments: number;
  remarks: string | null;
  /** Why the row cannot be imported (null = fine). */
  error: string | null;
}

export interface AdvanceImportParse {
  rows: AdvanceImportRow[];
  /** Problems with the whole file (no usable columns…). */
  errors: string[];
}

const norm = (h: unknown) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

const COLS = {
  card: ["employeeid", "empid", "employeecode", "empcode", "cardno", "card", "code", "id", "employeeno", "empno", "staffid"],
  name: ["name", "employeename", "empname", "employee", "fullname"],
  amount: ["amount", "advance", "advanceamount", "amt", "amountrs", "rs", "totalamount", "totaladvance"],
  paid: ["paidon", "date", "paiddate", "advancedate", "dateofpayment", "paymentdate", "givenon", "dateofadvance"],
  month: ["deductfrom", "deductmonth", "month", "deductin", "recoverymonth", "deductfrommonth", "salarymonth", "deductionmonth", "from"],
  inst: ["installments", "installment", "noofinstallments", "emi", "emis", "months", "noofmonths"],
  remarks: ["remarks", "remark", "reason", "note", "notes", "purpose", "description"],
} as const;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const ym = (y: number, m: number) => (m >= 1 && m <= 12 && y >= 2000 && y <= 2100 ? `${y}-${String(m).padStart(2, "0")}-01` : null);

/** "2026-12", "12/2026", "Dec 2026", "December-26", a date or an Excel serial → "YYYY-MM-01". */
export function parseMonth(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return ym(+m[1], +m[2]);
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return ym(+m[2], +m[1]);
  m = /^([a-z]{3,9})[\s\-'’,.]*(\d{2}|\d{4})$/i.exec(s);
  if (m) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    const y = m[2].length === 2 ? 2000 + +m[2] : +m[2];
    return mo ? ym(y, mo) : null;
  }
  const d = parseDate(s);
  return d ? monthStart(d) : null;
}

/** Read a CSV or Excel file of advances. */
export function parseAdvanceSheet(buf: ArrayBuffer | Uint8Array, fileName = "advances.csv"): AdvanceImportParse {
  const csv = /\.(csv|txt)$/i.test(fileName);
  // CSV cells stay text so 01/12/2026 is not read as 12 January (US order).
  const wb = XLSX.read(buf, { type: "array", raw: csv, cellDates: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return { rows: [], errors: ["The file is empty."] };
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: true, blankrows: true });
  const hIdx = matrix.findIndex((r) => {
    const n = r.map(norm);
    return n.some((h) => (COLS.card as readonly string[]).includes(h)) && n.some((h) => (COLS.amount as readonly string[]).includes(h));
  });
  if (hIdx < 0) return { rows: [], errors: [`No "Employee ID" and "Amount" columns found. Use the headers: ${ADVANCE_IMPORT_HEADERS.join(", ")}.`] };
  const head = matrix[hIdx].map(norm);
  const col = (names: readonly string[]) => head.findIndex((h) => names.includes(h));
  const C = { card: col(COLS.card), name: col(COLS.name), amount: col(COLS.amount), paid: col(COLS.paid), month: col(COLS.month), inst: col(COLS.inst), remarks: col(COLS.remarks) };
  const text = (r: unknown[], i: number) => (i >= 0 ? String(r[i] ?? "").trim() : "");
  const today = todayISO();
  const rows: AdvanceImportRow[] = [];
  matrix.slice(hIdx + 1).forEach((r, k) => {
    if (!r.some((c) => String(c ?? "").trim())) return;
    const line = hIdx + k + 2;
    const card = text(r, C.card).replace(/\.0+$/, "");
    const amount = parseMoney(text(r, C.amount));
    const paidText = text(r, C.paid);
    const paid_on = paidText ? parseDate(paidText) : today;
    const monthText = text(r, C.month);
    const deduct_month = monthText ? parseMonth(monthText) : paid_on ? monthStart(paid_on) : null;
    const instText = text(r, C.inst);
    const installments = instText ? Number(instText) : 1;
    let error: string | null = null;
    if (!card) error = "Employee ID is missing";
    else if (amount == null || !(amount > 0)) error = "Amount must be more than ₹0";
    else if (!paid_on) error = `"${paidText}" is not a date (use dd/mm/yyyy)`;
    else if (!deduct_month) error = `"${monthText}" is not a month (use Dec 2026 or 12/2026)`;
    else if (!Number.isInteger(installments) || installments < 1 || installments > 24) error = "Installments must be a whole number from 1 to 24";
    else if (Math.floor(amount / installments) < 1) error = "The amount is too small for that many installments";
    rows.push({ line, card, name: text(r, C.name), amount, paid_on, deduct_month, installments: Number.isInteger(installments) ? installments : 1, remarks: text(r, C.remarks) || null, error });
  });
  return { rows, errors: rows.length ? [] : ["The file has headers but no advances."] };
}

/** A CSV with only the header row, to fill in. */
export const advanceTemplateCsv = () => `${ADVANCE_IMPORT_HEADERS.join(",")}\r\n`;
