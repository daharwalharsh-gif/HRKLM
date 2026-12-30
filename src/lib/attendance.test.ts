import { describe, expect, it } from "vitest";
import type { Shift } from "@/data/types";
import { DEFAULT_COMPANY_SETTINGS } from "./constants";
import { attendanceRate, computeWork, countLeaveDays, emptyTally, halfDayByPunch, halfDayRemark, halfDayWindowsLabel, lateCut, missedPunch, reportCell, summarizeMonth, tallyDay, weekStart, weeklyOffsFor } from "./attendance";

const settings = DEFAULT_COMPANY_SETTINGS;
const shift = {
  id: "s1", company_id: "c", created_at: "", updated_at: "", name: "General", code: "GEN", start_time: "09:30", end_time: "18:30",
  break_minutes: 30, grace_minutes: 10, half_day_hours: 4, full_day_hours: 8, is_night_shift: false, weekly_offs: null, color: null, is_active: true,
} as Shift;
const at = (d: string, hm: string) => new Date(`${d}T${hm}:00`).toISOString();

describe("computeWork", () => {
  it("marks a full day present with no late mark inside grace", () => {
    const r = computeWork(at("2026-03-02", "09:38"), at("2026-03-02", "18:30"), shift, settings);
    expect(r.late_minutes).toBe(0);
    expect(r.status).toBe("present");
    expect(r.work_minutes).toBe(8 * 60 + 52 - 30);
  });

  it("records late minutes after grace and half-day for short hours", () => {
    const r = computeWork(at("2026-03-02", "10:15"), at("2026-03-02", "15:00"), shift, settings);
    expect(r.late_minutes).toBe(45);
    expect(r.status).toBe("half_day");
  });

  it("computes overtime beyond the full-day hours", () => {
    const r = computeWork(at("2026-03-02", "09:00"), at("2026-03-02", "20:30"), shift, settings);
    expect(r.overtime_minutes).toBe(11 * 60 + 30 - 30 - 8 * 60);
  });

  it("treats an open check-in as present for the day", () => {
    expect(computeWork(at("2026-03-02", "09:30"), null, shift, settings).status).toBe("present");
  });
});

describe("half day by punch time", () => {
  const hd = { ...shift, half_day_in_from: "10:30", half_day_in_to: "13:00", half_day_out_from: "13:00", half_day_out_to: "16:00" } as Shift;

  it("makes a day with a punch-in inside the window a half day, even with full hours", () => {
    expect(halfDayByPunch(hd, at("2026-03-02", "11:00"), at("2026-03-02", "20:30"))).toBe("in");
    expect(computeWork(at("2026-03-02", "11:00"), at("2026-03-02", "20:30"), hd, settings).status).toBe("half_day");
    expect(computeWork(at("2026-03-02", "11:00"), null, hd, settings).status).toBe("half_day");
  });

  it("makes a day with a punch-out inside the window a half day", () => {
    expect(halfDayByPunch(hd, at("2026-03-02", "09:30"), at("2026-03-02", "14:15"))).toBe("out");
    expect(halfDayRemark("out", at("2026-03-02", "14:15"))).toBe("Half day (punch-out 14:15)");
  });

  it("leaves punches outside the windows, and shifts without windows, to the hours rule", () => {
    expect(halfDayByPunch(hd, at("2026-03-02", "09:35"), at("2026-03-02", "18:30"))).toBeNull();
    expect(computeWork(at("2026-03-02", "09:35"), at("2026-03-02", "18:30"), hd, settings).status).toBe("present");
    expect(halfDayByPunch(shift, at("2026-03-02", "11:00"), at("2026-03-02", "14:00"))).toBeNull();
    expect(halfDayByPunch({ ...shift, half_day_in_from: "10:30", half_day_in_to: null } as Shift, at("2026-03-02", "11:00"), null)).toBeNull();
  });

  it("wraps a window past midnight (night shift)", () => {
    const night = { ...shift, half_day_out_from: "23:30", half_day_out_to: "01:30" } as Shift;
    expect(halfDayByPunch(night, null, at("2026-03-03", "00:45"))).toBe("out");
    expect(halfDayByPunch(night, null, at("2026-03-03", "02:00"))).toBeNull();
    expect(halfDayWindowsLabel(hd)).toBe("in 10:30–13:00 · out 13:00–16:00");
    expect(halfDayWindowsLabel(shift)).toBeNull();
  });
});

