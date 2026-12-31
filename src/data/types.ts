/**
 * Domain model for the HRMS. These interfaces mirror the PostgreSQL schema in
 * supabase/migrations exactly (column names are snake_case on purpose).
 *
 * Every employee-related table carries `employee_id` -> employees.id, and every
 * company-owned table carries `company_id` -> companies.id (multi-tenant isolation).
 */

export type UUID = string;
/** YYYY-MM-DD */
export type ISODate = string;
/** ISO-8601 timestamp */
export type ISODateTime = string;

interface Row {
  id: UUID;
  created_at: ISODateTime;
  updated_at?: ISODateTime | null;
}
interface CompanyRow extends Row {
  company_id: UUID;
}
interface EmployeeRow extends CompanyRow {
  employee_id: UUID;
}

/* ------------------------------------------------------------------ */
/* Organisation                                                        */
/* ------------------------------------------------------------------ */

export interface CompanySettings {
  weekly_offs: number[]; // 0 = Sunday … 6 = Saturday
  financial_year_start_month: number; // 1-12 (4 = April)
  attendance: {
    grace_minutes: number;
    half_day_hours: number;
    full_day_hours: number;
    allow_web_checkin: boolean;
    /** How payroll treats past working days with no attendance record. */
    unmarked_as: "absent" | "present";
    /** Every N late marks in a month cut ½ day of pay (4 → 4 late = ½ day, 8 = 1 day …); 0 or missing: off. */
    late_marks_per_half_day?: number;
    /** Designations whose people get no extra working (time after the shift ends), e.g. Karigar. */
    no_extra_work_designations?: string[];
    /** Extra working shorter than this on a day is not counted (0 or missing: every minute counts). */
    extra_work_min_minutes?: number;
  };
  payroll: {
    proration: "calendar_days" | "fixed_26" | "fixed_30";
    pf_enabled: boolean;
    pf_employee_rate: number; // %
    pf_employer_rate: number; // %
    pf_wage_ceiling: number; // ₹ per month
    esi_enabled: boolean;
    esi_employee_rate: number; // %
    esi_employer_rate: number; // %
    esi_wage_ceiling: number; // gross ₹ per month
    pt_enabled: boolean;
    pt_amount: number; // flat ₹ per month
    pt_threshold: number; // gross above which PT applies
    pay_day: number;
    /** "sheet" (default): the company salary sheet rules; "standard": the generic breakup engine. Read via payrollMethod(). */
    method?: "sheet" | "standard";
    /** Salary sheet rules; missing values use the sheet defaults (read via sheetRules()). */
    sheet?: Partial<SalarySheetRules>;
  };
  /** Earned-leave register rules (EL Register / EL Encashment). Older companies may lack it: read via leavePolicy(). */
  leave_policy?: LeavePolicy;
  /** Statutory bonus rules (read via bonusRules()). */
  bonus?: Partial<BonusRules>;
}

/** Rules of the company salary sheet (SALARY_NOVEMBER-26). */
export interface SalarySheetRules {
  /** "working_days" = days in the month minus weekly offs (Nov 2026: 25); or a fixed number of days. */
  divisor: "working_days" | number;
  /** Departments whose earned pay is rounded to the nearest rupee; all others are rounded up. */
  nearest_rounding_departments: string[];
  pf_rate: number;
  pf_wage_cap: number;
  /** PF only for a 12-digit UAN ("EXMP." = exempt). */
  pf_needs_uan: boolean;
  /** ESI % of earned Basic + VDA. */
  esi_rate: number;
  /** No ESI when earned Basic + VDA is above this. */
  esi_wage_limit: number;
  employer_pf_rate: number;
  employer_esi_rate: number;
}

export type BonusClass = "skilled" | "semi_skilled" | "unskilled";

/** Rules of the statutory bonus sheet. */
export interface BonusRules {
  percent: number;
  /** Month (1-12) from which the revised wage applies; earlier months of the year use the first wage. */
  revised_from_month: number;
  first_rates: Record<BonusClass, number>;
  revised_rates: Record<BonusClass, number>;
  /** Divisor overrides by "YYYY-MM"; otherwise days in the month minus weekly offs. */
  divisors: Record<string, number>;
}

