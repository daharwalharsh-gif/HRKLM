/**
 * WORKFLOW 1 – EMPLOYEE CREATION (direct onboarding, no recruitment):
 * HR Admin → Add Employee → Enter Details → Upload Documents → Save Employee → Generate Employee ID
 * → Create Employee Profile → Assign Login → Employee Activated.
 */
import { db, f, DataError } from "@/data";
import type { DocumentCategory, Employee, EmployeeFinancials, EmployeeStatus, LeaveType, SalaryStructure } from "@/data/types";
import { EL_CODE, payrollMethod, sheetRules } from "@/lib/constants";
import { addMonths, todayISO } from "@/lib/format";
import { computeStructure } from "@/lib/payroll";
import { structurePreview, validUan } from "@/lib/salary-sheet";
import { type Actor, notifyEmployee, notifyPermission, notifyUsers, safeFileName, workflowSettings } from "./common";

export interface SalaryInput {
  ctc_annual?: number | null;
  basic: number;
  hra: number;
  conveyance: number;
  special_allowance: number;
  other_allowances: number;
  tds: number;
  pf_applicable: boolean;
  esi_applicable: boolean;
  pt_applicable: boolean;
  effective_from?: string | null;
  remarks?: string | null;
  /** Salary sheet method: the employee's UAN / ESIC no. and department (decide PF, ESI and rounding). */
  uan?: string | null;
  esic?: string | null;
  department?: string | null;
}

export interface DocUpload {
  category: DocumentCategory;
  title: string;
  file: File;
}

export interface EmployeeInput {
  employee: Partial<Employee>;
  financials?: Partial<EmployeeFinancials> | null;
  salary?: SalaryInput | null;
  photo?: File | null;
  documents?: DocUpload[];
  login?: { enabled: boolean; email: string; password: string; role_id: string } | null;
}

export interface CreateResult {
  employee: Employee;
  loginCreated: boolean;
  warnings: string[];
}

const EMPLOYEE_COLUMNS: (keyof Employee)[] = [
  "employee_code", "photo_url", "full_name", "father_name", "mother_name", "date_of_birth", "gender", "marital_status", "personal_email", "mobile",
  "emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation", "blood_group", "current_address", "permanent_address",
  "date_of_joining", "department_id", "sub_department", "designation_id", "branch_id", "reporting_manager_id", "employment_type", "work_mode",
  "shift_id", "probation_months", "confirmation_date", "status", "work_email", "employee_category", "salary_type", "skill_level", "gratuity_eligible",
  "skills", "qualifications", "previous_experience", "notes", "description", "custom_fields", "login_enabled", "date_of_exit", "exit_reason",
];

function pickEmployee(e: Partial<Employee>): Partial<Employee> {
  const out: Partial<Employee> = {};
  for (const k of EMPLOYEE_COLUMNS) if (k in e) (out as Record<string, unknown>)[k] = e[k] === "" ? null : e[k];
  return out;
}

/** Monthly figures and CTC of a salary structure, by the company's payroll method. */
export function salaryFigures(s: SalaryInput, actor: Actor) {
  if (payrollMethod(actor.company.settings) !== "sheet") return computeStructure(s, actor.company.settings.payroll);
  const rate = s.basic + s.hra + s.conveyance + s.special_allowance + s.other_allowances;
  // Without the employee's numbers, the PF / ESI switches decide.
  const uan = s.uan !== undefined ? s.uan : s.pf_applicable ? "000000000000" : "EXMP.";
  const esic = s.esic !== undefined ? s.esic : s.esi_applicable ? "" : "EXMP.";
  const p = structurePreview({ rate, basic_rate: s.basic, hra_rate: s.hra, uan, esic, department: s.department ?? null }, sheetRules(actor.company.settings));
  return {
    gross_monthly: rate,
    pf_employee: p.epf,
    employer_pf: p.employer_pf,
    esi_employee: p.esi,
    employer_esi: p.employer_esi,
    professional_tax: 0,
    net_monthly: p.net - (s.tds || 0),
    ctc_annual: p.ctc_annual,
    esi_eligible: p.esi > 0,
    pf_reason: p.pf_reason,
    esi_reason: p.esi_reason,
    pf_valid: validUan(uan),
  };
}

export function buildSalaryRow(employeeId: string, s: SalaryInput, actor: Actor, effectiveFrom: string): Partial<SalaryStructure> {
  const calc = salaryFigures(s, actor);
  return {
    employee_id: employeeId,
    effective_from: s.effective_from || effectiveFrom,
    // Always the CTC of these components: a CTC typed earlier must not outlive a change of components.
    ctc_annual: calc.ctc_annual,
    basic: s.basic,
    hra: s.hra,
    conveyance: s.conveyance,
    special_allowance: s.special_allowance,
    other_allowances: s.other_allowances,
    gross_monthly: calc.gross_monthly,
    pf_applicable: s.pf_applicable,
    esi_applicable: s.esi_applicable,
    pt_applicable: s.pt_applicable,
    pf_employee: calc.pf_employee,
    esi_employee: calc.esi_employee,
    professional_tax: calc.professional_tax,
    tds: s.tds || 0,
    net_monthly: calc.net_monthly,
    employer_pf: calc.employer_pf,
    employer_esi: calc.employer_esi,
    is_current: true,
    remarks: s.remarks ?? null,
  };
}

