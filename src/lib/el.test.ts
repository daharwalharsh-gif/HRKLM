import { describe, expect, it } from "vitest";
import { DEFAULT_LEAVE_POLICY, leavePolicy } from "./constants";
import { completes240, computeElRegister, computeElRow, earnedEl, emptyMonth, encashment, mergeMonths, paidDays, roundHalfAwayFromZero, type ElMonth } from "./el";

const p = DEFAULT_LEAVE_POLICY;
const months = (wd: number[], el: number[] = [], cl: number[] = []): ElMonth[] =>
  Array.from({ length: 12 }, (_, i) => ({ ...emptyMonth(i + 1), worked_days: wd[i] ?? 0, used_el: el[i] ?? 0, used_cl: cl[i] ?? 0 }));

describe("EL maths (leave sheet formulas)", () => {
  it("rounds halves away from zero like Excel ROUND", () => {
    expect(roundHalfAwayFromZero(2.5)).toBe(3);
    expect(roundHalfAwayFromZero(-2.5)).toBe(-3);
    expect(roundHalfAwayFromZero(2.49)).toBe(2);
    expect(roundHalfAwayFromZero(1.525)).toBe(2);
  });

  it("earns nothing below the minimum and TWD/20 rounded above it", () => {
    expect(earnedEl(19.5, p)).toBe(0);
    expect(earnedEl(20, p)).toBe(1);
    expect(earnedEl(29.5, p)).toBe(1);
    expect(earnedEl(30, p)).toBe(2); // 1.5 → 2
    expect(earnedEl(249, p)).toBe(12); // 12.45
    expect(earnedEl(250, p)).toBe(13); // 12.5 → 13
    expect(earnedEl(250, { ...p, el_days_per_earned: 25 })).toBe(10);
  });

  it("computes one register row", () => {
    const r = computeElRow({ opening: 12, months: months([25, 24, 26, 25.5], [1, 0, 2, 0], [0, 0, 0, 1]), date_of_joining: "2025-03-10", asOf: "2026-06-30" }, p);
    expect(r.twd).toBe(100.5);
    expect(r.enjoyed).toBe(3);
    expect(r.bal_from_opening).toBe(9);
    expect(r.earned).toBe(5); // 5.025
    expect(r.balance).toBe(14);
    expect(r.cl_used).toBe(1);
    expect(r.cl_balance).toBe(6);
    expect(r.paid_total).toBe(104.5);
    expect(r.completes_240).toBe("2025-11-04");
    expect(r.eligible_240).toBe(true);
  });

  it("keeps a negative opening and shows Left instead of a CL balance", () => {
    const r = computeElRow({ opening: -4.5, months: months([10], [2]), date_of_joining: "2026-05-01", left: true, asOf: "2026-06-30" }, p);
    expect(r.bal_from_opening).toBe(-6.5);
    expect(r.earned).toBe(0);
    expect(r.balance).toBe(-6.5);
    expect(r.cl_balance).toBeNull();
    expect(r.eligible_240).toBe(false);
    expect(completes240(null)).toBeNull();
  });

  it("uses a recorded paid-day figure when present", () => {
    expect(paidDays({ worked_days: 24, used_el: 1, used_cl: 0, paid_days: 26 })).toBe(26);
    expect(paidDays({ worked_days: 24, used_el: 1, used_cl: 0.5, paid_days: null })).toBe(25.5);
  });

  it("totals a register", () => {
    const { totals } = computeElRegister(
      [
        { opening: 10, months: months([250]), date_of_joining: null, asOf: "2026-12-31" },
        { opening: -3, months: months([0], [1]), date_of_joining: null, asOf: "2026-12-31" },
      ],
      p,
    );
    expect(totals).toMatchObject({ opening: 7, twd: 250, earned: 13, balance: 19, negative: 1 });
  });

  it("encashes the excess over the hold limit", () => {
    expect(encashment(42, 26000, p)).toEqual({ opening: 42, hold: 30, excess: 12, amount: 12000 });
    expect(encashment(30, 26000, p).excess).toBe(0);
    expect(encashment(-2, 26000, p).amount).toBe(0);
    expect(encashment(35, null, p).amount).toBeNull();
  });

  it("merges stored policy with defaults", () => {
    expect(leavePolicy(undefined)).toEqual(p);
    expect(leavePolicy({ leave_policy: { ...p, el_hold_limit: 45 } }).el_hold_limit).toBe(45);
  });
});

describe("mergeMonths", () => {
  const base = {
    year: 2026,
    weeklyOffs: [0],
    holidays: new Set(["2026-03-04"]),
    register: [],
    attendance: [] as { date: string; status: "present" | "half_day" | "absent" | "on_leave" | "holiday" | "week_off" }[],
    leaves: [] as { from_date: string; to_date: string; half_day: boolean; code: string }[],
  };

  it("computes WD from attendance and EL/CL from approved leave on working days", () => {
    const m = mergeMonths({
      ...base,
      asOf: "2026-03-31",
      attendance: [
        { date: "2026-03-02", status: "present" },
        { date: "2026-03-03", status: "half_day" },
        { date: "2026-03-05", status: "on_leave" },
        { date: "2026-03-06", status: "absent" },
      ],
      leaves: [
        { from_date: "2026-03-04", to_date: "2026-03-09", half_day: false, code: "EL" }, // 4th holiday, 8th Sunday → 5,6,7,9 = 4
        { from_date: "2026-03-03", to_date: "2026-03-03", half_day: true, code: "CL" },
        { from_date: "2026-03-10", to_date: "2026-03-10", half_day: false, code: "SL" },
      ],
    });
    expect(m[2]).toMatchObject({ month: 3, worked_days: 1.5, used_el: 4, used_cl: 0.5, source: "computed", future: false });
    expect(m[3]).toMatchObject({ month: 4, worked_days: 0, future: true });
  });

  it("splits leave across months and stops at the register date", () => {
    const m = mergeMonths({ ...base, asOf: "2026-02-03", leaves: [{ from_date: "2026-01-30", to_date: "2026-02-05", half_day: false, code: "EL" }] });
    expect(m[0].used_el).toBe(2); // Jan 30, 31 (Sat)
    expect(m[1].used_el).toBe(2); // Feb 2, 3 (1st is Sunday; 4th onwards after asOf)
  });

  it("prefers a stored register month", () => {
    const m = mergeMonths({
      ...base,
      asOf: "2026-03-31",
      attendance: [{ date: "2026-01-05", status: "present" }],
      register: [{ id: "r1", month: 1, worked_days: 24, used_el: 1, used_cl: 0, paid_days: 26, source: "import" }],
    });
    expect(m[0]).toMatchObject({ worked_days: 24, used_el: 1, paid_days: 26, source: "import", register_id: "r1" });
  });

  it("counts unmarked past working days when the company treats them as present", () => {
    const m = mergeMonths({ ...base, asOf: "2026-01-10", unmarkedAsPresent: true, dateOfJoining: "2026-01-05", attendance: [{ date: "2026-01-06", status: "absent" }] });
    // Jan 5–9 working (Mon–Fri), 6th marked absent, 10th = asOf (not yet over) → 5,7,8,9
    expect(m[0].worked_days).toBe(4);
  });
});