/** Rules of the company's earned-leave (EL) register. Defaults mirror the leave sheet. */
export interface LeavePolicy {
  /** Worked days needed to earn one EL day (TWD / this, rounded half away from zero). */
  el_days_per_earned: number;
  /** Below this many worked days in the year, no EL is earned. */
  el_min_days: number;
  /** EL above this is paid out by encashment; the hold carries forward. */
  el_hold_limit: number;
  /** Encashment amount = monthly gross × excess days / this divisor. */
  el_encash_divisor: number;
  /** Casual leave quota per calendar year. */
  cl_per_year: number;
}

export interface Company extends Row {
  name: string;
  legal_name: string | null;
  logo_url: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  pincode: string | null;
  gstin: string | null;
  pan: string | null;
  tan: string | null;
  currency: string;
  timezone: string;
  employee_code_prefix: string;
  employee_code_padding: number;
  next_employee_number: number;
  settings: CompanySettings;
}

export interface Branch extends CompanyRow {
  name: string;
  code: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  is_head_office: boolean;
  is_active: boolean;
}

export interface Department extends CompanyRow {
  name: string;
  code: string | null;
  description: string | null;
  head_employee_id: UUID | null;
  is_active: boolean;
}

export interface Designation extends CompanyRow {
  name: string;
  level: number | null;
  department_id: UUID | null;
  description: string | null;
  is_active: boolean;
}

export interface Shift extends CompanyRow {
  name: string;
  code: string | null;
  start_time: string; // HH:mm
  end_time: string; // HH:mm
  break_minutes: number;
  grace_minutes: number;
  half_day_hours: number;
  full_day_hours: number;
  is_night_shift: boolean;
  weekly_offs: number[] | null; // overrides company weekly offs when set
  /** Half day when the punch-in falls between these times (HH:mm); null = not used. */
  half_day_in_from?: string | null;
  half_day_in_to?: string | null;
  /** Half day when the punch-out falls between these times (HH:mm); null = not used. */
  half_day_out_from?: string | null;
  half_day_out_to?: string | null;
  color: string | null;
  is_active: boolean;
}

/* ------------------------------------------------------------------ */
/* Access control                                                      */
/* ------------------------------------------------------------------ */

export type RoleKey =
  | "super_admin"
  | "company_admin"
  | "hr_admin"
  | "hr_executive"
  | "payroll_manager"
  | "finance_executive"
  | "department_manager"
  | "team_leader"
  | "employee";

/** How far a role's permissions reach across employees. */
export type RoleScope = "company" | "department" | "team" | "self";

export interface Role extends CompanyRow {
  key: string; // RoleKey for system roles, slug for custom roles
  name: string;
  description: string | null;
  scope: RoleScope;
  is_system: boolean;
}

export type ModuleKey =
  | "dashboard"
  | "employees"
  | "attendance"
  | "leave"
  | "shifts"
  | "payroll"
  | "performance"
  | "tasks"
  | "documents"
  | "expenses"
  | "assets"
  | "helpdesk"
  | "exit"
  | "reports"
  | "workflows"
  | "users"
  | "settings"
  | "audit";

export type PermissionAction = "view" | "add" | "edit" | "delete" | "approve" | "export";

export interface Permission extends CompanyRow {
  role_id: UUID;
  module: ModuleKey;
  can_view: boolean;
  can_add: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_approve: boolean;
  can_export: boolean;
}

/** Application user. `id` equals auth.users.id in Supabase. */
export interface AppUser extends CompanyRow {
  email: string;
  full_name: string;
  role_id: UUID;
  employee_id: UUID | null;
  avatar_url: string | null;
  is_active: boolean;
  last_login_at: ISODateTime | null;
}

/* ------------------------------------------------------------------ */
/* Employee master                                                     */
/* ------------------------------------------------------------------ */

export type Gender = "male" | "female" | "other";
export type MaritalStatus = "single" | "married" | "divorced" | "widowed" | "not_disclosed";
export type EmploymentType = "full_time" | "part_time" | "contract" | "intern" | "trainee" | "consultant";
export type WorkMode = "office" | "remote" | "hybrid" | "field";
export type EmployeeStatus = "active" | "probation" | "on_notice" | "inactive" | "resigned" | "terminated" | "absconding";
export type SalaryType = "monthly" | "piece_rate" | "daily";
export type SkillLevel = "skilled" | "semi_skilled" | "unskilled" | "highly_skilled";