describe("weekly offs", () => {
  it("uses the shift override, else company setting", () => {
    expect(weeklyOffsFor({ ...shift, weekly_offs: [5] }, settings)).toEqual([5]);
    expect(weeklyOffsFor(shift, settings)).toEqual(settings.weekly_offs);
  });
});

describe("summarizeMonth", () => {
  // February 2026: 28 days, Sundays on 1, 8, 15, 22.
  const base = { month: "2026-02-01", dateOfJoining: "2025-01-01", holidays: new Set(["2026-02-16"]), weeklyOffs: [0], asOf: "2026-02-28" };
  const rec = (date: string, status: "present" | "absent" | "half_day" | "on_leave", extra: Record<string, unknown> = {}) => ({
    date, status, leave_request_id: null, late_minutes: 0, work_minutes: 480, overtime_minutes: 0, ...extra,
  });

  it("counts every day exactly once and derives payable / LOP days", () => {
    const s = summarizeMonth({
      ...base,
      records: [rec("2026-02-02", "present", { late_minutes: 20 }), rec("2026-02-03", "absent"), rec("2026-02-04", "half_day"), rec("2026-02-05", "on_leave", { leave_request_id: "L1" }), rec("2026-02-06", "on_leave", { leave_request_id: "L2" })],
      paidLeave: new Map([["L1", true], ["L2", false]]),
      unmarkedAs: "present",
    });
    expect(s.days_in_month).toBe(28);
    expect(s.week_offs).toBe(4);
    expect(s.holidays).toBe(1);
    expect(s.absent).toBe(1);
    expect(s.half_days).toBe(1);
    expect(s.paid_leave).toBe(1);
    expect(s.unpaid_leave).toBe(1);
    expect(s.late_count).toBe(1);
    expect(s.present).toBe(28 - 4 - 1 - 1 - 1 - 2);
    expect(s.lop_days).toBe(1 + 0.5 + 1);
    expect(s.payable_days + s.lop_days).toBe(28);
  });

  it("treats unmarked past working days as absent when configured", () => {
    const s = summarizeMonth({ ...base, records: [], unmarkedAs: "absent" });
    expect(s.absent).toBe(28 - 4 - 1);
    expect(s.payable_days).toBe(5);
  });

  it("excludes days before joining and keeps future days as upcoming", () => {
    const s = summarizeMonth({ ...base, dateOfJoining: "2026-02-10", asOf: "2026-02-20", records: [], unmarkedAs: "present" });
    expect(s.not_employed).toBe(9);
    expect(s.upcoming).toBe(7); // 21–28 minus Sunday 22
    expect(s.days["2026-02-05"]).toBe("not_employed");
    expect(s.days["2026-02-25"]).toBe("upcoming");
  });

  it("counts a paid half-day leave as a full payable day", () => {
    const s = summarizeMonth({ ...base, records: [rec("2026-02-02", "half_day", { leave_request_id: "L1" })], paidLeave: new Map([["L1", true]]), unmarkedAs: "present" });
    expect(s.half_days).toBe(0);
    expect(s.lop_days).toBe(0);
    expect(s.payable_days).toBe(28);
  });
});

describe("countLeaveDays", () => {
  it("skips weekly offs and holidays", () => {
    expect(countLeaveDays("2026-02-13", "2026-02-17", [0], new Set(["2026-02-16"]))).toBe(3); // 13,14,17
    expect(countLeaveDays("2026-02-13", "2026-02-13", [0], new Set(), true)).toBe(0.5);
    expect(countLeaveDays("2026-02-13", "2026-02-12", [0], new Set())).toBe(0);
  });
});

