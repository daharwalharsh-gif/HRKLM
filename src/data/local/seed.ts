/**
 * Synthetic demo data for local mode. All people, IDs and bank numbers are fictional.
 * Organisation structure (departments / designations) mirrors the real employee master.
 * Real employee data is loaded through Employee Management → Import Excel.
 */
import {
  DEFAULT_COMPANY_SETTINGS,
  DEFAULT_LEAVE_TYPES,
  DEFAULT_SALARY_COMPONENTS,
  DEFAULT_LEAVE_POLICY,
  EXIT_CHECKLIST,
  MODULES,
  ROLE_TEMPLATES,
  WORKFLOW_DEFINITIONS,
  expandMatrix,
} from "@/lib/constants";
import { summarizeMonth } from "@/lib/attendance";
import { computeElRow, leaveDaysIn, mergeMonths } from "@/lib/el";
import { addDays, addMonths, daysInMonth, eachDay, monthEnd, monthStart, toISODate, todayISO, weekday } from "@/lib/format";
import { computePayslip, computeStructure } from "@/lib/payroll";
import type { Attendance, AuditLog, Employee, LeaveRegister, LeaveRequest, Payslip, RowOf, TableName } from "../types";
import type { LocalDB } from "./engine";
import { LOCAL_DB_VERSION, LOCAL_TABLES } from "./engine";

export const DEMO_PASSWORD = "Demo@123";

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FESTIVALS: Record<number, [string, string][]> = {
  2025: [["2025-03-14", "Holi"], ["2025-03-31", "Id-ul-Fitr"], ["2025-08-09", "Raksha Bandhan"], ["2025-08-16", "Janmashtami"], ["2025-10-02", "Dussehra"], ["2025-10-20", "Diwali"], ["2025-10-21", "Govardhan Puja"], ["2025-10-23", "Bhai Dooj"]],
  2026: [["2026-03-04", "Holi"], ["2026-03-20", "Id-ul-Fitr"], ["2026-03-26", "Ram Navami"], ["2026-08-28", "Raksha Bandhan"], ["2026-09-04", "Janmashtami"], ["2026-10-20", "Dussehra"], ["2026-11-08", "Diwali"], ["2026-11-09", "Govardhan Puja"], ["2026-11-11", "Bhai Dooj"]],
  2027: [["2027-03-22", "Holi"], ["2027-03-10", "Id-ul-Fitr"], ["2027-08-17", "Raksha Bandhan"], ["2027-08-25", "Janmashtami"], ["2027-10-09", "Dussehra"], ["2027-10-29", "Diwali"], ["2027-10-30", "Govardhan Puja"], ["2027-11-01", "Bhai Dooj"]],
};

function holidaysFor(year: number): [string, string, "national" | "festival"][] {
  const fixed: [string, string, "national"][] = [
    [`${year}-01-26`, "Republic Day", "national"],
    [`${year}-08-15`, "Independence Day", "national"],
    [`${year}-10-02`, "Gandhi Jayanti", "national"],
    [`${year}-12-25`, "Christmas", "national"],
  ];
  const fest = (FESTIVALS[year] ?? []).map(([d, n]) => [d, n, "festival"] as [string, string, "festival"]);
  const seen = new Set<string>();
  return [...fixed, ...fest].filter(([d]) => (seen.has(d) ? false : (seen.add(d), true)));
}

type EmpSpec = {
  name: string;
  g: "male" | "female";
  dept: string;
  sub: string;
  desig: string;
  gross: number;
  type?: "monthly" | "piece_rate";
  cat: "management" | "staff" | "supervisor" | "worker";
  mgr: number | null;
  doj: string;
  login?: { email: string; role: string };
  shift?: "GEN" | "FAC";
};

