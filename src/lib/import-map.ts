/**
 * Maps spreadsheet rows (e.g. the existing employee master) to HRMS records.
 * Header matching is alias-based and case/punctuation-insensitive, so files like
 * "Emp ID | Employee Name | Father Name / Husband Name | DOB | DOJ | … | SB Account No. | IFSC CODE"
 * import without manual column mapping.
 */
import type { Employee, EmployeeFinancials, Gender, MaritalStatus, SalaryType, SkillLevel } from "@/data/types";
import { titleCase, toISODate } from "./format";

export type ImportField =
  | "employee_code" | "full_name" | "father_name" | "mother_name" | "date_of_birth" | "date_of_joining" | "marital_status" | "gender"
  | "mobile" | "personal_email" | "work_email" | "permanent_address" | "current_address" | "department" | "sub_department" | "designation"
  | "branch" | "reporting_manager" | "employment_type" | "status" | "blood_group" | "qualifications" | "skill_level" | "salary_type"
  | "gross" | "basic" | "hra" | "conveyance" | "special_allowance" | "other_allowances" | "tds" | "aadhaar_number" | "pan_number"
  | "uan_number" | "esic_number" | "pf_number" | "bank_account_number" | "bank_ifsc" | "bank_name" | "gratuity" | "emergency_contact_phone"
  | "date_of_exit";

