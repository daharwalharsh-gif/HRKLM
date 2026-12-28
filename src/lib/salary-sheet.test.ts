import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { KLM_SHEET_RULES, computeSheetPay, roundNearest, roundUp, workingDaysInMonth, type SheetInput } from "./salary-sheet";

const base: SheetInput = { kind: "monthly", department: "Garments", rate: 16251, basic_rate: 8504, hra_rate: 3402, working_days: 21, el: 1, cl: 0, holidays: 2, advance: 0, arrear: 0, uan: "101234567890", esic: "1234567890", divisor: 25 };

describe("KLM salary sheet rules", () => {
  it("rounds like Excel", () => {
    expect(roundUp(8163.84)).toBe(8164);
    expect(roundUp(8000)).toBe(8000);
    expect(roundNearest(2.5)).toBe(3);
    expect(roundUp(-3.2)).toBe(-4);
  });

  it("uses days in the month minus Sundays as the divisor", () => {
    expect(workingDaysInMonth("2026-11-01", [0])).toBe(25);
    expect(workingDaysInMonth("2026-07-01", [0])).toBe(27);
    expect(workingDaysInMonth("2027-02-01", [0])).toBe(24);
  });

  it("computes a factory worker exactly as the sheet (round up)", () => {
    const r = computeSheetPay(base);
    expect(r.paid_days).toBe(24);
    expect(r.other_rate).toBe(16251 - 8504 - 3402);
    expect(r.basic).toBe(Math.ceil((8504 * 24) / 25));
    expect(r.hra).toBe(Math.ceil((3402 * 24) / 25));
    expect(r.due).toBe(r.basic + r.hra + r.other);
    expect(r.pf_salary).toBe(r.basic);
    expect(r.epf).toBe(Math.round(r.basic * 0.12));
    expect(r.esi).toBe(Math.ceil(r.basic * 0.0075));
    expect(r.payable).toBe(r.due - r.epf - r.esi);
    expect(r.steps.map((s) => s.label)).toContain("Salary payable");
  });

  it("rounds to the nearest rupee for Staff", () => {
    const r = computeSheetPay({ ...base, department: "STAFF", basic_rate: 10001, working_days: 23, el: 0, holidays: 0 });
    expect(r.rounding).toBe("nearest");
    expect(r.basic).toBe(Math.round((10001 * 23) / 25));
  });

  it("applies PF / ESI exemptions, the UAN rule and the caps", () => {
    expect(computeSheetPay({ ...base, uan: "EXMP." }).pf_salary).toBe(0);
    expect(computeSheetPay({ ...base, uan: "12345" }).pf_salary).toBe(0);
    expect(computeSheetPay({ ...base, esic: "EXMP." }).esi).toBe(0);
    const big = computeSheetPay({ ...base, rate: 60000, basic_rate: 30000, hra_rate: 12000, working_days: 23, holidays: 2, el: 0 });
    expect(big.pf_salary).toBe(KLM_SHEET_RULES.pf_wage_cap);
    expect(big.esi).toBe(0);
  });

  it("flags more paid days than the month has (the sheet's NA)", () => {
    const r = computeSheetPay({ ...base, working_days: 24, el: 1, holidays: 2 });
    expect(r.error).toMatch(/more than/);
    expect(r.payable).toBe(0);
  });

  it("pays piece-rate tailors on production with Basic from the gross rate", () => {
    const r = computeSheetPay({ ...base, kind: "piece_rate", rate: 14508, basic_rate: 0, hra_rate: 0, earn_wages: 15234.6, advance: 500, arrear: 100 });
    expect(r.due).toBe(15235);
    expect(r.basic).toBe(Math.ceil((14508 / 25) * 24));
    expect(r.other).toBe(15235 - r.basic);
    expect(r.payable).toBe(r.basic + r.other + 100 - r.epf - r.esi - 500);
  });
});

