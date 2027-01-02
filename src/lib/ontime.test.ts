import { describe, expect, it } from "vitest";
import { decide, markFromOnTime, ONTIME, syncWindow, type HrmsDay, type OnTimeDay } from "./ontime";

const day = (p: Partial<OnTimeDay>): OnTimeDay => ({ code: "1", date: "2026-12-24", status: ONTIME.PRESENT, firstHalf: ONTIME.PRESENT, secondHalf: ONTIME.PRESENT, in: null, out: null, ...p });
const hrms = (p: Partial<HrmsDay>): HrmsDay => ({ status: "present", source: "biometric", check_in: "08:55", check_out: "17:35", remarks: null, is_locked: false, ...p });

describe("OnTime day → HRMS mark", () => {
  it("present with in and out", () => {
    expect(markFromOnTime(day({ in: "08:55", out: "17:35" }))).toEqual({ status: "present", check_in: "08:55", check_out: "17:35", remarks: null });
  });

  it("a single punch: morning is the in-punch, evening the out-punch", () => {
    expect(markFromOnTime(day({ in: "08:50" }))).toMatchObject({ status: "present", check_in: "08:50", check_out: null });
    expect(markFromOnTime(day({ in: "17:40" }))).toMatchObject({ status: "present", check_in: null, check_out: "17:40" });
  });

  it("absent, half day and on duty", () => {
    expect(markFromOnTime(day({ status: ONTIME.ABSENT, firstHalf: ONTIME.ABSENT, secondHalf: ONTIME.ABSENT }))).toMatchObject({ status: "absent" });
    expect(markFromOnTime(day({ status: ONTIME.ABSENT }))).toMatchObject({ status: "absent" }); // halves say present: the day status wins
    expect(markFromOnTime(day({ secondHalf: ONTIME.ABSENT, in: "08:55", out: "13:10" }))).toMatchObject({ status: "half_day" });
    expect(markFromOnTime(day({ status: ONTIME.ON_DUTY }))).toEqual({ status: "present", check_in: null, check_out: null, remarks: "On duty (OD)" });
  });

  it("week off and holiday: nothing unless worked", () => {
    expect(markFromOnTime(day({ status: ONTIME.WEEK_OFF_1 }))).toBeNull();
    expect(markFromOnTime(day({ status: ONTIME.HOLIDAY }))).toBeNull();
    expect(markFromOnTime(day({ status: ONTIME.NOT_APPLICABLE, in: "09:00", out: "17:00" }))).toBeNull();
    expect(markFromOnTime(day({ status: ONTIME.WEEK_OFF_1, in: "09:00", out: "14:00" }))).toMatchObject({ status: "present", check_in: "09:00" });
  });
});

describe("which days the sync writes", () => {
  const mark = { status: "present" as const, check_in: "08:55", check_out: "17:35", remarks: null };

  it("new days, and its own records when OnTime changed", () => {
    expect(decide(mark, undefined)).toBe("new");
    expect(decide(mark, hrms({}))).toBe("unchanged");
    expect(decide(mark, hrms({ check_out: null }))).toBe("update");
    expect(decide({ ...mark, status: "absent" }, hrms({}))).toBe("update");
  });

  it("never overwrites Excel imports, HR entries, leave or locked days", () => {
    expect(decide(mark, hrms({ source: "import", status: "absent" }))).toBe("kept");
    expect(decide(mark, hrms({ source: "manual" }))).toBe("kept");
    expect(decide(mark, hrms({ source: "leave", status: "on_leave" }))).toBe("kept");
    expect(decide(mark, hrms({ is_locked: true, check_out: null }))).toBe("locked");
  });

  it("a half day made by the shift's punch rule counts as the same present day", () => {
    expect(decide(mark, hrms({ status: "half_day", remarks: "Half day (punch-in 10:05)" }))).toBe("unchanged");
  });
});

describe("sync window", () => {
  it("current month, plus the previous one in the first 10 days, never before the start date", () => {
    expect(syncWindow("2027-01-02", "2026-12-24")).toEqual({ from: "2026-12-24", to: "2027-01-02" });
    expect(syncWindow("2027-01-02", null)).toEqual({ from: "2026-12-01", to: "2027-01-02" });
    expect(syncWindow("2027-01-15", "2026-12-24")).toEqual({ from: "2027-01-01", to: "2027-01-15" });
  });
});