export const IMPORT_FIELDS: { field: ImportField; label: string; aliases: string[] }[] = [
  { field: "employee_code", label: "Employee ID", aliases: ["empid", "employeeid", "employeecode", "empcode", "empno", "employeeno"] },
  { field: "full_name", label: "Full Name", aliases: ["employeename", "name", "fullname", "empname"] },
  { field: "father_name", label: "Father / Husband Name", aliases: ["fathername", "fathernamehusbandname", "fatherhusbandname", "fathersname", "guardianname"] },
  { field: "mother_name", label: "Mother's Name", aliases: ["mothername", "mothersname"] },
  { field: "date_of_birth", label: "Date of Birth", aliases: ["dob", "dateofbirth", "birthdate"] },
  { field: "date_of_joining", label: "Date of Joining", aliases: ["doj", "dateofjoining", "joiningdate", "joindate"] },
  { field: "date_of_exit", label: "Date of Exit", aliases: ["doe", "dateofexit", "dateofleaving", "exitdate", "relievingdate"] },
  { field: "marital_status", label: "Marital Status", aliases: ["maritalstatus", "marital"] },
  { field: "gender", label: "Gender", aliases: ["gender", "sex"] },
  { field: "mobile", label: "Mobile", aliases: ["phoneno", "phone", "mobile", "mobileno", "contactno", "phonenumber", "mobilenumber"] },
  { field: "emergency_contact_phone", label: "Emergency Contact", aliases: ["emergencycontact", "emergencyno", "emergencyphone"] },
  { field: "personal_email", label: "Personal Email", aliases: ["email", "personalemail", "emailid"] },
  { field: "work_email", label: "Work Email", aliases: ["workemail", "officialemail", "officeemail"] },
  { field: "permanent_address", label: "Permanent Address", aliases: ["pramenentadd", "pramanentadd", "permanentadd", "permanentaddress", "address", "paddress"] },
  { field: "current_address", label: "Current Address", aliases: ["currentaddress", "presentaddress", "currentadd", "localaddress"] },
  { field: "department", label: "Department", aliases: ["department", "dept", "departmentname"] },
  { field: "sub_department", label: "Sub Department", aliases: ["subdepartment", "subdept", "section"] },
  { field: "designation", label: "Designation", aliases: ["designation", "post", "jobtitle"] },
  { field: "branch", label: "Branch / Location", aliases: ["branch", "location", "worklocation", "unit"] },
  { field: "reporting_manager", label: "Reporting Manager", aliases: ["reportingmanager", "manager", "reportingto"] },
  { field: "employment_type", label: "Employment Type", aliases: ["employmenttype", "emptype"] },
  { field: "status", label: "Status", aliases: ["workingstatus", "status", "employeestatus"] },
  { field: "blood_group", label: "Blood Group", aliases: ["bloodgroup"] },
  { field: "qualifications", label: "Education", aliases: ["education", "qualification", "qualifications", "highestqualification"] },
  { field: "skill_level", label: "Skill Level", aliases: ["skilllevel", "skill", "skillcategory"] },
  { field: "salary_type", label: "Salary Type", aliases: ["salarytype", "paytype", "wagetype"] },
  { field: "gross", label: "Monthly Salary (Gross)", aliases: ["salary", "grosssalary", "monthlysalary", "gross", "monthlygross"] },
  { field: "basic", label: "Basic (+VDA)", aliases: ["basicvdarate", "basic", "basicsalary", "basicvda", "basicda"] },
  { field: "hra", label: "HRA", aliases: ["hra", "houserentallowance"] },
  { field: "conveyance", label: "Conveyance", aliases: ["conveyance", "conveyanceallowance"] },
  { field: "special_allowance", label: "Special Allowance", aliases: ["specialallowance", "special"] },
  { field: "other_allowances", label: "Other Allowances", aliases: ["otheral", "otherallowance", "otherallowances", "others"] },
  { field: "tds", label: "TDS", aliases: ["tds", "incometax"] },
  { field: "aadhaar_number", label: "Aadhaar No.", aliases: ["aadharno", "aadhaarno", "aadhar", "aadhaar", "aadhaarnumber", "aadharnumber", "uid"] },
  { field: "pan_number", label: "PAN", aliases: ["pannumber", "panno", "pan", "pancard"] },
  { field: "uan_number", label: "UAN", aliases: ["uanno", "uan", "uannumber"] },
  { field: "pf_number", label: "PF No.", aliases: ["pfno", "pfnumber", "pfaccountno"] },
  { field: "esic_number", label: "ESIC No.", aliases: ["esicno", "esic", "esino", "esicnumber", "ipno"] },
  { field: "bank_account_number", label: "Bank Account No.", aliases: ["sbaccountno", "accountno", "bankaccountno", "bankaccount", "accountnumber", "bankacno", "acno"] },
  { field: "bank_ifsc", label: "IFSC", aliases: ["ifsccode", "ifsc"] },
  { field: "bank_name", label: "Bank Name", aliases: ["bankname", "bank"] },
  { field: "gratuity", label: "Gratuity Eligible", aliases: ["gratuity", "gratuityeligible"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** header -> field */
export function autoMap(headers: string[]): Record<string, ImportField | ""> {
  const out: Record<string, ImportField | ""> = {};
  const used = new Set<ImportField>();
  for (const h of headers) {
    const n = norm(h);
    const hit = IMPORT_FIELDS.find((f) => !used.has(f.field) && f.aliases.includes(n));
    out[h] = hit?.field ?? "";
    if (hit) used.add(hit.field);
  }
  return out;
}

/** Excel serial, dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, yyyy-mm-dd, "19 Jun 1982" -> YYYY-MM-DD */
export function parseDate(v: string | number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || /^(na|n\/a|nil|-|0)$/i.test(s)) return null;
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 20000 && serial < 80000) {
      const d = new Date(Math.round((serial - 25569) * 86400 * 1000));
      return toISODate(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y > 40 ? 1900 : 2000;
    return valid(y, +m[2], +m[1]);
  }
  const t = Date.parse(s);
  if (!isNaN(t)) return toISODate(new Date(t));
  return null;
}

function valid(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getMonth() !== mo - 1) return null;
  return toISODate(dt);
}

/** " ₹ 46,000.00 " -> 46000, " ₹ -   " -> 0 */
export function parseMoney(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[₹,\s]|rs\.?|inr/gi, "");
  if (!s) return null;
  if (/^-+$/.test(s)) return 0;
  const n = Number(s);
  return isNaN(n) ? null : Math.round(n * 100) / 100;
}

const digits = (v: string | null | undefined) => (v ? v.replace(/\D/g, "") : "");

