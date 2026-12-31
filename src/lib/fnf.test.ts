import { describe, expect, it } from "vitest";
import { gratuityAmount, gratuityYears, leaveAmounts, ratesOf, salaryFromDays, sheetMonth } from "./fnf";

describe("F&F sheet workings", () => {
  it("salary of the month: ROUNDUP earned, PF 12%, ESI 0.75% rounded up", () => {
    const m = salaryFromDays("2026-12-01", ratesOf({ basic: 20000, hra: 0, gross_monthly: 20000 }), 27, 6);
    expect(m.earned.basic).toBe(4445); // ROUNDUP(20000 / 27 × 6)
    expect(m.pf).toBe(533); // ROUND(4445 × 12%)
    expect(m.esi).toBe(34); // ROUNDUP(4445 × 0.75%)
    expect(m.net).toBe(4445 - 533 - 34);
  });

  it("no PF above 25,000 Basic and no ESI above 21,000 Basic", () => {
    const m = salaryFromDays("2026-12-01", ratesOf({ basic: 26000, hra: 4000, gross_monthly: 32000 }), 26, 26);
    expect(m.earned).toEqual({ basic: 26000, hra: 4000, other: 2000, gross: 32000 });
    expect(m.pf).toBe(0);
    expect(m.esi).toBe(0);
    expect(m.net).toBe(32000);
  });

  it("gratuity years: completed years + 1 from 6 months", () => {
    expect(gratuityYears("2015-04-01", "2027-01-07")).toBe(12); // 11 y 9 m
    expect(gratuityYears("2020-01-15", "2025-07-10")).toBe(5); // 5 y 5 m
    expect(gratuityAmount(20000, 12)).toBe(138462); // ROUND(20000 × 12 × 15 / 26)
  });

  it("leave encashment rows round each, total never below 0", () => {
    expect(leaveAmounts(20000, 26, 10, 12, 12)).toEqual({ opening: 7692, earned: 9231, enjoyed: 9231, total: 7692 });
    expect(leaveAmounts(20000, 26, 0, 2, 5).total).toBe(0);
  });

  it("month label as on the sheet", () => {
    expect(sheetMonth("2026-12-01")).toBe("Dec'26");
  });
});
