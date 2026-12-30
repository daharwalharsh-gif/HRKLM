import { describe, expect, it } from "vitest";
import { installmentPlan, planProblem, splitAmount } from "./advances";

describe("advance installments", () => {
  it("splits equally, the last one taking the remainder", () => {
    expect(splitAmount(5000, 1)).toEqual([5000]);
    expect(splitAmount(5000, 3)).toEqual([1666, 1666, 1668]);
  });

  it("uses the amounts HR typed, the last month takes what is left", () => {
    expect(installmentPlan(5000, 2, ["3000"])).toEqual([3000, 2000]);
    expect(installmentPlan(10000, 3, [5000, 3000])).toEqual([5000, 3000, 2000]);
    // A month left blank keeps its equal share.
    expect(installmentPlan(9000, 3, ["", 1000])).toEqual([3000, 1000, 5000]);
    expect(installmentPlan(5000, 2)).toEqual([2500, 2500]);
  });

  it("flags plans that cannot be saved", () => {
    expect(planProblem(5000, installmentPlan(5000, 2, [3000]))).toBeNull();
    expect(planProblem(5000, installmentPlan(5000, 2, [5000]))).toMatch(/more than the advance/);
    expect(planProblem(5000, installmentPlan(5000, 3, [0, 1000]))).toMatch(/more than ₹0/);
    expect(planProblem(5000, [3000, 1000])).toMatch(/add up/);
  });
});
