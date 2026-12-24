import { describe, expect, it } from "vitest";
import { autoMap, formatEmployeeCode, mapRows, parseDate, parseMoney, salaryBreakup } from "./import-map";

// Headers exactly as they appear in the KLM employee master (values below are synthetic).
const HEADERS = [
  "Emp ID", "Employee Name", "Father Name / Husband Name", "DOB", "DOJ", "Marital Status", "Gender", "PHONE NO", "PRAMENENT ADD", "DEPARTMENT",
  "SUB DEPARTMENT", "DESIGNATION", "AADHAR NO", "PAN NUMBER", "SALARY TYPE", "SALARY", "BASIC +VDA RATE", "HRA", "OTHER AL", "SB Account No.", "IFSC CODE",
  "UAN No", "ESIC No", "Gratuity", "Working Status", "AGE",
];

describe("autoMap", () => {
  it("recognises the employee master headers", () => {
    const m = autoMap(HEADERS);
    expect(m["Emp ID"]).toBe("employee_code");
    expect(m["Father Name / Husband Name"]).toBe("father_name");
    expect(m["PRAMENENT ADD"]).toBe("permanent_address");
    expect(m["BASIC +VDA RATE"]).toBe("basic");
    expect(m["SALARY"]).toBe("gross");
    expect(m["OTHER AL"]).toBe("other_allowances");
    expect(m["SB Account No."]).toBe("bank_account_number");
    expect(m["IFSC CODE"]).toBe("bank_ifsc");
    expect(m["Working Status"]).toBe("status");
    expect(m["AGE"]).toBe("");
  });
});

describe("parsers", () => {
  it("parses Indian date formats and Excel serials", () => {
    expect(parseDate("19/06/1982")).toBe("1982-06-19");
    expect(parseDate("01-04-2021")).toBe("2021-04-01");
    expect(parseDate("2023-11-05")).toBe("2023-11-05");
    expect(parseDate("45292")).toBe("2024-01-01");
    expect(parseDate("31/02/2020")).toBeNull();
    expect(parseDate("NA")).toBeNull();
  });

  it("parses rupee amounts with symbols and dashes", () => {
    expect(parseMoney(" ₹ 46,000.00 ")).toBe(46000);
    expect(parseMoney(" ₹ -   ")).toBe(0);
    expect(parseMoney("Rs. 1,250.50")).toBe(1250.5);
    expect(parseMoney("")).toBeNull();
    expect(parseMoney("abc")).toBeNull();
  });

  it("formats numeric IDs with the company prefix", () => {
    expect(formatEmployeeCode("7", "EMP-", 4)).toBe("EMP-0007");
    expect(formatEmployeeCode("klm-12", "EMP-", 4)).toBe("KLM-12");
  });
});

