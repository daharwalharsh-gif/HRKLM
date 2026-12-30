import { KLM_BONUS_RULES } from "./bonus";
import { KLM_SHEET_RULES } from "./salary-sheet";
import type {
  BonusRules,
  SalarySheetRules,
  CompanySettings,
  DocumentCategory,
  LeavePolicy,
  ModuleKey,
  PermissionAction,
  RoleKey,
  RoleScope,
  TableName,
  WorkflowKey,
  WorkflowSettings,
} from "@/data/types";

export const APP_NAME = "KLM HRMS";

export interface Option<V extends string = string> {
  value: V;
  label: string;
}

const opts = <V extends string>(pairs: [V, string][]): Option<V>[] => pairs.map(([value, label]) => ({ value, label }));

/** Lookup helper: value -> label for any option list. */
export function labelOf(list: Option[], value: string | null | undefined): string {
  if (!value) return "—";
  return list.find((o) => o.value === value)?.label ?? value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ------------------------------------------------------------------ */
/* Modules & permissions                                               */
/* ------------------------------------------------------------------ */

export const MODULES: { key: ModuleKey; label: string; description: string }[] = [
  { key: "dashboard", label: "Dashboard", description: "Company-wide KPIs and analytics" },
  { key: "employees", label: "Employee Management", description: "Employee master, onboarding and profiles" },
  { key: "attendance", label: "Attendance", description: "Check-in/out, daily register, monthly summary" },
  { key: "leave", label: "Leave", description: "Leave requests, approvals and balances" },
  { key: "shifts", label: "Shifts", description: "Shift timings and assignment" },
  { key: "payroll", label: "Payroll & Salary", description: "Salary structures, payroll runs, payslips (sensitive)" },
  { key: "performance", label: "Performance", description: "Reviews, goals and ratings" },
  { key: "tasks", label: "Tasks", description: "Task assignment and tracking" },
  { key: "documents", label: "Documents", description: "Employee documents and verification" },
  { key: "expenses", label: "Expenses", description: "Expense claims and reimbursements" },
  { key: "assets", label: "Assets", description: "Company assets and custody" },
  { key: "helpdesk", label: "HR Helpdesk", description: "Employee tickets and queries" },
  { key: "exit", label: "Exit Management", description: "Resignations, clearance and F&F settlement" },
  { key: "reports", label: "Reports & Analytics", description: "Reports and exports" },
  { key: "workflows", label: "Workflow Automation", description: "Automated HR workflows" },
  { key: "users", label: "Users & Roles", description: "Logins, roles and permissions" },
  { key: "settings", label: "Company Settings", description: "Organisation masters and policies" },
  { key: "audit", label: "Audit Logs", description: "Complete activity trail" },
];

export const ACTIONS: PermissionAction[] = ["view", "add", "edit", "delete", "approve", "export"];

export const ROLE_SCOPES: Option<RoleScope>[] = opts([
  ["company", "Entire company"],
  ["department", "Own department"],
  ["team", "Direct reports"],
  ["self", "Self only"],
]);

type Matrix = Partial<Record<ModuleKey, PermissionAction[] | "all">>;

export interface RoleTemplate {
  key: RoleKey;
  name: string;
  description: string;
  scope: RoleScope;
  matrix: Matrix | "all";
}

const ALL = "all" as const;

export const ROLE_TEMPLATES: RoleTemplate[] = [
  { key: "super_admin", name: "Super Admin", description: "Unrestricted access to every module and setting.", scope: "company", matrix: ALL },
  { key: "company_admin", name: "Company Admin", description: "Full administration of the company.", scope: "company", matrix: ALL },
  {
    key: "hr_admin",
    name: "HR Admin",
    description: "Owns the employee lifecycle, onboarding, payroll inputs and HR policies.",
    scope: "company",
    matrix: {
      dashboard: ALL, employees: ALL, attendance: ALL, leave: ALL, shifts: ALL, payroll: ALL, performance: ALL,
      tasks: ALL, documents: ALL, expenses: ALL, assets: ALL, helpdesk: ALL, exit: ALL, reports: ALL,
      workflows: ALL, users: ALL, settings: ALL, audit: ["view", "export"],
    },
  },
  {
    key: "hr_executive",
    name: "HR Executive",
    description: "Day-to-day HR operations without salary access.",
    scope: "company",
    matrix: {
      dashboard: ["view"], employees: ["view", "add", "edit", "export"], attendance: ["view", "add", "edit", "export"],
      leave: ["view", "add", "edit", "approve", "export"], shifts: ["view", "add", "edit"], performance: ["view", "add", "edit"],
      tasks: ["view", "add", "edit"], documents: ["view", "add", "edit", "export"], expenses: ["view"], assets: ["view", "add", "edit"],
      helpdesk: ["view", "add", "edit", "approve"], exit: ["view", "add", "edit"], reports: ["view", "export"],
    },
  },
  {
    key: "payroll_manager",
    name: "Payroll Manager",
    description: "Runs payroll, manages salary structures and statutory deductions.",
    scope: "company",
    matrix: {
      dashboard: ["view"], employees: ["view", "export"], attendance: ["view", "edit", "approve", "export"], leave: ["view"],
      payroll: ALL, expenses: ["view", "approve", "export"], exit: ["view", "edit", "approve"], reports: ["view", "export"],
      documents: ["view"],
    },
  },
  {
    key: "finance_executive",
    name: "Finance Executive",
    description: "Expense reimbursements, finance clearance and payroll payouts.",
    scope: "company",
    matrix: {
      dashboard: ["view"], employees: ["view"], payroll: ["view", "export"], expenses: ALL, assets: ["view", "export"],
      exit: ["view", "edit", "approve"], reports: ["view", "export"],
    },
  },
  {
    key: "department_manager",
    name: "Department Manager",
    description: "Manages employees of their department: approvals, tasks, reviews.",
    scope: "department",
    matrix: {
      dashboard: ["view"], employees: ["view"], attendance: ["view", "approve"], leave: ["view", "approve"],
      performance: ["view", "add", "edit", "approve"], tasks: ALL, expenses: ["view", "approve"], exit: ["view", "approve"],
      documents: ["view"], reports: ["view"], assets: ["view"],
    },
  },
  {
    key: "team_leader",
    name: "Team Leader",
    description: "Leads direct reports: first-level approvals and task assignment.",
    scope: "team",
    matrix: {
      dashboard: ["view"], employees: ["view"], attendance: ["view"], leave: ["view", "approve"],
      performance: ["view", "add", "edit"], tasks: ["view", "add", "edit"], expenses: ["view", "approve"],
    },
  },
  {
    key: "employee",
    name: "Employee",
    description: "Self-service portal: profile, attendance, leave, payslips, tasks, expenses and tickets.",
    scope: "self",
    matrix: {},
  },
];

export function expandMatrix(matrix: Matrix | "all", module: ModuleKey): Record<PermissionAction, boolean> {
  const acts = matrix === "all" ? "all" : matrix[module];
  const has = (a: PermissionAction) => acts === "all" || (Array.isArray(acts) && acts.includes(a));
  return { view: has("view"), add: has("add"), edit: has("edit"), delete: has("delete"), approve: has("approve"), export: has("export") };
}

/**
 * Which permission module governs each employee-linked table.
 * Used by row-level security (SQL) and by the local-mode RLS emulation.
 */
export const TABLE_MODULE: Partial<Record<TableName, ModuleKey>> = {
  employees: "employees",
  employee_financials: "payroll",
  salary_structures: "payroll",
  attendance: "attendance",
  leave_balances: "leave",
  leave_requests: "leave",
  leave_register: "leave",
  payslips: "payroll",
  documents: "documents",
  performance: "performance",
  tasks: "tasks",
  expenses: "expenses",
  assets: "assets",
  helpdesk_tickets: "helpdesk",
  exit_requests: "exit",
};

/* ------------------------------------------------------------------ */
/* Enumerations                                                        */
/* ------------------------------------------------------------------ */

export const GENDERS = opts([["male", "Male"], ["female", "Female"], ["other", "Other"]]);
export const MARITAL_STATUSES = opts([
  ["single", "Single"], ["married", "Married"], ["divorced", "Divorced"], ["widowed", "Widowed"], ["not_disclosed", "Not disclosed"],
]);
export const BLOOD_GROUPS = opts([
  ["A+", "A+"], ["A-", "A-"], ["B+", "B+"], ["B-", "B-"], ["AB+", "AB+"], ["AB-", "AB-"], ["O+", "O+"], ["O-", "O-"],
]);
export const EMPLOYMENT_TYPES = opts([
  ["full_time", "Full-time"], ["part_time", "Part-time"], ["contract", "Contract"], ["intern", "Intern"], ["trainee", "Trainee"], ["consultant", "Consultant"],
]);
export const WORK_MODES = opts([["office", "Work from office"], ["remote", "Remote"], ["hybrid", "Hybrid"], ["field", "Field"]]);
export const EMPLOYEE_STATUSES = opts([
  ["active", "Active"], ["probation", "Probation"], ["on_notice", "On notice"], ["inactive", "Inactive"], ["resigned", "Resigned"], ["terminated", "Terminated"], ["absconding", "Absconding"],
]);
/** Statuses that count as "currently employed". */
export const ACTIVE_STATUSES = ["active", "probation", "on_notice"] as const;
export const EMPLOYEE_CATEGORIES = opts([
  ["staff", "Staff"], ["worker", "Worker"], ["management", "Management"], ["supervisor", "Supervisor"], ["support", "Support"],
]);
export const SALARY_TYPES = opts([["monthly", "Monthly salary"], ["piece_rate", "Piece rate (PCS)"], ["daily", "Daily wage"]]);
export const SKILL_LEVELS = opts([["highly_skilled", "Highly skilled"], ["skilled", "Skilled"], ["semi_skilled", "Semi-skilled"], ["unskilled", "Unskilled"]]);
export const PAYMENT_MODES = opts([["bank_transfer", "Bank transfer"], ["cash", "Cash"], ["cheque", "Cheque"], ["upi", "UPI"]]);

export const DOCUMENT_CATEGORIES: Option<DocumentCategory>[] = opts([
  ["aadhaar", "Aadhaar Card"], ["pan", "PAN Card"], ["photo", "Photograph"], ["education", "Educational Certificate"],
  ["experience", "Previous Experience Letter"], ["address_proof", "Address Proof"], ["bank_proof", "Bank Proof"],
  ["offer_letter", "Offer Letter"], ["appointment_letter", "Appointment Letter"], ["other", "Other Document"],
]);

export const ATTENDANCE_STATUSES = opts([
  ["present", "Present"], ["absent", "Absent"], ["half_day", "Half day"], ["on_leave", "On leave"], ["holiday", "Holiday"], ["week_off", "Week off"],
]);
export const ATTENDANCE_CODES: Record<string, string> = {
  present: "P", absent: "A", half_day: "HD", on_leave: "L", holiday: "H", week_off: "WO",
};

export const LEAVE_STATUSES = opts([
  ["pending", "Pending manager"], ["manager_approved", "Pending HR"], ["approved", "Approved"], ["rejected", "Rejected"], ["cancelled", "Cancelled"],
]);
export const HOLIDAY_TYPES = opts([["national", "National"], ["festival", "Festival"], ["optional", "Optional"], ["company", "Company"]]);
export const PAYROLL_STATUSES = opts([["draft", "Draft"], ["processed", "Processed"], ["approved", "Approved"], ["paid", "Paid"]]);
export const PRIORITIES = opts([["low", "Low"], ["medium", "Medium"], ["high", "High"], ["urgent", "Urgent"]]);
export const TASK_STATUSES = opts([["todo", "To do"], ["in_progress", "In progress"], ["review", "In review"], ["done", "Done"], ["cancelled", "Cancelled"]]);
export const PERFORMANCE_STATUSES = opts([["draft", "Draft"], ["self_review", "Self review"], ["manager_review", "Manager review"], ["completed", "Completed"]]);
export const EXPENSE_STATUSES = opts([["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["reimbursed", "Reimbursed"]]);
export const EXPENSE_CATEGORIES = opts([
  ["travel", "Travel"], ["food", "Food & meals"], ["accommodation", "Accommodation"], ["fuel", "Fuel & conveyance"], ["office_supplies", "Office supplies"],
  ["client", "Client entertainment"], ["medical", "Medical"], ["communication", "Phone & internet"], ["other", "Other"],
]);
export const ASSET_CATEGORIES = opts([
  ["laptop", "Laptop"], ["desktop", "Desktop"], ["mobile", "Mobile phone"], ["sim", "SIM card"], ["id_card", "ID / Access card"], ["vehicle", "Vehicle"],
  ["machine", "Machine / Equipment"], ["tools", "Tools"], ["furniture", "Furniture"], ["uniform", "Uniform"], ["other", "Other"],
]);
export const ASSET_STATUSES = opts([["available", "Available"], ["assigned", "Assigned"], ["under_repair", "Under repair"], ["retired", "Retired"], ["lost", "Lost"]]);
export const ASSET_CONDITIONS = opts([["new", "New"], ["good", "Good"], ["fair", "Fair"], ["damaged", "Damaged"]]);
export const TICKET_CATEGORIES = opts([
  ["payroll", "Payroll & salary"], ["leave", "Leave"], ["attendance", "Attendance"], ["documents", "Documents & letters"], ["it", "IT support"],
  ["policy", "Policy query"], ["grievance", "Grievance"], ["benefits", "Benefits"], ["other", "Other"],
]);
export const TICKET_STATUSES = opts([["open", "Open"], ["in_progress", "In progress"], ["resolved", "Resolved"], ["closed", "Closed"]]);
export const EXIT_TYPES = opts([
  ["resignation", "Resignation"], ["termination", "Termination"], ["retirement", "Retirement"], ["absconding", "Absconding"], ["contract_end", "Contract end"],
]);
export const EXIT_STATUSES = opts([
  ["submitted", "Submitted"], ["manager_approved", "Manager approved"], ["hr_approved", "HR approved"], ["notice_period", "Notice period"],
  ["clearance", "Clearance"], ["settlement", "F&F settlement"], ["completed", "Completed"], ["rejected", "Rejected"], ["withdrawn", "Withdrawn"], ["cancelled", "Cancelled"],
]);
export const ANNOUNCEMENT_PRIORITIES = opts([["normal", "Normal"], ["important", "Important"], ["urgent", "Urgent"]]);

export const EXIT_CHECKLIST: { key: string; label: string }[] = [
  { key: "handover", label: "Work handover completed" },
  { key: "assets", label: "Asset clearance (all company assets returned)" },
  { key: "it_access", label: "IT access & email revoked" },
  { key: "documents", label: "Experience / relieving letter prepared" },
  { key: "finance", label: "Finance clearance (advances, expenses settled)" },
];

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/* ------------------------------------------------------------------ */
/* Defaults used when a company is bootstrapped                        */
/* ------------------------------------------------------------------ */

export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  weekly_offs: [0],
  financial_year_start_month: 4,
  attendance: { grace_minutes: 15, half_day_hours: 4, full_day_hours: 8, allow_web_checkin: true, unmarked_as: "absent", late_marks_per_half_day: 0 },
  payroll: {
    proration: "calendar_days",
    pf_enabled: true,
    pf_employee_rate: 12,
    pf_employer_rate: 12,
    pf_wage_ceiling: 15000,
    esi_enabled: true,
    esi_employee_rate: 0.75,
    esi_employer_rate: 3.25,
    esi_wage_ceiling: 21000,
    pt_enabled: false,
    pt_amount: 200,
    pt_threshold: 15000,
    pay_day: 7,
  },
  leave_policy: { el_days_per_earned: 20, el_min_days: 20, el_hold_limit: 30, el_encash_divisor: 26, cl_per_year: 7 },
};

export const DEFAULT_LEAVE_POLICY: LeavePolicy = { el_days_per_earned: 20, el_min_days: 20, el_hold_limit: 30, el_encash_divisor: 26, cl_per_year: 7 };

/** Payroll engine: the company salary sheet unless "standard" is chosen. */
export function payrollMethod(settings: Partial<CompanySettings> | null | undefined): "sheet" | "standard" {
  return settings?.payroll?.method ?? "sheet";
}

/** Salary sheet rules with the sheet defaults for anything not configured. */
export function sheetRules(settings: Partial<CompanySettings> | null | undefined): SalarySheetRules {
  return { ...KLM_SHEET_RULES, ...(settings?.payroll?.sheet ?? {}) };
}

/** Bonus rules with the bonus-sheet defaults for anything not configured. */
export function bonusRules(settings: Partial<CompanySettings> | null | undefined): BonusRules {
  const b = settings?.bonus ?? {};
  return {
    ...KLM_BONUS_RULES,
    ...b,
    first_rates: { ...KLM_BONUS_RULES.first_rates, ...(b.first_rates ?? {}) },
    revised_rates: { ...KLM_BONUS_RULES.revised_rates, ...(b.revised_rates ?? {}) },
    divisors: { ...KLM_BONUS_RULES.divisors, ...(b.divisors ?? {}) },
  };
}

/** The company's EL policy, with defaults for anything not configured. */
export function leavePolicy(settings: Partial<CompanySettings> | null | undefined): LeavePolicy {
  return { ...DEFAULT_LEAVE_POLICY, ...(settings?.leave_policy ?? {}) };
}

/** Leave-type codes the EL register drives. */
export const EL_CODE = "EL";
export const CL_CODE = "CL";

export interface WorkflowDefinition {
  key: WorkflowKey;
  name: string;
  description: string;
  steps: string[];
  settings: WorkflowSettings;
  settingLabels: Record<string, string>;
}

export const WORKFLOW_DEFINITIONS: WorkflowDefinition[] = [
  {
    key: "employee_creation",
    name: "Employee Creation",
    description: "Direct onboarding: HR adds the employee and the system wires them into every module.",
    steps: ["HR Admin", "Add Employee", "Enter Details", "Upload Documents", "Save Employee", "Generate Employee ID", "Create Profile", "Assign Login", "Employee Activated"],
    settings: { auto_create_login: true, init_leave_balances: true, notify_manager: true, notify_hr: true, default_password: "Welcome@123" },
    settingLabels: {
      auto_create_login: "Create a login account for every new employee by default",
      init_leave_balances: "Allocate pro-rated leave balances on joining",
      notify_manager: "Notify the reporting manager",
      notify_hr: "Notify HR admins",
      default_password: "Default first-login password",
    },
  },
  {
    key: "attendance",
    name: "Attendance",
    description: "Web check-in/out feeds working hours, monthly summaries and payroll.",
    steps: ["Employee Login", "Check In", "Check Out", "Working Hours Calculation", "Attendance Record", "Monthly Summary", "Payroll Integration"],
    settings: { allow_web_checkin: true, mark_late: true, auto_half_day: true },
    settingLabels: {
      allow_web_checkin: "Allow employees to check in / out from the portal",
      mark_late: "Flag late arrivals after the shift grace period",
      auto_half_day: "Auto-mark half day when hours are below the full-day threshold",
    },
  },
  {
    key: "leave",
    name: "Leave",
    description: "Two-level approval with automatic balance and attendance updates.",
    steps: ["Employee", "Apply Leave", "Manager Approval", "HR Notification", "Leave Balance Update", "Attendance Calendar Update"],
    settings: { require_manager_approval: true, require_hr_approval: true, notify_hr: true, update_attendance: true },
    settingLabels: {
      require_manager_approval: "Require reporting-manager approval",
      require_hr_approval: "Require final HR approval",
      notify_hr: "Notify HR on every leave application",
      update_attendance: "Mark approved leave on the attendance calendar",
    },
  },
  {
    key: "payroll",
    name: "Payroll",
    description: "Locked attendance drives payable days, earnings, deductions and payslips.",
    steps: ["Attendance Lock", "Fetch Employee Salary", "Calculate Payable Days", "Calculate Allowances", "Calculate Deductions", "Payroll Approval", "Generate Payslip"],
    settings: { require_attendance_lock: true, include_reimbursements: true, notify_employees: true },
    settingLabels: {
      require_attendance_lock: "Lock attendance before payroll can be processed",
      include_reimbursements: "Pay approved expense claims through payroll",
      notify_employees: "Notify employees when payslips are published",
    },
  },
  {
    key: "exit",
    name: "Exit",
    description: "Resignation to deactivation with clearances and full & final settlement.",
    steps: ["Resignation", "Manager Approval", "HR Approval", "Notice Period", "Handover", "Asset Clearance", "Finance Clearance", "Full & Final Settlement", "Employee Deactivation"],
    settings: { require_manager_approval: true, default_notice_days: 30, auto_deactivate_login: true },
    settingLabels: {
      require_manager_approval: "Require reporting-manager approval",
      default_notice_days: "Default notice period (days)",
      auto_deactivate_login: "Deactivate login automatically on completion",
    },
  },
];

export const DEFAULT_LEAVE_TYPES = [
  { name: "Casual Leave", code: "CL", annual_quota: 7, is_paid: true, carry_forward: false, max_carry_forward: 0, applicable_gender: "all", color: "#2563eb" },
  { name: "Sick Leave", code: "SL", annual_quota: 7, is_paid: true, carry_forward: false, max_carry_forward: 0, applicable_gender: "all", color: "#16a34a" },
  { name: "Earned Leave", code: "EL", annual_quota: 15, is_paid: true, carry_forward: true, max_carry_forward: 30, applicable_gender: "all", color: "#7c3aed" },
  { name: "Maternity Leave", code: "ML", annual_quota: 182, is_paid: true, carry_forward: false, max_carry_forward: 0, applicable_gender: "female", color: "#db2777" },
  { name: "Leave Without Pay", code: "LWP", annual_quota: 0, is_paid: false, carry_forward: false, max_carry_forward: 0, applicable_gender: "all", color: "#64748b" },
] as const;

export const DEFAULT_SALARY_COMPONENTS = [
  { name: "Basic + VDA", code: "BASIC", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: true, taxable: true },
  { name: "House Rent Allowance", code: "HRA", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: true, taxable: true },
  { name: "Conveyance Allowance", code: "CONV", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: true, taxable: true },
  { name: "Special Allowance", code: "SPECIAL", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: true, taxable: true },
  { name: "Other Allowances", code: "OTHER", type: "earning", calculation: "fixed", value: 0, is_statutory: false, is_system: true, taxable: true },
  { name: "Provident Fund (Employee)", code: "PF", type: "deduction", calculation: "percent_of_basic", value: 12, is_statutory: true, is_system: true, taxable: false },
  { name: "ESI (Employee)", code: "ESI", type: "deduction", calculation: "percent_of_gross", value: 0.75, is_statutory: true, is_system: true, taxable: false },
  { name: "Professional Tax", code: "PT", type: "deduction", calculation: "fixed", value: 200, is_statutory: true, is_system: true, taxable: false },
  { name: "TDS", code: "TDS", type: "deduction", calculation: "fixed", value: 0, is_statutory: true, is_system: true, taxable: false },
] as const;