export interface CustomField {
  label: string;
  value: string;
}

export interface Employee extends CompanyRow {
  employee_code: string;
  photo_url: string | null;
  full_name: string;
  father_name: string | null;
  mother_name: string | null;
  date_of_birth: ISODate | null;
  gender: Gender | null;
  marital_status: MaritalStatus | null;
  personal_email: string | null;
  mobile: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relation: string | null;
  blood_group: string | null;
  current_address: string | null;
  permanent_address: string | null;

  date_of_joining: ISODate;
  department_id: UUID | null;
  sub_department: string | null;
  designation_id: UUID | null;
  branch_id: UUID | null;
  reporting_manager_id: UUID | null;
  employment_type: EmploymentType;
  work_mode: WorkMode;
  shift_id: UUID | null;
  probation_months: number | null;
  confirmation_date: ISODate | null;
  status: EmployeeStatus;
  work_email: string | null;
  employee_category: string | null;
  salary_type: SalaryType;
  skill_level: SkillLevel | null;
  gratuity_eligible: boolean;

  skills: string[] | null;
  qualifications: string | null;
  previous_experience: string | null;
  notes: string | null;
  description: string | null;
  custom_fields: CustomField[] | null;

  login_enabled: boolean;
  user_id: UUID | null;
  date_of_exit: ISODate | null;
  exit_reason: string | null;
  created_by: UUID | null;
}

export type PaymentMode = "bank_transfer" | "cash" | "cheque" | "upi";

/** Restricted: statutory IDs and bank details (payroll / HR admin / self only). */
export interface EmployeeFinancials extends EmployeeRow {
  aadhaar_number: string | null;
  pan_number: string | null;
  uan_number: string | null;
  pf_number: string | null;
  esic_number: string | null;
  payment_mode: PaymentMode;
  bank_name: string | null;
  bank_account_number: string | null;
  bank_ifsc: string | null;
  bank_branch: string | null;
  account_holder_name: string | null;
}

/** Restricted: salary structure history. All amounts are monthly ₹ except ctc_annual. */
export interface SalaryStructure extends EmployeeRow {
  effective_from: ISODate;
  ctc_annual: number;
  basic: number;
  hra: number;
  conveyance: number;
  special_allowance: number;
  other_allowances: number;
  gross_monthly: number;
  pf_applicable: boolean;
  esi_applicable: boolean;
  pt_applicable: boolean;
  pf_employee: number;
  esi_employee: number;
  professional_tax: number;
  tds: number;
  net_monthly: number;
  employer_pf: number;
  employer_esi: number;
  is_current: boolean;
  remarks: string | null;
}

/* ------------------------------------------------------------------ */
/* Time & attendance                                                   */
/* ------------------------------------------------------------------ */

export type AttendanceStatus = "present" | "absent" | "half_day" | "on_leave" | "holiday" | "week_off";

export interface Attendance extends EmployeeRow {
  date: ISODate;
  check_in: ISODateTime | null;
  check_out: ISODateTime | null;
  work_minutes: number | null;
  late_minutes: number | null;
  overtime_minutes: number | null;
  status: AttendanceStatus;
  source: "web" | "manual" | "import" | "leave" | "biometric";
  leave_request_id: UUID | null;
  is_locked: boolean;
  remarks: string | null;
}

export interface LeaveType extends CompanyRow {
  name: string;
  code: string;
  annual_quota: number;
  is_paid: boolean;
  carry_forward: boolean;
  max_carry_forward: number | null;
  applicable_gender: "all" | "male" | "female";
  requires_document: boolean;
  color: string | null;
  is_active: boolean;
}

export interface LeaveBalance extends EmployeeRow {
  leave_type_id: UUID;
  year: number;
  allocated: number;
  used: number;
  /** May be negative: EL enjoyed in advance is carried into the next year. */
  carried_forward: number;
  /** Days paid out by EL encashment (already removed from carried_forward). */
  encashed: number;
}

/**
 * One month of an employee's EL register (the leave sheet's WD / USED EL / USED CL / Paid Day).
 * A row overrides the figures computed from attendance and approved leave for that month.
 */
/** Advance pay: money given to an employee ahead of salary, deducted from one month's salary. */
export interface SalaryAdvance extends EmployeeRow {
  /** Day the advance was paid. */
  paid_on: ISODate;
  amount: number;
  /** First day of the payroll month whose salary it is deducted from. */
  deduct_month: ISODate;
  remarks: string | null;
}

