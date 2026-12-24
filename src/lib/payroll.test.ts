import { describe, expect, it } from "vitest";
import { DEFAULT_COMPANY_SETTINGS } from "./constants";
import { computePayslip, computeStructure, esiOn, gratuity, payFactor, pfOn, splitCtc } from "./payroll";

const S = DEFAULT_COMPANY_SETTINGS.payroll;
const base = { tds: 0, pf_applicable: true, esi_applicable: true, pt_applicable: true };

describe("statutory deductions", () => {
  it("caps PF at 12% of the ₹15,000 wage ceiling", () => {
    expect(pfOn(10000, S, 12)).toBe(1200);
    expect(pfOn(40000, S, 12)).toBe(1800);
    expect(pfOn(40000, { ...S, pf_wage_ceiling: 0 }, 12)).toBe(4800);
    expect(pfOn(40000, { ...S, pf_enabled: false }, 12)).toBe(0);
  });

  it("applies ESI only up to the ₹21,000 gross ceiling and rounds up", () => {
    expect(esiOn(15000, 15000, S, 0.75)).toBe(113); // 112.5 -> 113
    expect(esiOn(21000, 21000, S, 3.25)).toBe(683); // 682.5 -> 683
    expect(esiOn(25000, 25000, S, 0.75)).toBe(0);
    // eligibility follows the structure gross, not the prorated wages
    expect(esiOn(10000, 25000, S, 0.75)).toBe(0);
  });
});

describe("computeStructure", () => {
  it("derives gross, net and CTC for an ESI-eligible worker", () => {
    const r = computeStructure({ ...base, basic: 9000, hra: 3600, conveyance: 1600, special_allowance: 800, other_allowances: 0 }, S);
    expect(r.gross_monthly).toBe(15000);
    expect(r.pf_employee).toBe(1080);
    expect(r.esi_employee).toBe(113);
    expect(r.professional_tax).toBe(0); // PT disabled by default (Uttar Pradesh)
    expect(r.net_monthly).toBe(15000 - 1080 - 113);
    expect(r.esi_eligible).toBe(true);
    expect(r.ctc_annual).toBe((15000 + 1080 + 488) * 12); // employer ESI 3.25% = 487.5 -> 488
  });

  it("skips ESI above the ceiling and applies PT when enabled", () => {
    const s = { ...S, pt_enabled: true };
    const r = computeStructure({ ...base, basic: 25000, hra: 10000, conveyance: 1600, special_allowance: 3400, other_allowances: 0, tds: 1500 }, s);
    expect(r.gross_monthly).toBe(40000);
    expect(r.esi_employee).toBe(0);
    expect(r.esi_eligible).toBe(false);
    expect(r.pf_employee).toBe(1800);
    expect(r.professional_tax).toBe(200);
    expect(r.net_monthly).toBe(40000 - 1800 - 200 - 1500);
  });

  it("respects per-employee statutory opt-outs", () => {
    const r = computeStructure({ ...base, pf_applicable: false, esi_applicable: false, basic: 8000, hra: 2000, conveyance: 0, special_allowance: 0, other_allowances: 0 }, S);
    expect(r.pf_employee).toBe(0);
    expect(r.esi_employee).toBe(0);
    expect(r.net_monthly).toBe(10000);
  });
});

describe("splitCtc", () => {
  it("produces a breakup whose computed CTC matches the target", () => {
    for (const ctc of [180000, 300000, 600000, 1200000]) {
      const b = splitCtc(ctc, S, { pf: true, esi: true });
      const r = computeStructure({ ...base, ...b }, S);
      expect(Math.abs(r.ctc_annual - ctc)).toBeLessThanOrEqual(120); // rounding of monthly components
      expect(b.hra).toBe(Math.round(b.basic * 0.4));
      expect(b.conveyance).toBeLessThanOrEqual(1600);
    }
  });
});

describe("payFactor", () => {
  it("prorates by calendar days", () => {
    expect(payFactor({ payable_days: 30, days_in_month: 30 }, "calendar_days")).toBe(1);
    expect(payFactor({ payable_days: 15, days_in_month: 30 }, "calendar_days")).toBe(0.5);
  });
  it("prorates LOP against a fixed 26-day month", () => {
    expect(payFactor({ payable_days: 29, days_in_month: 31 }, "fixed_26")).toBeCloseTo(1 - 2 / 26);
    expect(payFactor({ payable_days: 0, days_in_month: 31 }, "fixed_26")).toBe(0);
  });
});

describe("computePayslip", () => {
  const structure = { basic: 9000, hra: 3600, conveyance: 1600, special_allowance: 800, other_allowances: 0, gross_monthly: 15000, ...base };

  it("pays the full structure for a full month", () => {
    const p = computePayslip({ structure, summary: { payable_days: 31, days_in_month: 31 }, settings: S });
    expect(p.gross_earnings).toBe(15000);
    expect(p.deductions.find((d) => d.code === "PF")?.amount).toBe(1080);
    expect(p.deductions.find((d) => d.code === "ESI")?.amount).toBe(113);
    expect(p.net_pay).toBe(15000 - 1080 - 113);
    expect(p.employer_pf).toBe(1080);
  });

  it("prorates earnings and statutory deductions for LOP days", () => {
    const p = computePayslip({ structure, summary: { payable_days: 15, days_in_month: 30 }, settings: S });
    expect(p.earnings.find((e) => e.code === "BASIC")?.amount).toBe(4500);
    expect(p.wages).toBe(7500);
    expect(p.deductions.find((d) => d.code === "PF")?.amount).toBe(540);
    expect(p.deductions.find((d) => d.code === "ESI")?.amount).toBe(57); // 56.25 -> 57
  });

  it("adds reimbursements outside ESI wages and applies manual adjustments", () => {
    const p = computePayslip({
      structure,
      summary: { payable_days: 30, days_in_month: 30 },
      settings: S,
      reimbursements: 1200,
      extraEarnings: [{ code: "X_E1", name: "Production incentive", amount: 2000 }],
      extraDeductions: [{ code: "X_D1", name: "Advance recovery", amount: 1000 }],
    });
    expect(p.wages).toBe(17000);
    expect(p.gross_earnings).toBe(18200);
    expect(p.deductions.find((d) => d.code === "ESI")?.amount).toBe(128); // 0.75% of 17,000 = 127.5
    expect(p.deductions.find((d) => d.code === "X_D1")?.amount).toBe(1000);
    expect(p.net_pay).toBe(18200 - p.total_deductions);
  });

  it("never returns a negative net pay", () => {
    const p = computePayslip({ structure, summary: { payable_days: 1, days_in_month: 30 }, settings: S, extraDeductions: [{ code: "X_D1", name: "Recovery", amount: 99999 }] });
    expect(p.net_pay).toBe(0);
  });
});

describe("gratuity", () => {
  it("is zero below five years", () => expect(gratuity(20000, 4.9)).toBe(0));
  it("is 15/26 × basic × years, rounding 6+ months up", () => {
    expect(gratuity(26000, 5)).toBe(75000);
    expect(gratuity(26000, 7.6)).toBe(15 * 1000 * 8);
    expect(gratuity(26000, 7.4)).toBe(15 * 1000 * 7);
  });
});
