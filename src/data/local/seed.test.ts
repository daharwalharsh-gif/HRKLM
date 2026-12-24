import { describe, expect, it } from "vitest";
import { buildSeed } from "./seed";
import { LOCAL_TABLES } from "./local";

describe("demo seed", () => {
  const db = buildSeed();

  it("creates every local table", () => {
    for (const t of LOCAL_TABLES) expect(Array.isArray(db[t]), t).toBe(true);
  });

  it("seeds the EL register policy and demo openings", () => {
    expect(db.companies[0].settings.leave_policy).toMatchObject({ el_days_per_earned: 20, el_min_days: 20, el_hold_limit: 30, el_encash_divisor: 26, cl_per_year: 7 });
    const el = db.leave_types.find((t) => t.code === "EL")!;
    const cl = db.leave_types.find((t) => t.code === "CL")!;
    expect(cl.annual_quota).toBe(7);
    const elBal = db.leave_balances.filter((b) => b.leave_type_id === el.id);
    expect(elBal.filter((b) => b.carried_forward < 0).length).toBeGreaterThanOrEqual(2);
    expect(elBal.filter((b) => b.carried_forward > 30).length).toBeGreaterThanOrEqual(2);
    expect(db.leave_balances.every((b) => b.encashed === 0)).toBe(true);
    const clBal = db.leave_balances.filter((b) => b.leave_type_id === cl.id);
    expect(clBal.every((b) => b.allocated === 7)).toBe(true);
  });

  it("keeps register months unique and within range", () => {
    const keys = db.leave_register.map((r) => `${r.employee_id}|${r.year}|${r.month}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(db.leave_register.every((r) => r.month >= 1 && r.month <= 12 && r.worked_days >= 0 && r.worked_days <= 31)).toBe(true);
  });
});