/** Extra working (time after the shift ends) marked as paid: one row per employee and month. */
export interface ExtraWorkPayment extends EmployeeRow {
  /** First day of the month the extra working belongs to. */
  month: ISODate;
  /** Extra minutes and amount when it was marked paid. */
  minutes: number;
  amount: number;
  paid_on: ISODate;
  remarks: string | null;
}

/** Bonus register: one row per employee and financial year (April–March). */
export interface BonusRegister extends EmployeeRow {
  /** 2026 = April 2026 – March 2027. */
  fy_start: number;
  /** Paid days by "YYYY-MM" (imported or typed; months without a value use the paid days of that month's payroll). */
  days: Record<string, number>;
  first_rate: number | null;
  revised_rate: number | null;
  advance_due: number;
  paid: number;
  remarks: string | null;
}

export interface LeaveRegister extends EmployeeRow {
  year: number;
  /** 1-12 */
  month: number;
  worked_days: number;
  used_el: number;
  used_cl: number;
  /** As entered in the sheet; null = WD + EL + CL. */
  paid_days: number | null;
  source: "import" | "manual";
  remarks: string | null;
}

export type LeaveStatus = "pending" | "manager_approved" | "approved" | "rejected" | "cancelled";

export interface LeaveRequest extends EmployeeRow {
  leave_type_id: UUID;
  from_date: ISODate;
  to_date: ISODate;
  half_day: boolean;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  manager_id: UUID | null; // employees.id of the approving manager
  manager_action_at: ISODateTime | null;
  manager_remarks: string | null;
  hr_action_by: UUID | null; // users.id
  hr_action_at: ISODateTime | null;
  hr_remarks: string | null;
  attachment_path: string | null;
}

export interface Holiday extends CompanyRow {
  name: string;
  date: ISODate;
  type: "national" | "festival" | "optional" | "company";
  branch_id: UUID | null;
  description: string | null;
}

/* ------------------------------------------------------------------ */
/* Payroll                                                             */
/* ------------------------------------------------------------------ */

export interface SalaryComponent extends CompanyRow {
  name: string;
  code: string;
  type: "earning" | "deduction";
  calculation: "fixed" | "percent_of_basic" | "percent_of_gross";
  value: number;
  is_statutory: boolean;
  is_system: boolean;
  taxable: boolean;
  is_active: boolean;
}

export type PayrollStatus = "draft" | "processed" | "approved" | "paid";

/** Monthly payroll run header. */
export interface Payroll extends CompanyRow {
  month: ISODate; // first day of the month
  status: PayrollStatus;
  attendance_locked: boolean;
  locked_at: ISODateTime | null;
  processed_at: ISODateTime | null;
  approved_by: UUID | null;
  approved_at: ISODateTime | null;
  paid_at: ISODateTime | null;
  employee_count: number;
  total_gross: number;
  total_deductions: number;
  total_net: number;
  total_employer_cost: number;
  notes: string | null;
}

export interface PayLine {
  code: string;
  name: string;
  amount: number;
}

/** Inputs and results of the salary-sheet calculation, kept on each payslip. */
export interface PayslipCalc {
  method: "sheet";
  kind: "monthly" | "piece_rate";
  department: string | null;
  rate: number;
  basic_rate: number;
  hra_rate: number;
  working_days: number;
  el: number;
  cl: number;
  holidays: number;
  /** Advance typed or imported on the salary sheet. */
  advance: number;
  /** Advance Pay recorded for this month (deducted on top of `advance`). */
  advance_paid?: number;
  /** Late marks of the month and the days they cut from working days (attendance source only). */
  late_marks?: number;
  late_cut?: number;
  arrear: number;
  earn_wages: number | null;
  /** Where working days / EL / CL came from. */
  days_source: "el_register" | "attendance" | "manual";
  /** Manual EPF / ESI (null = calculated). */
  epf_override: number | null;
  esi_override: number | null;
  uan: string | null;
  esic: string | null;
  divisor: number;
  paid_days: number;
  rounding: "up" | "nearest";
  error: string | null;
  basic: number;
  hra: number;
  other: number;
  due: number;
  pf_salary: number;
  epf: number;
  esi: number;
  payable: number;
}

