import { describe, expect, it } from "vitest";
import type { AppUser, Employee, Permission, Role } from "../types";
import { canSelect, canWrite, selfGuardViolation, type RlsContext } from "./rls";

const CO = "co1";
const emp = (id: string, extra: Partial<Employee> = {}) => ({ id, company_id: CO, department_id: "d1", reporting_manager_id: null, ...extra }) as Employee;
const perm = (module: string, actions: string[]) =>
  ({ module, can_view: actions.includes("view"), can_add: actions.includes("add"), can_edit: actions.includes("edit"), can_delete: actions.includes("delete"), can_approve: actions.includes("approve"), can_export: actions.includes("export") }) as unknown as Permission;

function ctx(scope: Role["scope"], employeeId: string | null, perms: Permission[]): RlsContext {
  const employees = new Map([emp("e1"), emp("e2", { reporting_manager_id: "m1" }), emp("m1"), emp("x9", { department_id: "d2" })].map((e) => [e.id, e]));
  return {
    user: { id: "u", company_id: CO, is_active: true } as AppUser,
    role: { scope } as Role,
    perms: new Map(perms.map((p) => [p.module, p])),
    employee: employeeId ? employees.get(employeeId)! : null,
    employees,
  };
}

const employee = ctx("self", "e2", [perm("leave", ["view", "add"]), perm("expenses", ["view", "add"]), perm("payroll", [])]);
const manager = ctx("team", "m1", [perm("leave", ["view", "approve"])]);
const hr = ctx("company", "e1", [perm("leave", ["view", "add", "edit", "approve"]), perm("employees", ["view", "edit"])]);

describe("row visibility", () => {
  it("lets an employee see only their own leave and payslips once approved", () => {
    expect(canSelect(employee, "leave_requests", { company_id: CO, employee_id: "e2" })).toBe(true);
    expect(canSelect(employee, "leave_requests", { company_id: CO, employee_id: "e1" })).toBe(false);
    expect(canSelect(employee, "payslips", { company_id: CO, employee_id: "e2", status: "processed" })).toBe(false);
    expect(canSelect(employee, "payslips", { company_id: CO, employee_id: "e2", status: "approved" })).toBe(true);
  });

  it("lets a manager see direct reports' leave, never other companies", () => {
    expect(canSelect(manager, "leave_requests", { company_id: CO, employee_id: "e2" })).toBe(true);
    expect(canSelect(manager, "leave_requests", { company_id: CO, employee_id: "x9" })).toBe(false);
    expect(canSelect(hr, "leave_requests", { company_id: "other", employee_id: "e2" })).toBe(false);
  });

  it("hides salary rows from users without payroll access", () => {
    expect(canSelect(hr, "salary_structures", { company_id: CO, employee_id: "e2" })).toBe(false);
    expect(canSelect(employee, "salary_structures", { company_id: CO, employee_id: "e2" })).toBe(true);
  });

  it("does not let an employee write another employee's expense", () => {
    expect(canWrite(employee, "expenses", "insert", { company_id: CO, employee_id: "e1" })).toBe(false);
  });
});

describe("self-service guards (mirror of the SQL trigger)", () => {
  const leave = { company_id: CO, employee_id: "e2", status: "pending", hr_remarks: null };

  it("allows applying and cancelling pending leave", () => {
    expect(selfGuardViolation(employee, "leave_requests", "insert", null, leave)).toBeNull();
    expect(selfGuardViolation(employee, "leave_requests", "update", leave, { ...leave, status: "cancelled" })).toBeNull();
  });

  it("blocks self-approval, pre-approved inserts and protected columns", () => {
    expect(selfGuardViolation(employee, "leave_requests", "update", leave, { ...leave, status: "approved" })).toMatch(/cannot move/);
    expect(selfGuardViolation(employee, "leave_requests", "insert", null, { ...leave, status: "approved" })).toMatch(/cannot create/);
    expect(selfGuardViolation(employee, "leave_requests", "update", leave, { ...leave, hr_remarks: "ok" })).toMatch(/not allowed/);
  });

  it("blocks cancelling leave HR already approved", () => {
    expect(selfGuardViolation(employee, "leave_requests", "update", { ...leave, status: "approved" }, { ...leave, status: "cancelled" })).toMatch(/no longer/);
  });

  it("restricts expense edits and deletes to pending claims", () => {
    const x = { company_id: CO, employee_id: "e2", status: "approved", amount: 100 };
    expect(selfGuardViolation(employee, "expenses", "update", x, { ...x, amount: 900 })).toMatch(/no longer/);
    expect(selfGuardViolation(employee, "expenses", "delete", x, null)).toMatch(/no longer/);
    expect(selfGuardViolation(employee, "expenses", "update", { ...x, status: "pending" }, { ...x, status: "pending", amount: 900 })).toBeNull();
  });

  it("does not restrict HR acting on their own record or on others", () => {
    const own = { ...leave, employee_id: "e1" };
    expect(selfGuardViolation(hr, "leave_requests", "update", own, { ...own, status: "approved" })).toBeNull();
    expect(selfGuardViolation(manager, "leave_requests", "update", leave, { ...leave, status: "manager_approved" })).toBeNull();
  });
});

describe("EL register (mirror of the SQL policies)", () => {
  const row = { company_id: CO, employee_id: "e2" };
  const payroll = ctx("company", null, [perm("leave", ["view"]), perm("payroll", ["view", "edit"])]);

  it("is readable by the employee, their manager and leave viewers", () => {
    expect(canSelect(employee, "leave_register", row)).toBe(true);
    expect(canSelect(employee, "leave_register", { ...row, employee_id: "e1" })).toBe(false);
    expect(canSelect(manager, "leave_register", row)).toBe(true);
    expect(canSelect(hr, "leave_register", row)).toBe(true);
  });

  it("is written only by leave editors with company / department reach", () => {
    expect(canWrite(hr, "leave_register", "insert", row)).toBe(true);
    expect(canWrite(hr, "leave_register", "delete", row)).toBe(true);
    expect(canWrite(employee, "leave_register", "insert", row)).toBe(false);
    expect(canWrite(employee, "leave_register", "update", row)).toBe(false);
    expect(canWrite(manager, "leave_register", "update", row)).toBe(false);
    expect(canWrite(payroll, "leave_register", "insert", row)).toBe(false);
  });

  it("lets payroll update balances for EL encashment", () => {
    expect(canWrite(payroll, "leave_balances", "update", row)).toBe(true);
    expect(canWrite(payroll, "leave_balances", "insert", row)).toBe(false);
  });
});