function mapGender(v: string): Gender | null {
  const s = norm(v);
  if (["m", "male", "man"].includes(s)) return "male";
  if (["f", "female", "woman"].includes(s)) return "female";
  return s ? "other" : null;
}
function mapMarital(v: string): MaritalStatus | null {
  const s = norm(v);
  if (!s) return null;
  if (s === "married") return "married";
  if (["unmarried", "single", "notmarried"].includes(s)) return "single";
  if (s.startsWith("divorc")) return "divorced";
  if (s.startsWith("widow")) return "widowed";
  return "not_disclosed";
}
function mapSalaryType(v: string): SalaryType {
  const s = norm(v);
  if (["pcs", "piece", "piecerate", "pieces"].includes(s)) return "piece_rate";
  if (["daily", "dailywage", "daywise"].includes(s)) return "daily";
  return "monthly";
}
function mapSkill(v: string): SkillLevel | null {
  const s = norm(v);
  if (!s) return null;
  if (s.startsWith("semi")) return "semi_skilled";
  if (s.startsWith("un")) return "unskilled";
  if (s.startsWith("high")) return "highly_skilled";
  return "skilled";
}
function mapStatus(v: string): Employee["status"] {
  const s = norm(v);
  if (!s || ["working", "active", "yes", "present"].includes(s)) return "active";
  if (s.startsWith("resign") || s === "left" || s === "inactive") return "resigned";
  if (s.startsWith("termin")) return "terminated";
  if (s.startsWith("abscond")) return "absconding";
  if (s.startsWith("notice")) return "on_notice";
  if (s.startsWith("probation")) return "probation";
  return "active";
}

export interface ImportRecord {
  row: number;
  employee: Partial<Employee>;
  financials: Partial<EmployeeFinancials>;
  salary: { gross: number | null; basic: number | null; hra: number | null; conveyance: number | null; special_allowance: number | null; other_allowances: number | null; tds: number | null };
  department: string | null;
  designation: string | null;
  branch: string | null;
  reportingManager: string | null;
  extras: { label: string; value: string }[];
  errors: string[];
  warnings: string[];
}

export function formatEmployeeCode(raw: string, prefix: string, padding: number): string {
  const s = raw.trim();
  if (/^\d+$/.test(s)) return prefix + s.padStart(padding, "0");
  return s.toUpperCase();
}