export interface Payslip extends EmployeeRow {
  payroll_id: UUID;
  month: ISODate;
  days_in_month: number;
  payable_days: number;
  present_days: number;
  paid_leave_days: number;
  lop_days: number;
  earnings: PayLine[];
  deductions: PayLine[];
  gross_earnings: number;
  total_deductions: number;
  net_pay: number;
  employer_pf: number;
  employer_esi: number;
  status: PayrollStatus;
  remarks: string | null;
  /** Salary-sheet calculation details (null for the standard engine and older payslips). */
  calc?: PayslipCalc | null;
  /** Processed on its own (single employee): processing all employees leaves this payslip as it is. */
  processed_alone?: boolean | null;
  /** Paid in the employee's full & final settlement: left out of the run's bank transfer. */
  paid_in_fnf?: boolean | null;
}

/* ------------------------------------------------------------------ */
/* Lifecycle modules                                                   */
/* ------------------------------------------------------------------ */

export type DocumentCategory =
  | "aadhaar"
  | "pan"
  | "photo"
  | "education"
  | "experience"
  | "address_proof"
  | "bank_proof"
  | "offer_letter"
  | "appointment_letter"
  | "other";

export interface EmployeeDocument extends EmployeeRow {
  category: DocumentCategory;
  title: string;
  file_path: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  verified: boolean;
  verified_by: UUID | null;
  verified_at: ISODateTime | null;
  expiry_date: ISODate | null;
  notes: string | null;
  uploaded_by: UUID | null;
}

export interface Goal {
  title: string;
  weight: number;
  self_rating: number | null;
  manager_rating: number | null;
  comment: string | null;
}

export type PerformanceStatus = "draft" | "self_review" | "manager_review" | "completed";

export interface Performance extends EmployeeRow {
  reviewer_id: UUID | null; // employees.id
  cycle: string;
  period_start: ISODate;
  period_end: ISODate;
  goals: Goal[];
  self_rating: number | null;
  manager_rating: number | null;
  final_rating: number | null;
  strengths: string | null;
  improvements: string | null;
  comments: string | null;
  status: PerformanceStatus;
  completed_at: ISODateTime | null;
}

export type TaskStatus = "todo" | "in_progress" | "review" | "done" | "cancelled";
export type Priority = "low" | "medium" | "high" | "urgent";

export interface Task extends EmployeeRow {
  title: string;
  description: string | null;
  priority: Priority;
  status: TaskStatus;
  due_date: ISODate | null;
  assigned_by: UUID | null; // users.id
  completed_at: ISODateTime | null;
}

export type ExpenseStatus = "pending" | "approved" | "rejected" | "reimbursed";

export interface Expense extends EmployeeRow {
  title: string;
  category: string;
  expense_date: ISODate;
  amount: number;
  description: string | null;
  receipt_path: string | null;
  status: ExpenseStatus;
  approver_id: UUID | null; // users.id
  approved_at: ISODateTime | null;
  remarks: string | null;
  payroll_id: UUID | null;
  reimbursed_at: ISODateTime | null;
}

export type AssetStatus = "available" | "assigned" | "under_repair" | "retired" | "lost";

/** employee_id is the current custodian (nullable). */
export interface Asset extends CompanyRow {
  employee_id: UUID | null;
  asset_code: string;
  name: string;
  category: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  purchase_date: ISODate | null;
  purchase_cost: number | null;
  condition: "new" | "good" | "fair" | "damaged";
  status: AssetStatus;
  assigned_date: ISODate | null;
  notes: string | null;
}

export interface TicketComment {
  by: UUID;
  by_name: string;
  at: ISODateTime;
  text: string;
}

export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";

export interface HelpdeskTicket extends EmployeeRow {
  ticket_no: string;
  category: string;
  subject: string;
  description: string | null;
  priority: Priority;
  status: TicketStatus;
  assigned_to: UUID | null; // users.id
  resolution: string | null;
  resolved_at: ISODateTime | null;
  comments: TicketComment[];
}

export type ExitStatus =
  | "submitted"
  | "manager_approved"
  | "hr_approved"
  | "notice_period"
  | "clearance"
  | "settlement"
  | "completed"
  | "rejected"
  | "withdrawn"
  /** Stopped by HR before completion (a new exit can be started). */
  | "cancelled";

