import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { DEFAULT_LEAVE_POLICY } from "./constants";
import { computeElRow, emptyMonth, type ElMonth } from "./el";
import { buildEncashSheet, buildRegisterSheet, cardNo, writeWorkbook } from "./el-export";
import { parseElRegister } from "./el-import";

const p = DEFAULT_LEAVE_POLICY;
const months = (f: (m: number) => Partial<ElMonth>): ElMonth[] => Array.from({ length: 12 }, (_, i) => ({ ...emptyMonth(i + 1), ...f(i + 1) }));

describe("EL register export (leave sheet layout)", () => {
  const a = computeElRow({ opening: 8, months: months((m) => (m <= 6 ? { worked_days: 24.5, used_el: m === 2 ? 1 : 0, used_cl: m === 6 ? 1 : 0, paid_days: m === 1 ? 26 : null } : {})), date_of_joining: "2025-01-15", asOf: "2026-12-31" }, p);
  const b = computeElRow({ opening: -2.5, months: months((m) => (m === 1 ? { worked_days: 10 } : {})), date_of_joining: null, left: true, asOf: "2026-12-31" }, p);
  const rows = [
    { card: 12, name: "Test A", father: "Parent A", doj: "2025-01-15", salary: "SALARY", el: a },
    { card: "X-9", name: "Test B", father: null, doj: null, salary: "PCR", el: b },
  ];

  it("round-trips through the importer", () => {
    const buf = writeWorkbook([{ name: "Sheet1", sheet: buildRegisterSheet(2026, rows, p) }]);
    const parsed = parseElRegister(buf);
    expect(parsed.errors).toEqual([]);
    expect(parsed.year).toBe(2026);
    expect(parsed.clQuota).toBe(7);
    expect(parsed.months).toHaveLength(12);
    const [ra, rb] = parsed.rows;
    expect(ra).toMatchObject({ card: "12", opening: 8, date_of_joining: "2025-01-15", salary_type: "SALARY", left: false });
    expect(ra.sheet).toMatchObject({ twd: a.twd, earned: a.earned, balance: a.balance, enjoyed: a.enjoyed, cl_balance: a.cl_balance });
    expect(ra.months.find((m) => m.month === 1)).toMatchObject({ worked_days: 24.5, paid_days: 26 });
    expect(ra.months.find((m) => m.month === 6)).toMatchObject({ used_cl: 1, paid_days: null });
    expect(rb).toMatchObject({ card: "X-9", opening: -2.5, left: true });
  });

  it("uses merged month groups and the original Jan–Apr width", () => {
    const ws = buildRegisterSheet(2026, rows, p);
    const merges = (ws["!merges"] ?? []).map((m) => XLSX.utils.encode_range(m));
    expect(merges).toContain("G1:I1"); // JAN'26: WD / USED EL / Paid Day
    expect(merges).toContain("S1:V1"); // MAY'26: four columns
    expect(ws.G1.v).toBe("JAN'26");
    expect(ws.BC1.v).toBe("EL EARN");
    expect(ws.BC3.f).toBe("IF(BB3<20,0,ROUND(BB3/20,0))");
  });

  it("writes the encashment sheet with totals", () => {
    const ws = buildEncashSheet(2026, [{ card: 7, name: "Test C", father: null, department: "Staff", gross: 26000, opening: 42, hold: 30, excess: 12, amount: 12000 }], p);
    expect(ws.A1.v).toBe("EL ENCASHMENT - 2025-26");
    expect(ws.J3.f).toBe("F3*I3/26");
    expect(ws.A4.v).toBe("TOTAL");
    expect(ws.J4.v).toBe(12000);
  });

  it("turns prefixed codes back into card numbers", () => {
    expect(cardNo("KLM-0012", "KLM-")).toBe(12);
    expect(cardNo("OTHER-1", "KLM-")).toBe("OTHER-1");
  });
});