// Local only: recompute the real November sheet (git-ignored data/) and compare every row. Prints counts only.
const SHEET = "data/salary-sheet.xlsx";
describe.skipIf(!existsSync(SHEET))("real salary sheet (local only)", () => {
  it("reproduces every row of SALARY_NOVEMBER-26", () => {
    const wb = XLSX.read(readFileSync(SHEET), { type: "buffer", cellFormula: true });
    const n = (c: XLSX.CellObject | undefined) => (c == null || c.v === "" || c.v == null ? 0 : Number(c.v) || 0);
    const s = (c: XLSX.CellObject | undefined) => (c == null || c.v == null ? null : String(c.v));
    const fields = ["basic", "hra", "other", "due", "pf_salary", "epf", "esi", "payable"] as const;
    const miss: Record<string, number> = {};
    let rows = 0;
    // monthly-paid
    let ws = wb.Sheets[wb.SheetNames[0]];
    for (let r = 5; r <= 400; r++) {
      const w = ws["W" + r];
      if (!w?.f || !/Working/.test(w.f)) continue;
      rows++;
      const got = computeSheetPay({ kind: "monthly", department: s(ws["H" + r]), rate: n(ws["L" + r]), basic_rate: n(ws["N" + r]), hra_rate: n(ws["O" + r]), working_days: n(ws["R" + r]), el: n(ws["T" + r]), cl: n(ws["U" + r]), holidays: n(ws["V" + r]), advance: n(ws["AE" + r]), arrear: n(ws["AF" + r]), uan: s(ws["D" + r]), esic: s(ws["C" + r]), divisor: 25 });
      const want = { basic: n(ws["X" + r]), hra: n(ws["Y" + r]), other: n(ws["Z" + r]), due: n(ws["AA" + r]), pf_salary: n(ws["AB" + r]), epf: n(ws["AC" + r]), esi: n(ws["AD" + r]), payable: n(ws["AG" + r]) };
      for (const k of fields) if (got[k] !== want[k]) miss[`monthly ${k}`] = (miss[`monthly ${k}`] ?? 0) + 1;
    }
    // piece-rate tailors
    ws = wb.Sheets[wb.SheetNames[1]];
    for (let r = 2; r <= 200; r++) {
      const w = ws["S" + r];
      if (!w?.f || !/Working/.test(w.f)) continue;
      rows++;
      const got = computeSheetPay({ kind: "piece_rate", department: null, rate: n(ws["J" + r]), basic_rate: 0, hra_rate: 0, earn_wages: n(ws["K" + r]), working_days: n(ws["N" + r]), el: n(ws["P" + r]), cl: n(ws["Q" + r]), holidays: n(ws["R" + r]), advance: n(ws["AA" + r]), arrear: n(ws["Z" + r]), uan: s(ws["D" + r]), esic: s(ws["C" + r]), divisor: 25 });
      const want = { basic: n(ws["U" + r]), hra: 0, other: n(ws["V" + r]), due: n(ws["T" + r]), pf_salary: n(ws["W" + r]), epf: n(ws["X" + r]), esi: n(ws["Y" + r]), payable: n(ws["AB" + r]) };
      for (const k of fields) if (got[k] !== want[k]) miss[`tailor ${k}`] = (miss[`tailor ${k}`] ?? 0) + 1;
    }
    console.log(`salary sheet: ${rows} rows recomputed; mismatches by field:`, JSON.stringify(miss));
    expect(rows).toBeGreaterThan(150);
    // The only differences: one EPF typed by hand in the sheet, and that row's payable.
    expect(Object.values(miss).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2);
  });
});

describe.skipIf(!existsSync(SHEET))("salary sheet import (local only)", () => {
  it("reads both tabs and every row gives the sheet's payable", async () => {
    const { parseSalarySheet } = await import("./salary-sheet-import");
    const p = parseSalarySheet(readFileSync(SHEET));
    const typed = p.rows.filter((r) => r.epf_typed != null || r.esi_typed != null);
    let same = 0;
    let overridden = 0;
    for (const r of p.rows) {
      const got = computeSheetPay({ ...r, earn_wages: r.earn_wages ?? 0, divisor: 25 });
      const epf = r.epf_typed != null && r.epf_typed !== got.epf ? r.epf_typed : got.epf;
      const esi = r.esi_typed != null && r.esi_typed !== got.esi ? r.esi_typed : got.esi;
      if (epf !== got.epf || esi !== got.esi) overridden++;
      const gross = r.kind === "monthly" ? got.due : got.basic + got.other;
      const payable = got.error ? null : Math.max(gross + r.arrear - epf - esi - r.advance, 0);
      if (payable === r.payable) same++;
    }
    console.log("salary import:", JSON.stringify({ month: p.month, tabs: p.tabs.map((t) => [t.kind, t.rows]), rows: p.rows.length, typedCells: typed.length, overridden, same, skills: p.rows.filter((r) => r.skill).length, errors: p.errors.length, warnings: p.warnings.length }));
    expect(p.errors).toEqual([]);
    expect(p.month).toBe("2026-11-01");
    expect(same).toBe(p.rows.length);
  });
});