export async function uploadPhoto(employeeId: string, companyId: string, file: File): Promise<string> {
  const path = `${companyId}/${employeeId}/${crypto.randomUUID()}-${safeFileName(file.name)}`;
  await db.storage.upload("avatars", path, file);
  return path;
}

export async function uploadDocument(actor: Actor, employeeId: string, doc: DocUpload) {
  const path = `${actor.company.id}/${employeeId}/${crypto.randomUUID()}-${safeFileName(doc.file.name)}`;
  await db.storage.upload("documents", path, doc.file);
  const [row] = await db.insert("documents", [
    {
      employee_id: employeeId,
      category: doc.category,
      title: doc.title,
      file_path: path,
      file_name: doc.file.name,
      mime_type: doc.file.type || null,
      size_bytes: doc.file.size,
      verified: false,
      verified_by: null,
      verified_at: null,
      expiry_date: null,
      notes: null,
    },
  ]);
  return row;
}

/** Pro-rated balances for the joining year (annual quota × remaining months / 12). */
export async function initLeaveBalances(employee: Pick<Employee, "id" | "gender" | "date_of_joining">, year = Number(todayISO().slice(0, 4))) {
  const { rows: types } = await db.list("leave_types", { filters: [f.eq("is_active", true)] });
  const joinYear = Number(employee.date_of_joining.slice(0, 4));
  if (joinYear > year) return;
  const startMonth = joinYear === year ? Number(employee.date_of_joining.slice(5, 7)) : 1;
  const rows = types
    .filter((t: LeaveType) => t.annual_quota > 0 && (t.applicable_gender === "all" || t.applicable_gender === employee.gender))
    .map((t) => ({
      employee_id: employee.id,
      leave_type_id: t.id,
      year,
      // EL is earned from days worked (EL register → syncBalances), never granted up front.
      allocated: t.code === EL_CODE ? 0 : Math.round(((t.annual_quota * (13 - startMonth)) / 12) * 2) / 2,
      used: 0,
      carried_forward: 0,
    }));
  if (rows.length) await db.upsert("leave_balances", rows, "employee_id,leave_type_id,year");
}

export async function createLogin(actor: Actor, employee: Pick<Employee, "id" | "full_name">, login: { email: string; password: string; role_id: string }) {
  const { user_id } = await db.admin.createUser({ email: login.email, password: login.password, full_name: employee.full_name, role_id: login.role_id, employee_id: employee.id });
  await notifyUsers([user_id], {
    title: `Welcome to ${actor.company.name}!`,
    message: "Your employee portal is ready: check in, apply for leave, download payslips and more.",
    type: "success",
    link: "/",
  });
  return user_id;
}

export async function createEmployee(actor: Actor, input: EmployeeInput): Promise<CreateResult> {
  const wf = await workflowSettings("employee_creation");
  const warnings: string[] = [];
  const e = pickEmployee(input.employee);
  if (!e.full_name?.trim()) throw new DataError("Full name is required");
  if (!e.date_of_joining) throw new DataError("Date of joining is required");
  if (!e.status) e.status = (e.probation_months ?? 0) > 0 && e.confirmation_date && e.confirmation_date > todayISO() ? "probation" : "active";
  if (!e.confirmation_date && e.probation_months) e.confirmation_date = addMonths(e.date_of_joining, e.probation_months);
  e.login_enabled = false;

  // 1-2. Save employee → the database generates the unique Employee ID (EMP-0001…)
  const [employee] = await db.insert("employees", [e]);
  try {
    // 3. Statutory & bank details, salary structure (write-only for roles without payroll access)
    if (input.financials) await db.insert("employee_financials", [{ ...input.financials, employee_id: employee.id }], { returning: false });
    if (input.salary) await db.insert("salary_structures", [buildSalaryRow(employee.id, input.salary, actor, employee.date_of_joining)], { returning: false });
  } catch (err) {
    await db.remove("employees", employee.id).catch(() => undefined);
    throw err;
  }

  // 4. Photo + documents
  if (input.photo) {
    try {
      const path = await uploadPhoto(employee.id, actor.company.id, input.photo);
      Object.assign(employee, await db.update("employees", employee.id, { photo_url: path }));
    } catch (err) {
      warnings.push(`Photo upload failed: ${(err as Error).message}`);
    }
  }
  for (const d of input.documents ?? []) {
    try {
      await uploadDocument(actor, employee.id, d);
    } catch (err) {
      warnings.push(`${d.title}: ${(err as Error).message}`);
    }
  }

  // 5. Connect to Leave (balances), Attendance & Payroll happen via employee_id + shift/salary.
  if (wf.init_leave_balances !== false) {
    try {
      await initLeaveBalances(employee as Employee);
    } catch (err) {
      warnings.push(`Leave balances: ${(err as Error).message}`);
    }
  }

  // 6. Login account
  let loginCreated = false;
  if (input.login?.enabled && input.login.email) {
    try {
      await createLogin(actor, employee, input.login);
      loginCreated = true;
      Object.assign(employee, { login_enabled: true });
    } catch (err) {
      warnings.push(`Login not created: ${(err as Error).message}`);
    }
  }

  // 7. Notifications
  const msg = { title: "New employee onboarded", message: `${employee.full_name} (${employee.employee_code}) has joined.`, type: "success" as const, link: `/employees/${employee.id}` };
  if (wf.notify_hr !== false) await notifyPermission("employees", "edit", msg, actor.user.id).catch(() => undefined);
  if (wf.notify_manager !== false && employee.reporting_manager_id)
    await notifyEmployee(employee.reporting_manager_id, { ...msg, title: "A new team member reports to you" }).catch(() => undefined);

  return { employee, loginCreated, warnings };
}