describe("mapRows", () => {
  const row = (o: Record<string, string>) => Object.fromEntries(HEADERS.map((h) => [h, o[h] ?? ""]));
  const mapping = autoMap(HEADERS);
  const opts = { prefix: "EMP-", padding: 4 };

  it("maps a complete row into employee, financial and salary records", () => {
    const [r] = mapRows(
      [
        row({
          "Emp ID": "7", "Employee Name": "  ravi   kumar ", "Father Name / Husband Name": "TEST FATHER", DOB: "15/08/1990", DOJ: "01/04/2019", Gender: "M",
          "Marital Status": "Married", "PHONE NO": "+91 98765 43210", DEPARTMENT: "GARMENTS", DESIGNATION: "TAILOR", "AADHAR NO": "1234 5678 9012",
          "PAN NUMBER": "abcde1234f", "SALARY TYPE": "PCS", SALARY: " ₹ 15,000.00 ", "BASIC +VDA RATE": "10,500", HRA: "", "OTHER AL": " ₹ -   ",
          "SB Account No.": "0012 3456 7890", "IFSC CODE": "sbin0001234", Gratuity: "Eligible", AGE: "35",
        }),
      ],
      mapping,
      opts,
    );
    expect(r.errors).toEqual([]);
    expect(r.employee.employee_code).toBe("EMP-0007");
    expect(r.employee.full_name).toBe("Ravi Kumar");
    expect(r.employee.father_name).toBe("Test Father");
    expect(r.employee.date_of_birth).toBe("1990-08-15");
    expect(r.employee.date_of_joining).toBe("2019-04-01");
    expect(r.employee.gender).toBe("male");
    expect(r.employee.marital_status).toBe("married");
    expect(r.employee.mobile).toBe("9876543210");
    expect(r.employee.salary_type).toBe("piece_rate");
    expect(r.employee.gratuity_eligible).toBe(true);
    expect(r.employee.status).toBe("active");
    expect(r.department).toBe("Garments");
    expect(r.designation).toBe("Tailor");
    expect(r.financials.aadhaar_number).toBe("123456789012");
    expect(r.financials.pan_number).toBe("ABCDE1234F");
    expect(r.financials.bank_account_number).toBe("001234567890");
    expect(r.financials.bank_ifsc).toBe("SBIN0001234");
    expect(r.financials.payment_mode).toBe("bank_transfer");
    expect(r.salary.gross).toBe(15000);
    expect(r.salary.basic).toBe(10500);
    expect(r.salary.other_allowances).toBe(0);
    // AGE is in the ignore list, so it is not stored as a custom field
    expect(r.extras.find((e) => e.label === "AGE")).toBeUndefined();
  });

  it("keeps Employee IDs exactly as in the sheet when asked", () => {
    const rows = mapRows(
      [row({ "Emp ID": " 7 ", "Employee Name": "A One", DOJ: "01/01/2020" }), row({ "Emp ID": "045", "Employee Name": "B Two", DOJ: "01/01/2020" }), row({ "Emp ID": "7", "Employee Name": "C Three", DOJ: "01/01/2020" })],
      mapping,
      { ...opts, keepCodes: true },
    );
    expect(rows.map((r) => r.employee.employee_code)).toEqual(["7", "045", "7"]);
    expect(rows[2].errors).toEqual(expect.arrayContaining(["Duplicate Employee ID 7 in file"]));
  });

  it("flags missing required fields and duplicate IDs", () => {
    const rows = mapRows([row({ "Emp ID": "1", "Employee Name": "A One", DOJ: "01/01/2020" }), row({ "Emp ID": "1", "Employee Name": "", DOJ: "x" })], mapping, opts);
    expect(rows[0].errors).toEqual([]);
    expect(rows[1].errors).toEqual(expect.arrayContaining(["Employee name is missing", "Date of joining is missing or invalid", "Duplicate Employee ID EMP-0001 in file"]));
    expect(rows[1].row).toBe(3);
  });

  it("warns on malformed identity numbers without rejecting the row", () => {
    const [r] = mapRows([row({ "Employee Name": "B Two", DOJ: "01/01/2020", "AADHAR NO": "1234", "PAN NUMBER": "XYZ", "PHONE NO": "12345" })], mapping, opts);
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBeGreaterThanOrEqual(3);
    expect(r.financials.pan_number).toBeNull();
  });
});

describe("salaryBreakup", () => {
  it("fills special allowance with the balance of gross", () => {
    expect(salaryBreakup({ gross: 15000, basic: 10500, hra: null, conveyance: null, special_allowance: null, other_allowances: 0, tds: null })).toEqual({
      basic: 10500, hra: 0, conveyance: 0, special_allowance: 4500, other_allowances: 0, tds: 0,
    });
  });
  it("assumes basic is half of gross when only gross is known", () => {
    expect(salaryBreakup({ gross: 20000, basic: null, hra: null, conveyance: null, special_allowance: null, other_allowances: null, tds: null }).basic).toBe(10000);
  });
});