/** `keepCodes`: use the Employee ID exactly as the sheet has it (no prefix, no zero-padding). */
export function mapRows(rows: Record<string, string>[], mapping: Record<string, ImportField | "">, opts: { prefix: string; padding: number; keepCodes?: boolean }): ImportRecord[] {
  const byField = new Map<ImportField, string>();
  for (const [h, f] of Object.entries(mapping)) if (f) byField.set(f, h);
  const get = (r: Record<string, string>, f: ImportField) => {
    const h = byField.get(f);
    return h ? (r[h] ?? "").trim() : "";
  };
  const mappedHeaders = new Set(byField.values());
  const ignored = /^(sr\.?\s?no\.?|s\.?\s?no\.?|age|ageing|serial|sno)$/i;

  const seen = new Set<string>();
  return rows.map((r, i) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const name = titleCase(get(r, "full_name").replace(/\s+/g, " "));
    if (!name) errors.push("Employee name is missing");
    const rawCode = get(r, "employee_code");
    const code = rawCode ? (opts.keepCodes ? rawCode.replace(/\s+/g, " ").trim() : formatEmployeeCode(rawCode, opts.prefix, opts.padding)) : "";
    if (code) {
      if (seen.has(code)) errors.push(`Duplicate Employee ID ${code} in file`);
      seen.add(code);
    } else warnings.push("No Employee ID – one will be generated");

    const doj = parseDate(get(r, "date_of_joining"));
    if (!doj) errors.push("Date of joining is missing or invalid");
    const dobRaw = get(r, "date_of_birth");
    const dob = parseDate(dobRaw);
    if (dobRaw && !dob) warnings.push(`Unreadable DOB "${dobRaw}"`);
    const doe = parseDate(get(r, "date_of_exit"));

    const mobile = digits(get(r, "mobile")).slice(-10) || null;
    if (get(r, "mobile") && (!mobile || mobile.length !== 10)) warnings.push("Mobile number is not 10 digits");
    const aadhaar = digits(get(r, "aadhaar_number"));
    if (aadhaar && aadhaar.length !== 12) warnings.push("Aadhaar is not 12 digits");
    const pan = get(r, "pan_number").replace(/\s/g, "").toUpperCase();
    if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan) && !/^(NA|N\/A|NIL|NOTAVAILABLE)$/.test(pan)) warnings.push(`PAN "${pan}" looks invalid`);

    const gross = parseMoney(get(r, "gross"));
    const basic = parseMoney(get(r, "basic"));
    const statusRaw = get(r, "status");
    const status = doe ? "resigned" : mapStatus(statusRaw);

    const extras: { label: string; value: string }[] = [];
    for (const [h, v] of Object.entries(r)) {
      if (mappedHeaders.has(h) || !v || ignored.test(h.trim())) continue;
      extras.push({ label: h, value: v });
    }

    const clean = (v: string) => (v && !/^(na|n\/a|nil|-|not available)$/i.test(v) ? v : null);
    const employee: Partial<Employee> = {
      employee_code: code || undefined,
      full_name: name,
      father_name: clean(titleCase(get(r, "father_name"))),
      mother_name: clean(titleCase(get(r, "mother_name"))),
      date_of_birth: dob,
      date_of_joining: doj ?? undefined,
      date_of_exit: doe,
      gender: mapGender(get(r, "gender")),
      marital_status: mapMarital(get(r, "marital_status")),
      mobile,
      emergency_contact_phone: digits(get(r, "emergency_contact_phone")).slice(-10) || null,
      personal_email: clean(get(r, "personal_email").toLowerCase()),
      work_email: clean(get(r, "work_email").toLowerCase()),
      permanent_address: clean(get(r, "permanent_address").replace(/\s+/g, " ")),
      current_address: clean(get(r, "current_address").replace(/\s+/g, " ")) ?? clean(get(r, "permanent_address").replace(/\s+/g, " ")),
      sub_department: clean(titleCase(get(r, "sub_department"))),
      blood_group: clean(get(r, "blood_group").toUpperCase().replace(/\s/g, "")),
      qualifications: clean(get(r, "qualifications")),
      skill_level: mapSkill(get(r, "skill_level")),
      salary_type: mapSalaryType(get(r, "salary_type")),
      gratuity_eligible: /^eligible|^yes|^y$/i.test(get(r, "gratuity")),
      status,
      employment_type: (norm(get(r, "employment_type")).startsWith("contract") ? "contract" : norm(get(r, "employment_type")).startsWith("intern") ? "intern" : "full_time") as Employee["employment_type"],
      custom_fields: extras,
    };
    const financials: Partial<EmployeeFinancials> = {
      aadhaar_number: aadhaar || null,
      pan_number: pan && /^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? pan : null,
      uan_number: clean(digits(get(r, "uan_number"))),
      pf_number: clean(get(r, "pf_number")),
      esic_number: clean(digits(get(r, "esic_number"))),
      bank_account_number: clean(digits(get(r, "bank_account_number"))),
      bank_ifsc: clean(get(r, "bank_ifsc").toUpperCase().replace(/\s/g, "")),
      bank_name: clean(titleCase(get(r, "bank_name"))),
      account_holder_name: name || null,
      payment_mode: digits(get(r, "bank_account_number")) ? "bank_transfer" : "cash",
    };
    return {
      row: i + 2,
      employee,
      financials,
      salary: {
        gross,
        basic,
        hra: parseMoney(get(r, "hra")),
        conveyance: parseMoney(get(r, "conveyance")),
        special_allowance: parseMoney(get(r, "special_allowance")),
        other_allowances: parseMoney(get(r, "other_allowances")),
        tds: parseMoney(get(r, "tds")),
      },
      department: clean(titleCase(get(r, "department"))),
      designation: clean(titleCase(get(r, "designation"))),
      branch: clean(titleCase(get(r, "branch"))),
      reportingManager: clean(get(r, "reporting_manager")),
      extras,
      errors,
      warnings,
    };
  });
}

/** Derive a monthly breakup from what the sheet provides. */
export function salaryBreakup(s: ImportRecord["salary"]) {
  const basic = s.basic ?? (s.gross != null ? Math.round(s.gross * 0.5) : 0);
  const hra = s.hra ?? 0;
  const conveyance = s.conveyance ?? 0;
  const other = s.other_allowances ?? 0;
  const known = basic + hra + conveyance + other;
  const special = s.special_allowance ?? (s.gross != null && s.gross > known ? Math.round(s.gross - known) : 0);
  return { basic, hra, conveyance, special_allowance: special, other_allowances: other, tds: s.tds ?? 0 };
}