const EMPLOYEES: EmpSpec[] = [
  { name: "Rajesh Agarwal", g: "male", dept: "Admin", sub: "Management", desig: "Director", gross: 150000, cat: "management", mgr: null, doj: "2010-04-01", login: { email: "director@klm.demo", role: "super_admin" } },
  { name: "Neha Sharma", g: "female", dept: "Staff", sub: "HR", desig: "Manager", gross: 55000, cat: "staff", mgr: 0, doj: "2016-07-11", login: { email: "hr@klm.demo", role: "hr_admin" } },
  { name: "Sunita Yadav", g: "female", dept: "Staff", sub: "HR", desig: "Executive", gross: 24000, cat: "staff", mgr: 1, doj: "2021-02-15", login: { email: "hrexec@klm.demo", role: "hr_executive" } },
  { name: "Amit Verma", g: "male", dept: "Staff", sub: "Accounts", desig: "Manager", gross: 52000, cat: "staff", mgr: 0, doj: "2014-09-01", login: { email: "payroll@klm.demo", role: "payroll_manager" } },
  { name: "Pooja Gupta", g: "female", dept: "Staff", sub: "Accounts", desig: "Executive", gross: 22000, cat: "staff", mgr: 3, doj: "2022-06-13", login: { email: "finance@klm.demo", role: "finance_executive" } },
  { name: "Vikas Tyagi", g: "male", dept: "Garments", sub: "Production", desig: "Production Head", gross: 65000, cat: "management", mgr: 0, doj: "2013-01-07", login: { email: "manager@klm.demo", role: "department_manager" }, shift: "FAC" },
  { name: "Sanjay Pal", g: "male", dept: "Garments", sub: "Line Man", desig: "Line Man", gross: 26000, cat: "supervisor", mgr: 5, doj: "2017-06-01", login: { email: "teamlead@klm.demo", role: "team_leader" }, shift: "FAC" },
  { name: "Ritu Devi", g: "female", dept: "Garments", sub: "Tailor-G", desig: "Tailor", gross: 14500, type: "piece_rate", cat: "worker", mgr: 6, doj: "2019-03-04", login: { email: "employee@klm.demo", role: "employee" }, shift: "FAC" },
  { name: "Kavita Saini", g: "female", dept: "Garments", sub: "Tailor-G", desig: "Tailor", gross: 13800, type: "piece_rate", cat: "worker", mgr: 6, doj: "2020-08-17", shift: "FAC" },
  { name: "Imran Ansari", g: "male", dept: "Garments", sub: "Tailor-B", desig: "Tailor", gross: 15200, type: "piece_rate", cat: "worker", mgr: 6, doj: "2018-11-12", shift: "FAC" },
  { name: "Salim Khan", g: "male", dept: "Garments", sub: "Tailor-B", desig: "Tailor", gross: 14900, type: "piece_rate", cat: "worker", mgr: 6, doj: "2021-10-04", shift: "FAC" },
  { name: "Rekha Chauhan", g: "female", dept: "Garments", sub: "Cutting", desig: "Master", gross: 21000, cat: "worker", mgr: 5, doj: "2015-05-18", shift: "FAC" },
  { name: "Mohit Rastogi", g: "male", dept: "Garments", sub: "QC", desig: "QC", gross: 17500, cat: "worker", mgr: 5, doj: "2019-12-02", shift: "FAC" },
  { name: "Anjali Mittal", g: "female", dept: "Garments", sub: "QC", desig: "QC", gross: 16800, cat: "worker", mgr: 5, doj: "2023-01-16", shift: "FAC" },
  { name: "Kuldeep Rana", g: "male", dept: "Garments", sub: "Helper", desig: "Helper", gross: 11500, cat: "worker", mgr: 6, doj: "2024-02-05", shift: "FAC" },
  { name: "Shabnam Ansari", g: "female", dept: "Garments", sub: "Helper", desig: "Helper", gross: 11200, cat: "worker", mgr: 6, doj: "2024-07-22", shift: "FAC" },
  { name: "Tarun Malik", g: "male", dept: "Boxing", sub: "Boxing", desig: "HOD", gross: 38000, cat: "supervisor", mgr: 0, doj: "2012-04-02", shift: "FAC" },
  { name: "Rakesh Singh", g: "male", dept: "Boxing", sub: "Helper", desig: "Helper", gross: 11800, cat: "worker", mgr: 16, doj: "2022-03-14", shift: "FAC" },
  { name: "Suman Devi", g: "female", dept: "Boxing", sub: "Boxing", desig: "Helper", gross: 11300, cat: "worker", mgr: 16, doj: "2023-09-11", shift: "FAC" },
  { name: "Naveen Goel", g: "male", dept: "Boxing", sub: "Pressman", desig: "Pressman", gross: 13500, cat: "worker", mgr: 16, doj: "2020-01-20", shift: "FAC" },
  { name: "Ashok Yadav", g: "male", dept: "Packing", sub: "Packing", desig: "Supervisor", gross: 22000, cat: "supervisor", mgr: 16, doj: "2016-10-03", shift: "FAC" },
  { name: "Geeta Pal", g: "female", dept: "Packing", sub: "Packing", desig: "Helper", gross: 11000, cat: "worker", mgr: 20, doj: "2025-01-06", shift: "FAC" },
  { name: "Arun Jain", g: "male", dept: "Printing", sub: "Printing", desig: "Executive", gross: 19500, cat: "staff", mgr: 0, doj: "2018-05-07" },
  { name: "Meena Kumari", g: "female", dept: "Sticker", sub: "Sticker", desig: "Helper", gross: 11000, cat: "worker", mgr: 22, doj: "2024-11-18", shift: "FAC" },
  { name: "Gaurav Mittal", g: "male", dept: "Staff", sub: "Merchandiser", desig: "Manager", gross: 48000, cat: "staff", mgr: 0, doj: "2015-08-24" },
  { name: "Priya Rastogi", g: "female", dept: "Staff", sub: "Merchandiser", desig: "Sr Executive", gross: 30000, cat: "staff", mgr: 24, doj: "2020-02-10" },
  { name: "Rohit Saini", g: "male", dept: "Staff", sub: "Online Sales", desig: "Sales Executive", gross: 21000, cat: "staff", mgr: 24, doj: "2023-04-03" },
  { name: "Nisha Goel", g: "female", dept: "Staff", sub: "CAD Designer", desig: "Executive", gross: 26000, cat: "staff", mgr: 24, doj: "2021-07-19" },
  { name: "Yogesh Rawat", g: "male", dept: "Warehouse", sub: "Ware House", desig: "Supervisor", gross: 23000, cat: "supervisor", mgr: 0, doj: "2017-12-04" },
  { name: "Dinesh Chauhan", g: "male", dept: "Warehouse", sub: "Ware House", desig: "Helper", gross: 11600, cat: "worker", mgr: 28, doj: "2022-08-29" },
  { name: "Nitin Bhatia", g: "male", dept: "Store", sub: "Store", desig: "Executive", gross: 18500, cat: "staff", mgr: 28, doj: "2019-06-17" },
  { name: "Mukesh Pal", g: "male", dept: "Maintenance", sub: "Electrician", desig: "Electrician", gross: 17000, cat: "worker", mgr: 0, doj: "2018-01-08", shift: "FAC" },
  { name: "Ramesh Singh", g: "male", dept: "Admin", sub: "Driver", desig: "Driver", gross: 14000, cat: "worker", mgr: 1, doj: "2016-03-21" },
  { name: "Komal Verma", g: "female", dept: "Admin", sub: "Housekeeper", desig: "Housekeeper", gross: 10500, cat: "worker", mgr: 1, doj: "2023-11-06" },
  { name: "Ajay Tyagi", g: "male", dept: "Bag Filling", sub: "Bag Filling", desig: "Helper", gross: 11000, cat: "worker", mgr: 16, doj: "2025-05-12", shift: "FAC" },
  { name: "Rubina Khan", g: "female", dept: "Garments", sub: "Tailor-G", desig: "Tailor", gross: 13900, type: "piece_rate", cat: "worker", mgr: 6, doj: "__THIS_MONTH__", shift: "FAC" },
  { name: "Anil Goel", g: "male", dept: "Garments", sub: "Helper", desig: "Helper", gross: 11000, cat: "worker", mgr: 6, doj: "2023-06-05", shift: "FAC" },
  { name: "Seema Jain", g: "female", dept: "Staff", sub: "Accounts", desig: "Executive", gross: 20000, cat: "staff", mgr: 3, doj: "2021-09-13" },
];
const RESIGNED_IDX = 36;
const ON_NOTICE_IDX = 37;

const DEPARTMENTS = ["Staff", "Garments", "Boxing", "Packing", "Admin", "Sticker", "Printing", "Warehouse", "Store", "Maintenance", "Bag Filling"];
const DESIGNATIONS: [string, number][] = [
  ["Director", 1], ["Production Head", 2], ["O2D Head", 2], ["Manager", 3], ["Sales Manager", 3], ["HOD", 3], ["Sr Executive", 4], ["Executive", 5],
  ["Executive Assistant", 5], ["Sales Executive", 5], ["Field Executive", 5], ["Sales Co-ordinator", 5], ["CRM - Domestic", 5], ["Supervisor", 5],
  ["Master", 6], ["Line Man", 6], ["QC", 6], ["Sample Man", 7], ["Tailor", 7], ["Pressman", 7], ["Electrician", 7], ["Driver", 8], ["Helper", 8],
  ["Housekeeper", 8], ["Gardener", 8], ["Security Guard", 8],
];
const BANKS: [string, string][] = [["Punjab National Bank", "PUNB"], ["State Bank of India", "SBIN"], ["Canara Bank", "CNRB"], ["Bank of India", "BKID"], ["Union Bank of India", "UBIN"], ["HDFC Bank", "HDFC"], ["Bank of Baroda", "BARB"]];
const EDUCATION = ["Graduate (Bachelor's Degree)", "Senior Secondary", "Matric", "Non-Matric", "8th Standard", "Post Graduate"];
const SKILLS: Record<string, string[]> = {
  worker: ["Stitching", "Overlock machine", "Finishing", "Quality checks", "Packing", "Pressing"],
  staff: ["MS Excel", "Tally ERP", "Communication", "Vendor coordination", "Reporting", "Merchandising"],
  supervisor: ["Line balancing", "Team handling", "Production planning", "5S", "Quality control"],
  management: ["Leadership", "Strategy", "Budgeting", "Operations", "Stakeholder management"],
};
const FATHERS = ["Ram Prasad", "Suresh Chand", "Om Prakash", "Bhagwan Das", "Shyam Lal", "Abdul Rashid", "Harish Chandra", "Prem Chand", "Mohan Lal", "Kailash Nath"];
const MOTHERS = ["Kamla Devi", "Savitri Devi", "Shanti Devi", "Saroj", "Usha Rani", "Nasreen Begum", "Pushpa", "Sushila", "Kusum", "Kanta"];
const AREAS = ["Shastri Nagar", "Ganga Nagar", "Pallavpuram", "Modipuram", "Kanker Khera", "Saket", "Jagriti Vihar", "Lisari Gate", "Brahmpuri", "Partapur"];

const uuid = () => crypto.randomUUID();

