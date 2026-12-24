import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { DEFAULT_LEAVE_POLICY } from "./constants";
import { computeElRow, emptyMonth, type ElMonth } from "./el";
import { parseElRegister, sheetClAdjust } from "./el-import";

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** A small workbook in the leave sheet's layout (synthetic people). */
function sheetBuffer() {
  const top: (string | number)[] = ["Card No", "EMP. NAME", "Father / Husband", "2026 \n(Opening EL)", "DOJ", "SALARY"];
  const sub: (string | number)[] = ["", "", "", "", "", ""];
  const merges: XLSX.Range[] = [];
  MON.forEach((m, i) => {
    const cols = i < 4 ? ["WD", "USED EL", "Paid Day"] : ["WD", "USED EL", "USED CL", "Paid Day"];
    merges.push({ s: { r: 0, c: top.length }, e: { r: 0, c: top.length + cols.length - 1 } });
    top.push(`${m}'26`, ...cols.slice(1).map(() => ""));
    sub.push(...cols);
  });
  top.push("Comp\n240 days", "ENJOYED EL", "EL Bal from open EL -2026", "TWD", "EL EARN", "BAL EL IN 2026", "BAL CL IN 2026");
  sub.push("", "", "", "", "", "", 7);
  const month = (wd: number, el: number, cl: number | null, paid: number) => (cl === null ? [wd, el, paid] : [wd, el, cl, paid]);
  const r1 = ["12", "Test Person A", "Parent A", 8, "15/1/2025", "SALARY", ...month(25, 1, null, 27), ...month(24, 0, null, 25), ...month(0, 0, null, 0), ...month(0, 0, null, 0)];
  for (let i = 4; i < 12; i++) r1.push(...month(i === 4 ? 23.5 : 0, i === 4 ? 2 : 0, i === 4 ? 1 : 0, i === 4 ? 26.5 : 0));
  r1.push("", 3, 5, 72.5, 4, 9, 6);
  const r2 = [345, "Test Person B", "Parent B", -2.5, "", "PCR", ...month(10, 0, null, 10)];
  for (let i = 1; i < 12; i++) r2.push(...(i < 4 ? month(0, 0, null, 0) : month(0, 0, 0, 0)));
  r2.push("", 0, -2.5, 10, 0, -2.5, "Left");
  const ws = XLSX.utils.aoa_to_sheet([top, sub, r1, r2, ["", "TOTAL"]]);
  ws["!merges"] = merges;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

const toMonths = (ms: { month: number; worked_days: number; used_el: number; used_cl: number; paid_days: number | null }[]): ElMonth[] =>
  Array.from({ length: 12 }, (_, i) => {
    const m = ms.find((x) => x.month === i + 1);
    return m ? { ...emptyMonth(i + 1), ...m } : emptyMonth(i + 1);
  });

describe("parseElRegister", () => {
  it("reads the two-row header layout", () => {
    const p = parseElRegister(sheetBuffer());
    expect(p.errors).toEqual([]);
    expect(p.year).toBe(2026);
    expect(p.months).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(p.monthsWithData).toEqual([1, 2, 5]);
    expect(p.clQuota).toBe(7);
    expect(p.rows).toHaveLength(2);
    const [a, b] = p.rows;
    expect(a).toMatchObject({ card: "12", opening: 8, date_of_joining: "2025-01-15", salary_type: "SALARY", left: false });
    expect(a.months[0]).toEqual({ month: 1, worked_days: 25, used_el: 1, used_cl: 0, paid_days: 27 }); // 27 ≠ 26 → kept
    expect(a.months[4]).toEqual({ month: 5, worked_days: 23.5, used_el: 2, used_cl: 1, paid_days: null }); // = WD+EL+CL
    expect(b).toMatchObject({ card: "345", opening: -2.5, date_of_joining: null, left: true });
  });

  it("matches the sheet's own EL EARN and BAL EL", () => {
    const p = parseElRegister(sheetBuffer());
    for (const r of p.rows) {
      const el = computeElRow({ opening: r.opening ?? 0, months: toMonths(r.months), date_of_joining: r.date_of_joining, left: r.left, asOf: "2026-12-31" }, DEFAULT_LEAVE_POLICY);
      expect(el.earned).toBe(r.sheet.earned);
      expect(el.balance).toBe(r.sheet.balance);
      expect(el.twd).toBe(r.sheet.twd);
    }
  });

  it("rejects a sheet without the register headers", () => {
    const ws = XLSX.utils.aoa_to_sheet([["Name", "Salary"], ["x", 1]]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "S");
    const p = parseElRegister(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    expect(p.errors.length).toBeGreaterThan(0);
    expect(p.rows).toHaveLength(0);
  });
});

/* The real leave register (git-ignored, contains personal data). Only aggregate counts are printed. */
const REAL = resolve(process.cwd(), "data/leave-register.xlsx");

describe.skipIf(!existsSync(REAL))("real EL register (local only)", () => {
  it("reproduces EL EARN and BAL EL for every row", () => {
    const p = parseElRegister(readFileSync(REAL));
    expect(p.errors).toEqual([]);
    let compared = 0;
    let earnedOk = 0;
    let balanceOk = 0;
    let twdOk = 0;
    let enjoyedOk = 0;
    let clCompared = 0;
    let clOk = 0;
    let clAdjOk = 0;
    const mismatchRows: number[] = [];
    for (const r of p.rows) {
      if (r.sheet.balance === null && r.sheet.earned === null) continue;
      compared++;
      const el = computeElRow({ opening: r.opening ?? 0, months: toMonths(r.months), date_of_joining: r.date_of_joining, left: r.left, asOf: "2026-12-31" }, DEFAULT_LEAVE_POLICY);
      const e = el.earned === r.sheet.earned;
      const b = Math.abs(el.balance - (r.sheet.balance ?? 0)) < 1e-6;
      if (e) earnedOk++;
      if (b) balanceOk++;
      if (r.sheet.twd !== null && Math.abs(el.twd - r.sheet.twd) < 1e-6) twdOk++;
      if (r.sheet.enjoyed !== null && Math.abs(el.enjoyed - r.sheet.enjoyed) < 1e-6) enjoyedOk++;
      if (!r.left && r.sheet.cl_balance !== null) {
        clCompared++;
        if (el.cl_balance === r.sheet.cl_balance) clOk++;
        const adj = computeElRow({ opening: 0, months: toMonths(r.months), date_of_joining: null, asOf: "2026-12-31", cl_adjust: sheetClAdjust(r, 7) }, DEFAULT_LEAVE_POLICY);
        if (adj.cl_balance === r.sheet.cl_balance) clAdjOk++;
      }
      if (!e || !b) mismatchRows.push(r.rowNumber);
    }
    console.log(
      `[real EL register] year ${p.year}, months ${p.months.length} (with data: ${p.monthsWithData.length}), rows ${p.rows.length}, ` +
        `compared ${compared}, EL earned match ${earnedOk}, balance EL match ${balanceOk}, TWD match ${twdOk}, enjoyed match ${enjoyedOk}, CL balance = 7 − USED CL ${clOk}/${clCompared} (with sheet adjustment ${clAdjOk}), CL quota ${p.clQuota}, ` +
        `negative opening ${p.rows.filter((r) => (r.opening ?? 0) < 0).length}, left ${p.rows.filter((r) => r.left).length}, warnings ${p.warnings.length}` +
        (mismatchRows.length ? `, mismatching sheet rows: ${mismatchRows.slice(0, 20).join(",")}` : ""),
    );
    expect(compared).toBeGreaterThan(0);
    expect(earnedOk).toBe(compared);
    expect(balanceOk).toBe(compared);
    expect(clAdjOk).toBe(clCompared);
  });
});
