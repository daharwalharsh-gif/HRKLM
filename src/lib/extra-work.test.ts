import { describe, expect, it } from "vitest";
import { extraMinutes, extraPay, hhmm, hourlyRate, shiftWorkMinutes } from "./extra-work";

const factory = { start_time: "09:00", end_time: "17:30", break_minutes: 30 };
const night = { start_time: "22:00", end_time: "06:00", break_minutes: 30 };
/** A punch at local wall-clock time, stored the way the app stores it (ISO). */
const at = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();
const day = (date: string, out: string | null, status: "present" | "half_day" | "absent" = "present") => ({ date, check_out: out, status });

describe("extra working", () => {
  it("counts the minutes punched out after the shift ends", () => {
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "18:00")), factory)).toBe(30);
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "19:15")), factory)).toBe(105);
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "17:30")), factory)).toBe(0);
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "17:00")), factory)).toBe(0);
  });

  it("needs a full day, a punch-out and a shift", () => {
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "18:00"), "half_day"), factory)).toBe(0);
    expect(extraMinutes(day("2026-12-01", null), factory)).toBe(0);
    expect(extraMinutes(day("2026-12-01", at("2026-12-01", "18:00")), null)).toBe(0);
  });

  it("handles a shift that ends after midnight", () => {
    expect(extraMinutes(day("2026-12-01", at("2026-12-02", "07:00")), night)).toBe(60);
    expect(extraMinutes(day("2026-12-01", at("2026-12-02", "05:30")), night)).toBe(0);
  });

  it("pays at the employee's own rate", () => {
    expect(shiftWorkMinutes(factory)).toBe(480);
    expect(shiftWorkMinutes(night)).toBe(450);
    // ₹13,500 a month, 27 working days, 8 h a day → ₹62.50 an hour; 2 h 30 m → ₹156.
    expect(hourlyRate(13500, 27, 480)).toBeCloseTo(62.5);
    expect(extraPay(150, 13500, 27, 480)).toBe(156);
    expect(extraPay(150, 0, 27, 480)).toBe(0);
    expect(hhmm(30)).toBe("0:30");
    expect(hhmm(135)).toBe("2:15");
  });
});