describe("daily / weekly report rules", () => {
  it("finds the Monday of a week", () => {
    expect(weekStart("2026-12-24")).toBe("2026-12-21"); // Thursday
    expect(weekStart("2026-12-21")).toBe("2026-12-21"); // Monday
    expect(weekStart("2026-12-27")).toBe("2026-12-21"); // Sunday belongs to the week before
  });

  it("classifies a day: record, holiday, week off, upcoming, not marked, not employed", () => {
    const e = { date_of_joining: "2026-01-10", date_of_exit: null };
    const hol = new Set(["2026-01-26"]);
    expect(reportCell(e, "2026-01-05", undefined, hol, [0], "2026-02-01")).toBe("not_employed");
    expect(reportCell(e, "2026-01-12", { status: "present" }, hol, [0], "2026-02-01")).toBe("present");
    expect(reportCell(e, "2026-01-26", undefined, hol, [0], "2026-02-01")).toBe("holiday");
    expect(reportCell(e, "2026-01-18", undefined, hol, [0], "2026-02-01")).toBe("week_off"); // Sunday
    expect(reportCell(e, "2026-01-13", undefined, hol, [0], "2026-02-01")).toBe("not_marked");
    expect(reportCell(e, "2026-02-03", undefined, hol, [0], "2026-02-01")).toBe("upcoming");
  });

  it("tallies days and computes attendance % with half days and leave excluded", () => {
    const t = emptyTally();
    tallyDay(t, "present", { late_minutes: 12, work_minutes: 480 });
    tallyDay(t, "half_day", { late_minutes: 0, work_minutes: 240 });
    tallyDay(t, "absent");
    tallyDay(t, "on_leave");
    tallyDay(t, "not_marked");
    tallyDay(t, "week_off");
    tallyDay(t, "upcoming");
    expect(t).toMatchObject({ working: 5, present: 1, half: 1, absent: 1, leave: 1, notMarked: 1, late: 1, minutes: 720 });
    expect(attendanceRate(t)).toBe(37.5); // (1 + ½) ÷ (5 − 1 on leave)
    expect(attendanceRate(emptyTally())).toBeNull();
  });
});

describe("missed punch", () => {
  const rec = (status: string, check_in: string | null, check_out: string | null, date = "2026-12-01") => ({ status: status as never, date, check_in, check_out });
  it("flags a day with only one punch", () => {
    expect(missedPunch(rec("present", "2026-12-01T09:00:00", null), "2026-12-28")).toBe("out");
    expect(missedPunch(rec("present", null, "2026-12-01T17:30:00"), "2026-12-28")).toBe("in");
    expect(missedPunch(rec("half_day", "2026-12-01T09:00:00", null), "2026-12-28")).toBe("out");
  });
  it("ignores complete days, days without times, absences and today", () => {
    expect(missedPunch(rec("present", "2026-12-01T09:00:00", "2026-12-01T17:30:00"), "2026-12-28")).toBeNull();
    expect(missedPunch(rec("present", null, null), "2026-12-28")).toBeNull();
    expect(missedPunch(rec("absent", "2026-12-01T09:00:00", null), "2026-12-28")).toBeNull();
    expect(missedPunch(rec("present", "2026-12-28T09:00:00", null, "2026-12-28"), "2026-12-28")).toBeNull();
  });
});

describe("late marks cut half days", () => {
  it("cuts ½ day for every N late marks", () => {
    expect([0, 3, 4, 7, 8, 11, 12, 16, 17].map((n) => lateCut(n, 4))).toEqual([0, 0, 0.5, 0.5, 1, 1, 1.5, 2, 2]);
    expect(lateCut(9, 0)).toBe(0);
    expect(lateCut(9, undefined)).toBe(0);
  });
  it("counts only present days that started late and takes the cut out of payable days", () => {
    const recs = Array.from({ length: 10 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, "0")}`,
      status: (i === 9 ? "half_day" : "present") as "present" | "half_day",
      leave_request_id: null,
      late_minutes: i < 5 || i === 9 ? 20 : 0,
      work_minutes: 480,
      overtime_minutes: 0,
    }));
    const base = { month: "2026-12-01", dateOfJoining: "2020-01-01", records: recs, holidays: new Set<string>(), weeklyOffs: [0], asOf: "2026-12-10" };
    const off = summarizeMonth(base);
    const on = summarizeMonth({ ...base, lateMarksPerHalfDay: 4 });
    expect(on.late_count).toBe(5); // the late half day is not a late mark
    expect(on.late_cut).toBe(0.5);
    expect(on.payable_days).toBe(off.payable_days - 0.5);
    expect(on.lop_days).toBe(off.lop_days + 0.5);
  });
});