export interface ExitChecklistItem {
  key: string;
  label: string;
  done: boolean;
  by: string | null;
  at: ISODateTime | null;
  note: string | null;
}

export interface ExitSettlement {
  pending_salary: number;
  leave_encashment: number;
  gratuity: number;
  bonus: number;
  other_earnings: number;
  notice_recovery: number;
  other_deductions: number;
  net_payable: number;
  /** How the suggested bonus was worked out (bonus sheet days, rate, advance, paid). */
  bonus_note?: string | null;
  /** How the suggested leave encashment was worked out (EL register balance × gross ÷ divisor). */
  leave_note?: string | null;
  /** How the suggested pending salary was worked out (payslips not yet paid, else paid days from attendance). */
  salary_note?: string | null;
  /** Payslips whose net pay is in the pending salary: marked paid when the exit is completed. */
  salary_payslips?: string[] | null;
}

export interface ExitRequest extends EmployeeRow {
  exit_type: "resignation" | "termination" | "retirement" | "absconding" | "contract_end";
  resignation_date: ISODate;
  reason: string | null;
  notice_period_days: number;
  requested_last_day: ISODate | null;
  last_working_day: ISODate | null;
  status: ExitStatus;
  manager_approved_by: UUID | null;
  manager_approved_at: ISODateTime | null;
  hr_approved_by: UUID | null;
  hr_approved_at: ISODateTime | null;
  checklist: ExitChecklistItem[];
  settlement: ExitSettlement | null;
  exit_interview: string | null;
  completed_at: ISODateTime | null;
  remarks: string | null;
}

/* ------------------------------------------------------------------ */
/* Platform                                                            */
/* ------------------------------------------------------------------ */

export type WorkflowKey = "employee_creation" | "attendance" | "leave" | "payroll" | "exit";

export interface WorkflowSettings {
  [key: string]: boolean | number | string;
}

export interface Workflow extends CompanyRow {
  key: WorkflowKey;
  name: string;
  description: string | null;
  steps: string[];
  settings: WorkflowSettings;
  is_active: boolean;
}

export interface AppNotification extends CompanyRow {
  user_id: UUID;
  title: string;
  message: string | null;
  type: "info" | "success" | "warning" | "error";
  link: string | null;
  is_read: boolean;
}

export interface AuditLog extends CompanyRow {
  user_id: UUID | null;
  actor_name: string | null;
  action: "create" | "update" | "delete" | "login" | "logout" | "approve" | "reject" | "export" | "import" | string;
  entity: string;
  entity_id: UUID | null;
  employee_id: UUID | null;
  summary: string | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
}

export interface Announcement extends CompanyRow {
  title: string;
  body: string;
  priority: "normal" | "important" | "urgent";
  department_id: UUID | null;
  is_pinned: boolean;
  published_at: ISODateTime;
  expires_at: ISODate | null;
  created_by: UUID | null;
}

/* ------------------------------------------------------------------ */
/* Table registry                                                      */
/* ------------------------------------------------------------------ */

export interface Tables {
  companies: Company;
  branches: Branch;
  departments: Department;
  designations: Designation;
  shifts: Shift;
  roles: Role;
  permissions: Permission;
  users: AppUser;
  employees: Employee;
  employee_financials: EmployeeFinancials;
  salary_structures: SalaryStructure;
  attendance: Attendance;
  leave_types: LeaveType;
  leave_balances: LeaveBalance;
  leave_requests: LeaveRequest;
  leave_register: LeaveRegister;
  bonus_register: BonusRegister;
  salary_advances: SalaryAdvance;
  extra_work_payments: ExtraWorkPayment;
  holidays: Holiday;
  salary_components: SalaryComponent;
  payroll: Payroll;
  payslips: Payslip;
  documents: EmployeeDocument;
  performance: Performance;
  tasks: Task;
  expenses: Expense;
  assets: Asset;
  helpdesk_tickets: HelpdeskTicket;
  exit_requests: ExitRequest;
  workflows: Workflow;
  notifications: AppNotification;
  audit_logs: AuditLog;
  announcements: Announcement;
}

export type TableName = keyof Tables;
export type RowOf<T extends TableName> = Tables[T];
/** Insert shape: id/company_id/timestamps are filled by the database. */
export type InsertOf<T extends TableName> = Partial<Tables[T]>;