export function buildSeed(opts: { empty?: boolean } = {}): LocalDB {
  const rand = rng(20261223);
  const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const between = (a: number, b: number) => Math.floor(a + rand() * (b - a + 1));
  const today = todayISO();
  const nowTs = new Date().toISOString();
  const ts = (iso: string, h = 10, m = 0) => {
    const [y, mo, d] = iso.split("-").map(Number);
    return new Date(y, mo - 1, d, h, m).toISOString();
  };

  const db = {
    __version: LOCAL_DB_VERSION,
    __auth: [],
  } as unknown as LocalDB;
  for (const t of LOCAL_TABLES) (db as unknown as Record<string, unknown[]>)[t] = [];

  const companyId = uuid();
  const base = (created = nowTs) => ({ id: uuid(), company_id: companyId, created_at: created, updated_at: created });
  const push = <T extends TableName>(t: T, row: RowOf<T>) => {
    (db[t] as RowOf<T>[]).push(row);
    return row;
  };
  const log = (entity: TableName, action: AuditLog["action"], row: { id: string; employee_id?: string | null }, at: string, actor: string | null, actorName: string, oldData: Record<string, unknown> | null = null, newData: Record<string, unknown> | null = null) =>
    push("audit_logs", {
      ...base(at),
      user_id: actor,
      actor_name: actorName,
      action,
      entity,
      entity_id: row.id,
      employee_id: entity === "employees" ? row.id : row.employee_id ?? null,
      summary: null,
      old_data: oldData,
      new_data: newData ?? (row as Record<string, unknown>),
    });

  /* ---------- company & masters ---------- */
  push("companies", {
    id: companyId,
    created_at: "2010-04-01T04:30:00.000Z",
    updated_at: nowTs,
    name: "KLM",
    legal_name: "KLM (demo data)",
    logo_url: null,
    email: "hr@klm.demo",
    phone: "+91 121 400 0000",
    website: null,
    address: "Industrial Area, Partapur",
    city: "Meerut",
    state: "Uttar Pradesh",
    country: "India",
    pincode: "250103",
    gstin: null,
    pan: null,
    tan: null,
    currency: "INR",
    timezone: "Asia/Kolkata",
    employee_code_prefix: "EMP-",
    employee_code_padding: 4,
    next_employee_number: 1,
    settings: structuredClone(DEFAULT_COMPANY_SETTINGS),
  });
  const company = db.companies[0];
  const settings = company.settings;

  const branchHO = push("branches", { ...base(), name: "Head Office", code: "HO", address: "Industrial Area, Partapur", city: "Meerut", state: "Uttar Pradesh", is_head_office: true, is_active: true });
  const branchFac = push("branches", { ...base(), name: "Production Unit", code: "PU1", address: "Delhi Road", city: "Meerut", state: "Uttar Pradesh", is_head_office: false, is_active: true });
  const branchWh = push("branches", { ...base(), name: "Warehouse", code: "WH", address: "Mohkampur Phase II", city: "Meerut", state: "Uttar Pradesh", is_head_office: false, is_active: true });

  const dept = new Map<string, string>();
  for (const name of DEPARTMENTS) dept.set(name, push("departments", { ...base(), name, code: name.slice(0, 3).toUpperCase(), description: null, head_employee_id: null, is_active: true }).id);
  const desig = new Map<string, string>();
  for (const [name, level] of DESIGNATIONS) desig.set(name, push("designations", { ...base(), name, level, department_id: null, description: null, is_active: true }).id);

  const shiftGen = push("shifts", { ...base(), name: "General Shift", code: "GEN", start_time: "09:30", end_time: "18:30", break_minutes: 60, grace_minutes: 15, half_day_hours: 4, full_day_hours: 8, is_night_shift: false, weekly_offs: null, color: "#2563eb", is_active: true });
  const shiftFac = push("shifts", { ...base(), name: "Factory Shift", code: "FAC", start_time: "08:30", end_time: "17:30", break_minutes: 60, grace_minutes: 10, half_day_hours: 4, full_day_hours: 8, is_night_shift: false, weekly_offs: null, color: "#16a34a", is_active: true });
  push("shifts", { ...base(), name: "Night Shift", code: "NGT", start_time: "20:00", end_time: "05:00", break_minutes: 45, grace_minutes: 10, half_day_hours: 4, full_day_hours: 8, is_night_shift: true, weekly_offs: null, color: "#7c3aed", is_active: true });

  const roleId = new Map<string, string>();
  for (const t of ROLE_TEMPLATES) {
    const r = push("roles", { ...base("2010-04-01T04:30:00.000Z"), key: t.key, name: t.name, description: t.description, scope: t.scope, is_system: true });
    roleId.set(t.key, r.id);
    for (const m of MODULES) {
      const p = expandMatrix(t.matrix, m.key);
      push("permissions", { ...base("2010-04-01T04:30:00.000Z"), role_id: r.id, module: m.key, can_view: p.view, can_add: p.add, can_edit: p.edit, can_delete: p.delete, can_approve: p.approve, can_export: p.export });
    }
  }
  for (const w of WORKFLOW_DEFINITIONS) push("workflows", { ...base(), key: w.key, name: w.name, description: w.description, steps: [...w.steps], settings: { ...w.settings }, is_active: true });
  const leaveTypes = DEFAULT_LEAVE_TYPES.map((l) => push("leave_types", { ...base(), ...l, requires_document: l.code === "ML", is_active: true }));
  for (const c of DEFAULT_SALARY_COMPONENTS) push("salary_components", { ...base(), ...c, is_active: true });
  push("salary_components", { ...base(), name: "Attendance Bonus", code: "ATTBONUS", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: false, taxable: true, is_active: false });

  const year = Number(today.slice(0, 4));
  const holidaySet = new Set<string>();
  for (const y of [year - 1, year, year + 1])
    for (const [d, name, type] of holidaysFor(y)) {
      holidaySet.add(d);
      push("holidays", { ...base(), name, date: d, type, branch_id: null, description: null });
    }

  // Company admin (no employee record) — exists in both full & empty seeds.
  const adminUser = push("users", { ...base("2010-04-01T04:30:00.000Z"), email: "admin@klm.demo", full_name: "Company Administrator", role_id: roleId.get("company_admin")!, employee_id: null, avatar_url: null, is_active: true, last_login_at: null });
  db.__auth.push({ user_id: adminUser.id, email: adminUser.email, password: DEMO_PASSWORD });

  if (opts.empty) {
    company.legal_name = "KLM";
    return db;
  }

  /* ---------- employees ---------- */
  const thisMonth = monthStart(today);
  const emps: Employee[] = [];
  const userIdByEmp = new Map<string, string>();
  const hrUserName = "Neha Sharma";
  let hrUserId: string | null = null;

  EMPLOYEES.forEach((s, i) => {
    const doj = s.doj === "__THIS_MONTH__" ? addDays(thisMonth, Math.min(2, Math.max(0, Number(today.slice(8, 10)) - 1))) : s.doj;
    const dobYear = Number(doj.slice(0, 4)) - between(20, 34);
    const dob = `${dobYear}-${String(between(1, 12)).padStart(2, "0")}-${String(between(1, 28)).padStart(2, "0")}`;
    const first = s.name.split(" ")[0].toLowerCase();
    const isStaff = s.cat !== "worker";
    const area = pick(AREAS);
    const code = "EMP-" + String(i + 1).padStart(4, "0");
    const created = ts(doj, 10, 15);
    const e: Employee = {
      ...base(created),
      employee_code: code,
      photo_url: null,
      full_name: s.name,
      father_name: pick(FATHERS) + " " + s.name.split(" ").slice(-1)[0],
      mother_name: pick(MOTHERS),
      date_of_birth: i === 7 ? addDays(today, 3).replace(/^\d{4}/, String(dobYear)) : dob,
      gender: s.g,
      marital_status: rand() > 0.4 ? "married" : "single",
      personal_email: `${first}.${s.name.split(" ").slice(-1)[0].toLowerCase()}@example.com`,
      mobile: "9" + String(between(100000000, 999999999)),
      emergency_contact_name: pick(FATHERS),
      emergency_contact_phone: "8" + String(between(100000000, 999999999)),
      emergency_contact_relation: pick(["Father", "Spouse", "Brother", "Mother"]),
      blood_group: pick(["A+", "B+", "O+", "AB+", "B-", "O-"]),
      current_address: `${between(10, 450)}, ${area}, Meerut, Uttar Pradesh - 2500${between(1, 9)}`,
      permanent_address: `${between(10, 450)}, ${area}, Meerut, Uttar Pradesh - 2500${between(1, 9)}`,
      date_of_joining: doj,
      department_id: dept.get(s.dept)!,
      sub_department: s.sub,
      designation_id: desig.get(s.desig)!,
      branch_id: s.dept === "Warehouse" || s.dept === "Store" ? branchWh.id : s.cat === "worker" || s.dept === "Garments" ? branchFac.id : branchHO.id,
      reporting_manager_id: null,
      employment_type: i === 35 ? "trainee" : s.cat === "worker" && rand() > 0.85 ? "contract" : "full_time",
      work_mode: s.dept === "Staff" && s.sub === "Online Sales" ? "hybrid" : s.desig === "Field Executive" ? "field" : "office",
      shift_id: s.shift === "FAC" ? shiftFac.id : shiftGen.id,
      probation_months: 6,
      confirmation_date: addMonths(doj, 6),
      status: i === RESIGNED_IDX ? "resigned" : i === ON_NOTICE_IDX ? "on_notice" : addMonths(doj, 6) > today ? "probation" : "active",
      work_email: isStaff ? `${first}@klm.demo` : null,
      employee_category: s.cat,
      salary_type: s.type ?? "monthly",
      skill_level: s.cat === "worker" ? pick(["skilled", "skilled", "semi_skilled", "unskilled"] as const) : "highly_skilled",
      gratuity_eligible: doj <= addMonths(today, -60),
      skills: [pick(SKILLS[s.cat]), pick(SKILLS[s.cat])].filter((v, k, a) => a.indexOf(v) === k),
      qualifications: s.cat === "worker" ? pick(EDUCATION.slice(1)) : pick([EDUCATION[0], EDUCATION[5]]),
      previous_experience: rand() > 0.5 ? `${between(1, 6)} years at a garment export house` : null,
      notes: null,
      description: null,
      custom_fields: [],
      login_enabled: false,
      user_id: null,
      date_of_exit: null,
      exit_reason: null,
      created_by: null,
    };
    emps.push(push("employees", e));
  });
  company.next_employee_number = emps.length + 1;
  emps.forEach((e, i) => {
    const m = EMPLOYEES[i].mgr;
    e.reporting_manager_id = m == null ? null : emps[m].id;
  });
  // Department heads
  for (const d of db.departments) {
    const head = { Garments: 5, Boxing: 16, Staff: 1, Warehouse: 28, Admin: 0, Packing: 20, Printing: 22 }[d.name];
    if (head != null) d.head_employee_id = emps[head].id;
  }

  /* ---------- logins ---------- */
  EMPLOYEES.forEach((s, i) => {
    if (!s.login) return;
    const e = emps[i];
    const u = push("users", { ...base(e.created_at), email: s.login.email, full_name: e.full_name, role_id: roleId.get(s.login.role)!, employee_id: e.id, avatar_url: null, is_active: true, last_login_at: null });
    db.__auth.push({ user_id: u.id, email: u.email, password: DEMO_PASSWORD });
    e.user_id = u.id;
    e.login_enabled = true;
    userIdByEmp.set(e.id, u.id);
    if (i === 1) hrUserId = u.id;
  });
  const hr = hrUserId as string | null;

  for (const e of emps) log("employees", "create", e, e.created_at, hr, hrUserName, null, { employee_code: e.employee_code, full_name: e.full_name, status: "active" });

  /* ---------- financials & salary ---------- */
  const structByEmp = new Map<string, RowOf<"salary_structures">>();
  emps.forEach((e, i) => {
    const s = EMPLOYEES[i];
    const [bank, ifsc] = pick(BANKS);
    push("employee_financials", {
      ...base(e.created_at),
      employee_id: e.id,
      aadhaar_number: String(between(2000, 9999)) + String(between(1000, 9999)) + String(between(1000, 9999)),
      pan_number: s.cat === "worker" && rand() > 0.5 ? null : `${String.fromCharCode(65 + between(0, 25))}${String.fromCharCode(65 + between(0, 25))}${String.fromCharCode(65 + between(0, 25))}P${s.name[0]}${between(1000, 9999)}${String.fromCharCode(65 + between(0, 25))}`,
      uan_number: "10" + String(between(1000000000, 9999999999)),
      pf_number: `UP/MRT/${between(10000, 99999)}/${String(i + 1).padStart(3, "0")}`,
      esic_number: s.gross <= 21000 ? String(between(1000000000, 9999999999)) : null,
      payment_mode: s.cat === "worker" && rand() > 0.9 ? "cash" : "bank_transfer",
      bank_name: bank,
      bank_account_number: String(between(1000000, 9999999)) + String(between(10000000, 99999999)),
      bank_ifsc: `${ifsc}0${between(100000, 999999)}`,
      bank_branch: "Meerut",
      account_holder_name: e.full_name,
    });
    const staffLike = s.cat !== "worker";
    const basic = staffLike ? Math.round(s.gross * 0.5) : Math.round(s.gross * 0.85);
    const hra = staffLike ? Math.round(basic * 0.4) : 0;
    const conv = staffLike ? 1600 : 0;
    const special = staffLike ? s.gross - basic - hra - conv : 0;
    const other = staffLike ? 0 : s.gross - basic;
    const tds = s.gross >= 100000 ? 9500 : s.gross >= 60000 ? 2100 : 0;
    const flags = { pf_applicable: s.cat !== "management" || s.gross < 100000, esi_applicable: s.gross <= 21000, pt_applicable: true };
    const calc = computeStructure({ basic, hra, conveyance: conv, special_allowance: special, other_allowances: other, tds, ...flags }, settings.payroll);
    const st = push("salary_structures", {
      ...base(e.created_at),
      employee_id: e.id,
      effective_from: e.date_of_joining,
      ctc_annual: calc.ctc_annual,
      basic,
      hra,
      conveyance: conv,
      special_allowance: special,
      other_allowances: other,
      gross_monthly: calc.gross_monthly,
      ...flags,
      pf_employee: calc.pf_employee,
      esi_employee: calc.esi_employee,
      professional_tax: calc.professional_tax,
      tds,
      net_monthly: calc.net_monthly,
      employer_pf: calc.employer_pf,
      employer_esi: calc.employer_esi,
      is_current: true,
      remarks: "Salary on joining",
    });
    structByEmp.set(e.id, st);
  });

  /* ---------- exits ---------- */
  const resigned = emps[RESIGNED_IDX];
  const lastMonth = addMonths(thisMonth, -1);
  const resignedLwd = addDays(lastMonth, 14);
  resigned.date_of_exit = resignedLwd;
  resigned.exit_reason = "Relocating to hometown";
  const onNotice = emps[ON_NOTICE_IDX];

  /* ---------- leave ---------- */
  const histStart = addMonths(thisMonth, -3);
  const yesterday = addDays(today, -1);
  const leaveReqs: LeaveRequest[] = [];
  const leaveByEmpDate = new Map<string, LeaveRequest>();
  const ltBy = (code: string) => leaveTypes.find((l) => l.code === code)!;
  const workingDays = (from: string, to: string) => eachDay(from, to).filter((d) => !settings.weekly_offs.includes(weekday(d)) && !holidaySet.has(d));
  const mkLeave = (e: Employee, code: string, from: string, to: string, status: LeaveRequest["status"], reason: string) => {
    const days = workingDays(from, to);
    if (!days.length) return null;
    const mgr = e.reporting_manager_id;
    const applied = ts(addDays(from, -between(2, 7)), 11, 20);
    const lr = push("leave_requests", {
      ...base(applied),
      employee_id: e.id,
      leave_type_id: ltBy(code).id,
      from_date: from,
      to_date: to,
      half_day: false,
      days: days.length,
      reason,
      status,
      manager_id: mgr,
      manager_action_at: status !== "pending" ? ts(addDays(from, -1), 12) : null,
      manager_remarks: status === "rejected" ? "Peak production week – please reschedule." : status !== "pending" ? "OK" : null,
      hr_action_by: status === "approved" ? hr : null,
      hr_action_at: status === "approved" ? ts(addDays(from, -1), 16) : null,
      hr_remarks: status === "approved" ? "Approved" : null,
      attachment_path: null,
    });
    leaveReqs.push(lr);
    if (status === "approved") for (const d of days) leaveByEmpDate.set(`${e.id}|${d}`, lr);
    log("leave_requests", "create", lr, applied, userIdByEmp.get(e.id) ?? null, e.full_name);
    if (status === "approved") log("leave_requests", "update", lr, lr.hr_action_at!, hr, hrUserName, { status: "manager_approved" }, { status: "approved" });
    return lr;
  };

  const reasons = ["Family function", "Not feeling well", "Personal work", "Child's school event", "Village visit", "Medical appointment"];
  const activeIdx = emps.map((_, i) => i).filter((i) => i !== RESIGNED_IDX);
  for (let k = 0; k < 22; k++) {
    const i = pick(activeIdx);
    const e = emps[i];
    const from = addDays(histStart, between(0, 75));
    if (from < e.date_of_joining || from >= yesterday) continue;
    const len = between(0, 2);
    mkLeave(e, pick(["CL", "CL", "SL", "EL", "LWP"]), from, addDays(from, len), "approved", pick(reasons));
  }
  // Currently on leave (covers today)
  mkLeave(emps[13], "SL", addDays(today, -1), addDays(today, 1), "approved", "Viral fever");
  mkLeave(emps[26], "CL", today, today, "approved", "Personal work");
  // Pending pipeline
  mkLeave(emps[7], "CL", addDays(today, 6), addDays(today, 7), "pending", "Sister's wedding");
  mkLeave(emps[9], "EL", addDays(today, 10), addDays(today, 14), "pending", "Annual family trip");
  mkLeave(emps[19], "CL", addDays(today, 4), addDays(today, 4), "manager_approved", "Bank work");
  mkLeave(emps[25], "SL", addDays(today, 2), addDays(today, 3), "manager_approved", "Dental surgery");
  mkLeave(emps[17], "CL", addDays(today, -12), addDays(today, -11), "rejected", "Personal work");

  /* ---------- attendance ---------- */
  const shiftOf = (e: Employee) => (e.shift_id === shiftFac.id ? shiftFac : shiftGen);
  const attRows: Attendance[] = [];
  for (const e of emps) {
    const start = e.date_of_joining > histStart ? e.date_of_joining : histStart;
    const end = e.date_of_exit && e.date_of_exit < today ? e.date_of_exit : today;
    const sh = shiftOf(e);
    const [sh_h, sh_m] = sh.start_time.split(":").map(Number);
    for (const d of eachDay(start, end)) {
      if (settings.weekly_offs.includes(weekday(d)) || holidaySet.has(d)) continue;
      const lr = leaveByEmpDate.get(`${e.id}|${d}`);
      const row: Attendance = {
        ...base(ts(d, 20)),
        employee_id: e.id,
        date: d,
        check_in: null,
        check_out: null,
        work_minutes: null,
        late_minutes: 0,
        overtime_minutes: 0,
        status: "present",
        source: "web",
        leave_request_id: null,
        is_locked: false,
        remarks: null,
      };
      if (lr) {
        Object.assign(row, { status: "on_leave", source: "leave", leave_request_id: lr.id });
      } else {
        const r = rand();
        if (d === today) {
          if (r < 0.78) {
            const inMin = sh_h * 60 + sh_m - 12 + between(0, 32);
            row.check_in = ts(d, Math.floor(inMin / 60), inMin % 60);
            row.late_minutes = Math.max(0, inMin - (sh_h * 60 + sh_m) > sh.grace_minutes ? inMin - (sh_h * 60 + sh_m) : 0);
            row.work_minutes = 0;
          } else continue; // not yet checked in
        } else if (r < 0.045) {
          row.status = "absent";
          row.source = "manual";
        } else {
          const lateR = rand();
          const inMin = sh_h * 60 + sh_m - 15 + (lateR < 0.12 ? between(20, 55) : between(0, 22));
          const half = r < 0.075;
          const workMin = half ? between(250, 300) : between(480, 560);
          const outMin = inMin + workMin + sh.break_minutes;
          row.check_in = ts(d, Math.floor(inMin / 60), inMin % 60);
          row.check_out = ts(d, Math.floor(outMin / 60), outMin % 60);
          row.work_minutes = workMin;
          const lateBy = inMin - (sh_h * 60 + sh_m);
          row.late_minutes = lateBy > sh.grace_minutes ? lateBy : 0;
          row.overtime_minutes = Math.max(0, workMin - 480);
          row.status = half ? "half_day" : "present";
          row.source = rand() > 0.3 ? "web" : "biometric";
        }
      }
      attRows.push(push("attendance", row));
    }
  }

  /* ---------- EL register ---------- */
  // Months of this year before the attendance history, as if imported from the leave sheet.
  // A separate random stream keeps every other generated figure unchanged.
  const elRand = rng(20260101);
  const elBetween = (a: number, b: number) => Math.floor(a + elRand() * (b - a + 1));
  const regRows: LeaveRegister[] = [];
  const regMonths = histStart.slice(0, 4) === String(year) ? Number(histStart.slice(5, 7)) - 1 : 0;
  for (const e of emps) {
    for (let m = 1; m <= regMonths; m++) {
      const ms = `${year}-${String(m).padStart(2, "0")}-01`;
      if (e.date_of_joining > monthEnd(ms) || (e.date_of_exit && e.date_of_exit < ms)) continue;
      const partial = e.date_of_joining > ms;
      const worked = partial ? elBetween(6, 16) : elBetween(20, 25) + (elRand() < 0.2 ? 0.5 : 0);
      const usedEl = elRand() < 0.18 ? elBetween(1, 2) : 0;
      const usedCl = elRand() < 0.15 ? (elRand() < 0.3 ? 0.5 : 1) : 0;
      regRows.push(push("leave_register", { ...base(ts(monthEnd(ms), 18)), employee_id: e.id, year, month: m, worked_days: worked, used_el: usedEl, used_cl: usedCl, paid_days: null, source: "import", remarks: null }));
    }
  }
  // One month corrected by HR (shows the manual-override marker).
  const lastFullMonth = Number(thisMonth.slice(5, 7)) - 1;
  if (lastFullMonth >= 1 && thisMonth.slice(0, 4) === String(year) && emps[4]) {
    regRows.push(push("leave_register", { ...base(), employee_id: emps[4].id, year, month: lastFullMonth, worked_days: 24, used_el: 1, used_cl: 0, paid_days: null, source: "manual", remarks: "Corrected from the punch register" }));
  }

  /* ---------- leave balances ---------- */
  // EL follows the register: opening = carried_forward (a few negative, a few above the hold of 30),
  // allocated = EL earned so far, used = EL enjoyed. CL = the policy quota minus CL used.
  const policy = DEFAULT_LEAVE_POLICY;
  const OPENING: Record<number, number> = { 3: -3, 11: -1.5, 21: -0.5, 5: 36, 14: 42 };
  const codeOf = new Map(leaveTypes.map((t) => [t.id, t.code]));
  for (const [i, e] of emps.entries()) {
    const approved = leaveReqs.filter((l) => l.employee_id === e.id && l.status === "approved");
    const months = mergeMonths({
      year,
      asOf: today,
      register: regRows.filter((r) => r.employee_id === e.id),
      attendance: attRows.filter((a) => a.employee_id === e.id),
      leaves: approved.map((l) => ({ from_date: l.from_date, to_date: l.to_date, half_day: l.half_day, code: codeOf.get(l.leave_type_id) ?? "" })),
      weeklyOffs: settings.weekly_offs,
      holidays: holidaySet,
    });
    const opening = i in OPENING ? OPENING[i] : e.date_of_joining.slice(0, 4) === String(year) ? 0 : elBetween(0, 36) / 2;
    const el = computeElRow({ opening, months, date_of_joining: e.date_of_joining, asOf: today }, policy);
    const ahead = (code: string) =>
      approved.filter((l) => codeOf.get(l.leave_type_id) === code).reduce((a, l) => a + leaveDaysIn(l, addDays(today, 1), `${year}-12-31`, settings.weekly_offs, holidaySet), 0);
    for (const lt of leaveTypes) {
      if (lt.applicable_gender !== "all" && lt.applicable_gender !== e.gender) continue;
      if (lt.annual_quota <= 0) continue;
      const joinedThisYear = e.date_of_joining.slice(0, 4) === String(year);
      let allocated = joinedThisYear ? Math.round((lt.annual_quota * (13 - Number(e.date_of_joining.slice(5, 7)))) / 12) : lt.annual_quota;
      let used = approved.filter((l) => l.leave_type_id === lt.id && l.from_date.startsWith(String(year))).reduce((a, l) => a + l.days, 0);
      let carried = lt.carry_forward ? between(0, 6) : 0; // keeps the main random stream as before
      if (lt.code === "EL") {
        allocated = el.earned;
        used = el.enjoyed + ahead("EL");
        carried = el.opening;
      } else if (lt.code === "CL") {
        allocated = policy.cl_per_year;
        used = el.cl_used + ahead("CL");
        carried = 0;
      }
      push("leave_balances", { ...base(), employee_id: e.id, leave_type_id: lt.id, year, allocated, used, carried_forward: carried, encashed: 0 });
    }
  }

  /* ---------- payroll (last 3 months) ---------- */
  const paidMap = new Map(leaveReqs.map((l) => [l.id, leaveTypes.find((t) => t.id === l.leave_type_id)!.is_paid]));
  const comps = db.salary_components;
  for (let k = 3; k >= 1; k--) {
    const month = addMonths(thisMonth, -k);
    const mEnd = monthEnd(month);
    const status = k === 1 ? "approved" : "paid";
    const processedAt = ts(addDays(mEnd, 2), 15);
    const run = push("payroll", {
      ...base(processedAt),
      month,
      status,
      attendance_locked: true,
      locked_at: ts(addDays(mEnd, 1), 18),
      processed_at: processedAt,
      approved_by: db.users.find((u) => u.email === "payroll@klm.demo")!.id,
      approved_at: ts(addDays(mEnd, 3), 11),
      paid_at: status === "paid" ? ts(addDays(mEnd, settings.payroll.pay_day), 10) : null,
      employee_count: 0,
      total_gross: 0,
      total_deductions: 0,
      total_net: 0,
      total_employer_cost: 0,
      notes: null,
    });
    for (const a of attRows) if (a.date >= month && a.date <= mEnd) a.is_locked = true;
    for (const e of emps) {
      if (e.date_of_joining > mEnd || (e.date_of_exit && e.date_of_exit < month)) continue;
      const st = structByEmp.get(e.id)!;
      const recs = attRows.filter((a) => a.employee_id === e.id && a.date >= month && a.date <= mEnd);
      const sum = summarizeMonth({ month, dateOfJoining: e.date_of_joining, dateOfExit: e.date_of_exit, records: recs, holidays: holidaySet, weeklyOffs: settings.weekly_offs, paidLeave: paidMap, asOf: mEnd, unmarkedAs: "absent" });
      const extra = e.salary_type === "piece_rate" ? [{ code: "PCS", name: "Piece-rate production", amount: between(1800, 5200) }] : [];
      const calc = computePayslip({ structure: st, summary: sum, settings: settings.payroll, components: comps, extraEarnings: extra });
      const slip: Payslip = push("payslips", {
        ...base(processedAt),
        employee_id: e.id,
        payroll_id: run.id,
        month,
        days_in_month: daysInMonth(month),
        payable_days: sum.payable_days,
        present_days: sum.present + sum.half_days * 0.5,
        paid_leave_days: sum.paid_leave,
        lop_days: sum.lop_days,
        earnings: calc.earnings,
        deductions: calc.deductions,
        gross_earnings: calc.gross_earnings,
        total_deductions: calc.total_deductions,
        net_pay: calc.net_pay,
        employer_pf: calc.employer_pf,
        employer_esi: calc.employer_esi,
        status,
        remarks: null,
      });
      run.employee_count++;
      run.total_gross += slip.gross_earnings;
      run.total_deductions += slip.total_deductions;
      run.total_net += slip.net_pay;
      run.total_employer_cost += slip.gross_earnings + slip.employer_pf + slip.employer_esi;
      log("payslips", "create", slip, processedAt, db.users.find((u) => u.email === "payroll@klm.demo")!.id, "Amit Verma", null, { month, net_pay: slip.net_pay, status: "processed" });
    }
  }

  /* ---------- documents ---------- */
  const docSvg = (title: string, name: string) =>
    // URI-encoded (not base64): btoa() throws on non-Latin-1 characters such as "–".
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" rx="18" fill="#eff4ff"/><rect x="16" y="16" width="608" height="368" rx="12" fill="none" stroke="#2563eb" stroke-dasharray="8 6"/><text x="40" y="80" font-family="Arial" font-size="28" fill="#172554" font-weight="bold">${title}</text><text x="40" y="130" font-family="Arial" font-size="20" fill="#334155">${name}</text><text x="40" y="350" font-family="Arial" font-size="16" fill="#64748b">Sample document – demo data</text></svg>`,
    );
  emps.forEach((e, i) => {
    const cats: [RowOf<"documents">["category"], string][] = [["aadhaar", "Aadhaar Card"], ["bank_proof", "Cancelled Cheque"]];
    if (i % 2 === 0) cats.push(["education", "Highest Qualification Certificate"]);
    if (i % 3 === 0) cats.push(["appointment_letter", "Appointment Letter"]);
    for (const [category, title] of cats) {
      const d = push("documents", {
        ...base(ts(addDays(e.date_of_joining, 1), 12)),
        employee_id: e.id,
        category,
        title,
        file_path: docSvg(title, e.full_name),
        file_name: `${title.toLowerCase().replace(/\s+/g, "-")}.svg`,
        mime_type: "image/svg+xml",
        size_bytes: 900,
        verified: i % 4 !== 1,
        verified_by: i % 4 !== 1 ? hr : null,
        verified_at: i % 4 !== 1 ? ts(addDays(e.date_of_joining, 2), 12) : null,
        expiry_date: null,
        notes: null,
        uploaded_by: hr,
      });
      log("documents", "create", d, d.created_at, hr, hrUserName, null, { title, category });
    }
  });

  /* ---------- tasks ---------- */
  const taskDefs: [number, string, RowOf<"tasks">["priority"], RowOf<"tasks">["status"], number][] = [
    [6, "Balance line 3 for the new kurta order", "high", "in_progress", 2],
    [7, "Complete 120 pcs of style KL-2214", "high", "in_progress", 1],
    [8, "Rework 18 pcs flagged by QC", "medium", "todo", 3],
    [12, "Final inspection – export lot #4471", "urgent", "todo", 1],
    [13, "Update QC defect log for last week", "low", "done", -3],
    [25, "Share costing sheet with buyer", "high", "review", 2],
    [26, "List 15 new SKUs on marketplace", "medium", "in_progress", 5],
    [27, "CAD markers for size set S–XXL", "medium", "todo", 4],
    [2, "Collect pending Aadhaar copies", "medium", "in_progress", 6],
    [4, "Reconcile November expense claims", "high", "todo", 2],
    [28, "Physical stock count – trims store", "medium", "done", -5],
    [31, "Quarterly maintenance – boiler & compressor", "high", "todo", 7],
    [20, "Packing SOP refresher for new helpers", "low", "todo", 9],
    [9, "Stitch sample for buyer approval", "medium", "done", -2],
  ];
  for (const [i, title, priority, status, due] of taskDefs) {
    const e = emps[i];
    const assigner = e.reporting_manager_id ? emps.find((x) => x.id === e.reporting_manager_id)!.user_id : hr;
    const created = ts(addDays(today, -between(3, 12)), 10);
    const t = push("tasks", { ...base(created), employee_id: e.id, title, description: null, priority, status, due_date: addDays(today, due), assigned_by: assigner ?? hr, completed_at: status === "done" ? ts(addDays(today, due), 17) : null });
    log("tasks", "create", t, created, assigner ?? hr, "Manager");
  }

  /* ---------- expenses ---------- */
  const expDefs: [number, string, string, number, RowOf<"expenses">["status"], number][] = [
    [25, "Buyer visit – cab fare", "travel", 1450, "pending", -2],
    [26, "Courier of samples to Delhi", "other", 680, "pending", -4],
    [24, "Client lunch – Tirupur buyer", "client", 3200, "approved", -9],
    [28, "Fuel – warehouse vehicle", "fuel", 2500, "approved", -11],
    [22, "Printer cartridges", "office_supplies", 1850, "reimbursed", -40],
    [27, "Design software subscription", "other", 1299, "rejected", -18],
    [3, "Bank documentation travel", "travel", 540, "reimbursed", -55],
    [32, "Vehicle toll & parking", "travel", 760, "pending", -1],
  ];
  for (const [i, title, category, amount, status, d] of expDefs) {
    const e = emps[i];
    const created = ts(addDays(today, d), 18);
    const x = push("expenses", {
      ...base(created),
      employee_id: e.id,
      title,
      category,
      expense_date: addDays(today, d),
      amount,
      description: null,
      receipt_path: null,
      status,
      approver_id: status !== "pending" ? db.users.find((u) => u.email === "finance@klm.demo")!.id : null,
      approved_at: status !== "pending" ? ts(addDays(today, d + 1), 12) : null,
      remarks: status === "rejected" ? "Not covered under policy" : null,
      payroll_id: null,
      reimbursed_at: status === "reimbursed" ? ts(addDays(today, d + 6), 12) : null,
    });
    log("expenses", "create", x, created, userIdByEmp.get(e.id) ?? hr, e.full_name);
  }

  /* ---------- assets ---------- */
  const assetDefs: [string, string, string, string, number | null, RowOf<"assets">["status"]][] = [
    ["Juki DDL-8700 Sewing Machine", "machine", "Juki", "DDL-8700", 7, "assigned"],
    ["Juki DDL-8700 Sewing Machine", "machine", "Juki", "DDL-8700", 8, "assigned"],
    ["Overlock Machine MO-6814", "machine", "Juki", "MO-6814", 9, "assigned"],
    ["Overlock Machine MO-6814", "machine", "Juki", "MO-6814", 10, "assigned"],
    ["Steam Iron Station", "tools", "Silver Star", "SS-300", 19, "assigned"],
    ["Dell Latitude 5440", "laptop", "Dell", "Latitude 5440", 1, "assigned"],
    ["Dell Latitude 5440", "laptop", "Dell", "Latitude 5440", 3, "assigned"],
    ["HP ProDesk 400", "desktop", "HP", "ProDesk 400 G9", 27, "assigned"],
    ["Samsung Galaxy A35", "mobile", "Samsung", "A35", 26, "assigned"],
    ["Company SIM – Jio", "sim", "Jio", null as unknown as string, 26, "assigned"],
    ["ID / Access card", "id_card", "HID", "iCLASS", 37, "assigned"],
    ["Lenovo ThinkPad E14", "laptop", "Lenovo", "E14 Gen 5", null, "available"],
    ["Juki DDL-8700 Sewing Machine", "machine", "Juki", "DDL-8700", null, "under_repair"],
    ["Tata Ace Gold (UP15 XX 4471)", "vehicle", "Tata", "Ace Gold", 32, "assigned"],
  ];
  assetDefs.forEach(([name, category, brand, model, i, status], k) => {
    const e = i == null ? null : emps[i];
    const a = push("assets", {
      ...base(ts(addDays(today, -between(60, 900)), 11)),
      employee_id: e?.id ?? null,
      asset_code: "AST-" + String(k + 1).padStart(4, "0"),
      name,
      category,
      brand,
      model,
      serial_number: `SN${between(100000, 999999)}`,
      purchase_date: addDays(today, -between(200, 1500)),
      purchase_cost: category === "machine" ? between(18000, 42000) : category === "laptop" ? between(52000, 78000) : category === "vehicle" ? 640000 : between(800, 24000),
      condition: status === "under_repair" ? "damaged" : pick(["good", "good", "new", "fair"] as const),
      status,
      assigned_date: e ? addDays(e.date_of_joining > addDays(today, -400) ? e.date_of_joining : addDays(today, -400), 2) : null,
      notes: null,
    });
    if (e) log("assets", "update", a, ts(a.assigned_date!, 12), hr, hrUserName, { status: "available", employee_id: null }, { status: "assigned", employee_id: e.id });
  });

  /* ---------- helpdesk ---------- */
  const tickets: [number, string, string, RowOf<"helpdesk_tickets">["priority"], RowOf<"helpdesk_tickets">["status"], string][] = [
    [7, "payroll", "Piece-rate count for last month looks short", "high", "in_progress", "My production count for last month shows 40 pcs less than my register."],
    [14, "documents", "Need salary certificate for bank loan", "medium", "open", "Please issue a salary certificate for the last 6 months."],
    [29, "attendance", "Missed punch on Monday", "low", "resolved", "Biometric did not record my check-out on Monday."],
    [33, "leave", "Leave balance not updated", "medium", "closed", "My CL balance still shows the old value after leave was cancelled."],
    [21, "benefits", "ESI card not received", "medium", "open", "I joined last year but have not received my ESI e-pehchan card."],
  ];
  tickets.forEach(([i, category, subject, priority, status, description], k) => {
    const e = emps[i];
    const created = ts(addDays(today, -between(1, 20)), 10);
    const t = push("helpdesk_tickets", {
      ...base(created),
      employee_id: e.id,
      ticket_no: "HD-" + String(k + 1).padStart(5, "0"),
      category,
      subject,
      description,
      priority,
      status,
      assigned_to: hr,
      resolution: status === "resolved" || status === "closed" ? "Corrected in the system. Please verify." : null,
      resolved_at: status === "resolved" || status === "closed" ? ts(addDays(today, -1), 15) : null,
      comments:
        status === "open"
          ? []
          : [{ by: hr ?? "", by_name: hrUserName, at: ts(addDays(today, -1), 12), text: status === "in_progress" ? "Checking with the line supervisor, will update by tomorrow." : "Fixed. Closing this ticket." }],
    });
    log("helpdesk_tickets", "create", t, created, userIdByEmp.get(e.id) ?? null, e.full_name);
  });

  /* ---------- performance ---------- */
  const fyStartYear = Number(today.slice(5, 7)) >= 4 ? year : year - 1;
  const cycle = `FY ${fyStartYear}-${String(fyStartYear + 1).slice(2)} H1`;
  [6, 7, 8, 9, 12, 25, 26, 27, 2, 4].forEach((i, k) => {
    const e = emps[i];
    const status: RowOf<"performance">["status"] = k < 5 ? "completed" : k < 8 ? "manager_review" : "self_review";
    const goals = [
      { title: "Productivity / output targets", weight: 40, self_rating: between(3, 5), manager_rating: status === "completed" ? between(3, 5) : null, comment: null },
      { title: "Quality & rework rate", weight: 30, self_rating: between(3, 5), manager_rating: status === "completed" ? between(2, 5) : null, comment: null },
      { title: "Discipline & attendance", weight: 30, self_rating: status === "self_review" ? null : between(3, 5), manager_rating: status === "completed" ? between(3, 5) : null, comment: null },
    ];
    const weighted = (key: "self_rating" | "manager_rating") => (goals.every((g) => g[key] != null) ? Math.round((goals.reduce((a, g) => a + (g[key] as number) * g.weight, 0) / 100) * 10) / 10 : null);
    const p = push("performance", {
      ...base(ts(`${fyStartYear}-10-05`, 10)),
      employee_id: e.id,
      reviewer_id: e.reporting_manager_id,
      cycle,
      period_start: `${fyStartYear}-04-01`,
      period_end: `${fyStartYear}-09-30`,
      goals,
      self_rating: weighted("self_rating"),
      manager_rating: weighted("manager_rating"),
      final_rating: status === "completed" ? weighted("manager_rating") : null,
      strengths: status === "completed" ? "Consistent output, dependable on urgent orders." : null,
      improvements: status === "completed" ? "Reduce rework on collar attachment." : null,
      comments: null,
      status,
      completed_at: status === "completed" ? ts(`${fyStartYear}-10-25`, 16) : null,
    });
    if (status === "completed") log("performance", "update", p, p.completed_at!, hr, hrUserName, { status: "manager_review" }, { status: "completed", final_rating: p.final_rating });
  });

  /* ---------- exit requests ---------- */
  const checklist = (done: boolean) => EXIT_CHECKLIST.map((c) => ({ ...c, done, by: done ? hrUserName : null, at: done ? ts(resignedLwd, 15) : null, note: null }));
  const exitDone = push("exit_requests", {
    ...base(ts(addDays(resignedLwd, -30), 10)),
    employee_id: resigned.id,
    exit_type: "resignation",
    resignation_date: addDays(resignedLwd, -30),
    reason: "Relocating to hometown",
    notice_period_days: 30,
    requested_last_day: resignedLwd,
    last_working_day: resignedLwd,
    status: "completed",
    manager_approved_by: emps[6].id,
    manager_approved_at: ts(addDays(resignedLwd, -29), 12),
    hr_approved_by: hr,
    hr_approved_at: ts(addDays(resignedLwd, -28), 12),
    checklist: checklist(true),
    settlement: { pending_salary: 5300, leave_encashment: 1150, gratuity: 0, bonus: 0, other_earnings: 0, notice_recovery: 0, other_deductions: 0, net_payable: 6450 },
    exit_interview: "Good work environment; leaving for family reasons.",
    completed_at: ts(addDays(resignedLwd, 5), 15),
    remarks: null,
  });
  log("exit_requests", "update", exitDone, exitDone.completed_at!, hr, hrUserName, { status: "settlement" }, { status: "completed" });
  const noticeLwd = addDays(today, 18);
  push("exit_requests", {
    ...base(ts(addDays(noticeLwd, -30), 10)),
    employee_id: onNotice.id,
    exit_type: "resignation",
    resignation_date: addDays(noticeLwd, -30),
    reason: "Higher studies",
    notice_period_days: 30,
    requested_last_day: noticeLwd,
    last_working_day: noticeLwd,
    status: "notice_period",
    manager_approved_by: emps[3].id,
    manager_approved_at: ts(addDays(noticeLwd, -29), 12),
    hr_approved_by: hr,
    hr_approved_at: ts(addDays(noticeLwd, -28), 12),
    checklist: EXIT_CHECKLIST.map((c, k) => ({ ...c, done: k === 0, by: k === 0 ? hrUserName : null, at: k === 0 ? ts(addDays(today, -2), 15) : null, note: null })),
    settlement: null,
    exit_interview: null,
    completed_at: null,
    remarks: null,
  });

  /* ---------- announcements ---------- */
  const ann: [string, string, RowOf<"announcements">["priority"], boolean, number][] = [
    ["Year-end production schedule", "All lines will run an extra hour from Monday to close export orders before the holidays. Overtime will be paid as per policy.", "important", true, -2],
    ["Christmas holiday", "The factory and office remain closed on 25 December. Wishing everyone a joyful Christmas!", "normal", false, -1],
    ["New ESI dispensary tie-up", "Employees covered under ESI can now use the Partapur ESI dispensary. Carry your e-pehchan card.", "normal", false, -9],
    ["Fire safety drill", "Mandatory fire safety drill for all departments on Friday at 4:00 PM. Assemble at the main gate.", "urgent", false, -5],
  ];
  for (const [title, body, priority, pinned, d] of ann)
    push("announcements", { ...base(ts(addDays(today, d), 9)), title, body, priority, department_id: null, is_pinned: pinned, published_at: ts(addDays(today, d), 9), expires_at: null, created_by: hr });

  /* ---------- notifications ---------- */
  const notify = (userId: string | null | undefined, title: string, message: string, type: RowOf<"notifications">["type"], link: string, hoursAgo: number, read = false) => {
    if (!userId) return;
    const at = new Date(Date.now() - hoursAgo * 3600_000).toISOString();
    push("notifications", { ...base(at), user_id: userId, title, message, type, link, is_read: read });
  };
  for (const u of db.users) {
    if (u.email === "hr@klm.demo" || u.email === "admin@klm.demo" || u.email === "director@klm.demo") {
      notify(u.id, "2 leave requests awaiting HR approval", `${emps[19].full_name} and ${emps[25].full_name} were approved by their managers.`, "warning", "/leave", 3);
      notify(u.id, "New employee onboarded", `${emps[35].full_name} (${emps[35].employee_code}) joined Garments.`, "success", `/employees/${emps[35].id}`, 30);
      notify(u.id, "Payroll approved", `Payroll for ${lastMonth.slice(0, 7)} was approved by Amit Verma.`, "info", "/payroll", 72, true);
    }
  }
  notify(userIdByEmp.get(emps[6].id), "Leave request from Ritu Devi", "2 days casual leave – Sister's wedding", "warning", "/leave", 5);
  notify(userIdByEmp.get(emps[7].id), "Your payslip is ready", `Payslip for ${lastMonth.slice(0, 7)} has been published.`, "success", "/me/payslips", 70);
  notify(userIdByEmp.get(emps[7].id), "New task assigned", "Complete 120 pcs of style KL-2214", "info", "/tasks", 26);
  notify(userIdByEmp.get(emps[3].id), `Payroll for ${thisMonth.slice(0, 7)} is due`, "Lock attendance at month end and process payroll.", "info", "/payroll", 8);

  // Keep the audit log chronological.
  db.audit_logs.sort((a, b) => a.created_at.localeCompare(b.created_at));
  void toISODate;
  return db;
}