export async function updateEmployee(actor: Actor, id: string, input: EmployeeInput & { salaryChanged?: boolean; canSeeSalary: boolean }) {
  const patch = pickEmployee(input.employee);
  delete patch.employee_code; // immutable once generated
  if (input.photo) patch.photo_url = await uploadPhoto(id, actor.company.id, input.photo);
  const employee = await db.update("employees", id, patch);

  if (input.canSeeSalary && input.financials) {
    const { rows } = await db.list("employee_financials", { filters: [f.eq("employee_id", id)] });
    if (rows[0]) await db.update("employee_financials", rows[0].id, input.financials);
    else await db.insert("employee_financials", [{ ...input.financials, employee_id: id }]);
  }
  if (input.canSeeSalary && input.salary && input.salaryChanged) await reviseSalary(actor, id, input.salary);
  for (const d of input.documents ?? []) await uploadDocument(actor, id, d);
  return employee;
}

/** Salary revision keeps history: previous structure is closed, new one becomes current. */
export async function reviseSalary(actor: Actor, employeeId: string, s: SalaryInput) {
  if (payrollMethod(actor.company.settings) === "sheet" && s.uan === undefined) {
    const [fin, emp] = await Promise.all([db.list("employee_financials", { filters: [f.eq("employee_id", employeeId)] }), db.get("employees", employeeId)]);
    const dept = emp?.department_id ? await db.get("departments", emp.department_id) : null;
    s = { ...s, uan: fin.rows[0]?.uan_number ?? null, esic: fin.rows[0]?.esic_number ?? null, department: dept?.name ?? null };
  }
  await db.updateWhere("salary_structures", [f.eq("employee_id", employeeId), f.eq("is_current", true)], { is_current: false });
  const [row] = await db.insert("salary_structures", [buildSalaryRow(employeeId, { ...s, remarks: s.remarks ?? "Salary revision" }, actor, s.effective_from || todayISO())]);
  await notifyEmployee(employeeId, { title: "Your salary structure was updated", message: `Effective ${s.effective_from || todayISO()}`, type: "info", link: "/me/profile" });
  return row;
}

export async function changeStatus(actor: Actor, employee: Employee, status: EmployeeStatus, reason?: string | null) {
  const leaving = ["resigned", "terminated", "absconding", "inactive"].includes(status);
  const patch: Partial<Employee> = { status };
  if (leaving) {
    patch.date_of_exit = employee.date_of_exit ?? todayISO();
    patch.exit_reason = reason ?? employee.exit_reason;
  } else {
    patch.date_of_exit = null;
  }
  const updated = await db.update("employees", employee.id, patch);
  if (employee.user_id) {
    await db.admin.setActive(employee.user_id, !leaving).catch(() => undefined);
  }
  await notifyEmployee(employee.id, { title: "Employment status updated", message: `Your status is now "${status.replace(/_/g, " ")}".`, type: leaving ? "warning" : "info" }).catch(() => undefined);
  void actor;
  return updated;
}

export async function bulkUpdate(ids: string[], patch: Partial<Employee>) {
  for (const id of ids) await db.update("employees", id, patch);
  return ids.length;
}

export async function deleteEmployee(id: string) {
  const emp = await db.get("employees", id);
  if (emp?.photo_url) await db.storage.remove("avatars", [emp.photo_url]).catch(() => undefined);
  const docs = await db.list("documents", { filters: [f.eq("employee_id", id)] });
  const paths = docs.rows.map((d) => d.file_path).filter((p) => !/^(data|https?):/.test(p));
  if (paths.length) await db.storage.remove("documents", paths).catch(() => undefined);
  await db.remove("employees", id);
}

export async function updateMyProfile(patch: Partial<Employee>) {
  return db.rpc<Employee[]>("update_my_profile", { p_patch: patch });
}
