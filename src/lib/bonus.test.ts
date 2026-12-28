import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { KLM_BONUS_RULES, bonusDivisor, computeBonus, fyMonths, type BonusClass } from "./bonus";

describe("bonus rules", () => {
  it("lists the financial year April–March", () => {
    expect(fyMonths(2026)).toEqual(["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"]);
  });
  it("uses days minus Sundays as the divisor unless overridden", () => {
    expect(bonusDivisor(KLM_BONUS_RULES, "2026-11")).toBe(25);
    expect(bonusDivisor({ ...KLM_BONUS_RULES, divisors: { "2027-01": 27 } }, "2027-01")).toBe(27);
  });
  it("computes 8.33% of the monthly bonus salaries, less advance and amounts paid", () => {
    const r = computeBonus(2026, { cls: "skilled", days: { "2026-04": 26, "2026-10": 27 }, advance_due: 100, paid: 50 });
    const apr = Math.round((16025 / 26) * 26);
    const oct = Math.round((16251 / 27) * 27);
    expect(r.total_bonus_salary).toBe(apr + oct);
    expect(r.bonus).toBe(Math.ceil(((apr + oct) * 8.33) / 100));
    expect(r.amount).toBe(r.bonus - 100);
    expect(r.payable).toBe(r.amount - 50);
  });
  it("needs a class", () => {
    expect(computeBonus(2026, { cls: null, days: {}, advance_due: 0, paid: 0 }).error).toMatch(/class/);
  });
});

// Local only: recompute the real bonus sheet (git-ignored data/) row by row. Prints counts only.
const SHEET = "data/bonus-sheet.xlsx";
describe.skipIf(!existsSync(SHEET))("real bonus sheet (local only)", () => {
  it("reproduces Bonus Sheet 2026-27 Payable", () => {
    const wb = XLSX.read(readFileSync(SHEET), { type: "buffer", cellFormula: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const n = (a: string) => Number(ws[a]?.v ?? 0) || 0;
    const dayCols = ["J", "N", "R", "V", "Z", "AD", "AH", "AL", "AP", "AT", "AX", "BB"];
    const salCols = ["L", "P", "T", "X", "AB", "AF", "AJ", "AN", "AR", "AV", "AZ", "BD"];
    const months = fyMonths(2026);
    // The sheet's own divisors (row 2): two of them (Jan, Mar 2027) differ from days − Sundays.
    const divisors = Object.fromEntries(months.map((ym, k) => [ym, n(salCols[k] + "2")]));
    const rules = { ...KLM_BONUS_RULES, divisors };
    const cls: Record<string, BonusClass> = { skilled: "skilled", "semi-skilled": "semi_skilled", unskilled: "unskilled" };
    const miss: Record<string, number> = {};
    let rows = 0;
    for (let r = 5; r <= 700; r++) {
      if (!ws["BG" + r]?.f || !ws["B" + r] || ws["B" + r].v === "") continue;
      rows++;
      const c = cls[String(ws["F" + r]?.v ?? "").trim().toLowerCase()] ?? null;
      const days = Object.fromEntries(months.map((ym, k) => [ym, n(dayCols[k] + r)]));
      // A wage typed by hand in the sheet (instead of the class formula) is a per-employee override.
      const first = ws["G" + r]?.f ? null : n("G" + r) || null;
      const revised = ws["I" + r]?.f ? null : n("I" + r) || null;
      const got = computeBonus(2026, { cls: c, days, advance_due: n("BI" + r), paid: n("BK" + r), first_rate: first, revised_rate: revised }, rules);
      const want = { total: n("BG" + r), bonus: n("BH" + r), amount: n("BJ" + r), payable: n("BL" + r) };
      const cmp: [string, number, number][] = [["total", got.total_bonus_salary, want.total], ["bonus", got.bonus, want.bonus], ["amount", got.amount, want.amount], ["payable", got.payable, want.payable]];
      got.months.forEach((m, k) => cmp.push([`month ${m.ym}`, m.bonus_salary, n(salCols[k] + r)]));
      for (const [k, a, b] of cmp) if (a !== b) miss[k] = (miss[k] ?? 0) + 1;
    }
    const sheetDivs = months.map((ym) => `${ym.slice(5)}:${divisors[ym]}`).join(" ");
    const ours = months.map((ym) => `${ym.slice(5)}:${bonusDivisor(KLM_BONUS_RULES, ym)}`).join(" ");
    console.log(`bonus sheet: ${rows} rows; mismatches:`, JSON.stringify(miss), `\n  sheet divisors ${sheetDivs}\n  days − Sundays ${ours}`);
    expect(rows).toBeGreaterThan(150);
    expect(Object.keys(miss)).toEqual([]);
  });
});

describe.skipIf(!existsSync(SHEET))("bonus sheet import (local only)", () => {
  it("reads classes, months, divisors and amounts", async () => {
    const { parseBonusSheet } = await import("./bonus-import");
    const p = parseBonusSheet(readFileSync(SHEET));
    expect(p.months_complete).toHaveLength(8);
    const counts = { rows: p.rows.length, withClass: p.rows.filter((r) => r.cls).length, months: p.months.length, withData: p.months_with_data.length, complete: p.months_complete.length, overrides: p.rows.filter((r) => r.first_rate || r.revised_rate).length, advance: p.rows.filter((r) => r.advance_due).length, paid: p.rows.filter((r) => r.paid).length };
    console.log("bonus import:", JSON.stringify(counts), "fy", p.fy_start, "divisors", JSON.stringify(p.divisors), "errors", p.errors.length, "warnings", p.warnings.length);
    expect(p.errors).toEqual([]);
    expect(p.fy_start).toBe(2026);
    expect(p.months).toHaveLength(12);
    // recompute with the parsed rows: same totals as the sheet's formulas
    const wb = XLSX.read(readFileSync(SHEET), { type: "buffer", cellFormula: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    let same = 0;
    for (const r of p.rows) {
      const got = computeBonus(p.fy_start!, { cls: r.cls, days: r.days, advance_due: r.advance_due, paid: r.paid, first_rate: r.first_rate, revised_rate: r.revised_rate }, { ...KLM_BONUS_RULES, divisors: p.divisors });
      if (got.payable === (Number(ws["BL" + r.row]?.v) || 0) && got.bonus === (Number(ws["BH" + r.row]?.v) || 0)) same++;
    }
    console.log(`bonus import: ${same}/${p.rows.length} rows give the sheet's bonus and payable`);
    expect(same).toBe(p.rows.length);
  });
});
