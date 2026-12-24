import { describe, expect, it } from "vitest";
import { buildSeed } from "@/data/local/seed";
import { buildPayslipPdf } from "./pdf";

describe("payslip PDF", () => {
  it("renders a payslip with jsPDF + autotable", () => {
    const db = buildSeed();
    const payslip = db.payslips[0];
    const employee = db.employees.find((e) => e.id === payslip.employee_id)!;
    const doc = buildPayslipPdf({
      company: db.companies[0],
      employee,
      financials: db.employee_financials.find((f) => f.employee_id === employee.id) ?? null,
      payslip,
      department: "Garments",
      designation: "Tailor",
      branch: "Head Office",
    });
    const bytes = new Uint8Array(doc.output("arraybuffer"));
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(3000);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
});
