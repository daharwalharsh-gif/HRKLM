import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseAdvanceSheet, parseMonth } from "./advance-import";

const csv = (s: string) => new TextEncoder().encode(s);

describe("advance pay import", () => {
  it("reads months in the usual ways", () => {
    expect(["2026-12", "12/2026", "Dec 2026", "December-26", "dec'26", "15/12/2026", "46357"].map(parseMonth)).toEqual([
      "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01",
    ]);
    expect(parseMonth("13/2026")).toBeNull();
    expect(parseMonth("")).toBeNull();
  });

  it("reads a CSV with Indian dates, defaults and row errors", () => {
    const p = parseAdvanceSheet(
      csv(
        "Employee ID,Name,Amount,Paid on,Deduct from,Installments,Remarks\n" +
          "63,Santosh,\"75,000\",01/12/2026,Dec 2026,15,Marriage\n" +
          "517,,5000,,,,\n" +
          ",Nobody,100,01/12/2026,,,\n" +
          "64,,0,01/12/2026,,,\n" +
          "65,,500,31/02/2026,,,\n" +
          "66,,500,01/12/2026,Smarch,,\n" +
          "67,,500,01/12/2026,,30,\n" +
          ",,,,,,\n",
      ),
      "advances.csv",
    );
    expect(p.errors).toEqual([]);
    expect(p.rows).toHaveLength(7);
    const [a, b, c, d, e, f, g] = p.rows;
    expect(a).toMatchObject({ line: 2, card: "63", amount: 75000, paid_on: "2026-12-01", deduct_month: "2026-12-01", installments: 15, remarks: "Marriage", error: null });
    expect(b.error).toBeNull();
    expect(b.installments).toBe(1);
    expect(b.deduct_month).toBe(b.paid_on!.slice(0, 7) + "-01");
    expect(c.error).toMatch(/Employee ID/);
    expect(d.error).toMatch(/more than/);
    expect(e.error).toMatch(/not a date/);
    expect(f.error).toMatch(/not a month/);
    expect(g.error).toMatch(/1 to 24/);
  });

  it("reads an Excel file with date cells and other header names", () => {
    const ws = XLSX.utils.aoa_to_sheet([["Card No", "Advance Amount", "Date", "Month", "EMI", "Reason"], [63, 6000, 46357, 46357, 3, "Medical"]]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const p = parseAdvanceSheet(new Uint8Array(buf), "advances.xlsx");
    expect(p.rows[0]).toMatchObject({ card: "63", amount: 6000, paid_on: "2026-12-01", deduct_month: "2026-12-01", installments: 3, remarks: "Medical", error: null });
  });

  it("says when the columns are missing", () => {
    expect(parseAdvanceSheet(csv("Foo,Bar\n1,2\n"), "x.csv").errors[0]).toMatch(/Employee ID/);
  });
});
