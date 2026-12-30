import { lazy, Suspense, type ComponentType } from "react";
import { Route, Routes } from "react-router";
import { AppShell, RequireEmployee, RequirePerm } from "@/components/layout/app-shell";
import { LoadingState } from "@/components/common/page";
import type { ModuleKey } from "@/data/types";

// Pages may export helpers next to their components; `name` must still pick a component export.
type ComponentKeys<T> = { [K in keyof T]: T[K] extends ComponentType<never> ? K : never }[keyof T];
const page = <T extends object>(loader: () => Promise<T>, name: ComponentKeys<T>) =>
  lazy(() => loader().then((m) => ({ default: m[name] as unknown as ComponentType })));

const Login = page(() => import("@/pages/auth/login"), "LoginPage");
const Setup = page(() => import("@/pages/auth/setup"), "SetupPage");
const Dashboard = page(() => import("@/pages/dashboard/dashboard"), "DashboardPage");
const EmployeeList = page(() => import("@/pages/employees/employee-list"), "EmployeeListPage");
const EmployeeForm = page(() => import("@/pages/employees/employee-form"), "EmployeeFormPage");
const EmployeeProfile = page(() => import("@/pages/employees/employee-profile"), "EmployeeProfilePage");
const MyProfile = page(() => import("@/pages/employees/employee-profile"), "MyProfilePage");
const Attendance = page(() => import("@/pages/attendance/attendance"), "AttendancePage");
const MyAttendance = page(() => import("@/pages/attendance/my-attendance"), "MyAttendancePage");
const Leave = page(() => import("@/pages/leave/leave"), "LeavePage");
const MyLeave = page(() => import("@/pages/leave/leave"), "MyLeavePage");
const ElRegister = page(() => import("@/pages/leave/el-register"), "ElRegisterPage");
const Shifts = page(() => import("@/pages/shifts/shifts"), "ShiftsPage");
const Payroll = page(() => import("@/pages/payroll/payroll"), "PayrollPage");
const PayrollRun = page(() => import("@/pages/payroll/payroll-run"), "PayrollRunPage");
const Bonus = page(() => import("@/pages/payroll/bonus"), "BonusPage");
const Advances = page(() => import("@/pages/payroll/advances"), "AdvancesPage");
const MyPayslips = page(() => import("@/pages/payroll/my-payslips"), "MyPayslipsPage");
const Performance = page(() => import("@/pages/performance/performance"), "PerformancePage");
const MyPerformance = page(() => import("@/pages/performance/performance"), "MyPerformancePage");
const Tasks = page(() => import("@/pages/tasks/tasks"), "TasksPage");
const MyTasks = page(() => import("@/pages/tasks/tasks"), "MyTasksPage");
const Documents = page(() => import("@/pages/documents/documents"), "DocumentsPage");
const MyDocuments = page(() => import("@/pages/documents/documents"), "MyDocumentsPage");
const Expenses = page(() => import("@/pages/expenses/expenses"), "ExpensesPage");
const MyExpenses = page(() => import("@/pages/expenses/expenses"), "MyExpensesPage");
const Assets = page(() => import("@/pages/assets/assets"), "AssetsPage");
const Helpdesk = page(() => import("@/pages/helpdesk/helpdesk"), "HelpdeskPage");
const MyTickets = page(() => import("@/pages/helpdesk/helpdesk"), "MyTicketsPage");
const Exit = page(() => import("@/pages/exit/exit"), "ExitPage");
const MyExit = page(() => import("@/pages/exit/exit"), "MyExitPage");
const Reports = page(() => import("@/pages/reports/reports"), "ReportsPage");
const Workflows = page(() => import("@/pages/workflows/workflows"), "WorkflowsPage");
const UsersRoles = page(() => import("@/pages/users/users"), "UsersRolesPage");
const Settings = page(() => import("@/pages/settings/settings"), "SettingsPage");
const Audit = page(() => import("@/pages/audit/audit"), "AuditPage");
const Holidays = page(() => import("@/pages/self/holidays"), "HolidaysPage");
const NotFound = page(() => import("@/pages/not-found"), "NotFoundPage");

const guard = (module: ModuleKey, el: React.ReactNode, action: "view" | "add" | "edit" = "view") => (
  <RequirePerm module={module} action={action}>
    {el}
  </RequirePerm>
);
const self = (el: React.ReactNode) => <RequireEmployee>{el}</RequireEmployee>;

export default function App() {
  return (
    <Suspense fallback={<LoadingState className="h-screen" />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/setup" element={<Setup />} />
        <Route element={<AppShell />}>
          <Route index element={<Dashboard />} />
          <Route path="employees" element={guard("employees", <EmployeeList />)} />
          <Route path="employees/new" element={guard("employees", <EmployeeForm />, "add")} />
          <Route path="employees/:id" element={<EmployeeProfile />} />
          <Route path="employees/:id/edit" element={guard("employees", <EmployeeForm />, "edit")} />
          <Route path="attendance" element={guard("attendance", <Attendance />)} />
          <Route path="leave" element={<Leave />} />
          <Route path="el-register" element={guard("leave", <ElRegister />)} />
          <Route path="shifts" element={guard("shifts", <Shifts />)} />
          <Route path="payroll" element={guard("payroll", <Payroll />)} />
          <Route path="payroll/:id" element={guard("payroll", <PayrollRun />)} />
          <Route path="advances" element={guard("payroll", <Advances />)} />
          <Route path="bonus" element={guard("payroll", <Bonus />)} />
          <Route path="performance" element={<Performance />} />
          <Route path="tasks" element={<Tasks />} />
          <Route path="documents" element={guard("documents", <Documents />)} />
          <Route path="expenses" element={<Expenses />} />
          <Route path="assets" element={guard("assets", <Assets />)} />
          <Route path="helpdesk" element={guard("helpdesk", <Helpdesk />)} />
          <Route path="exit" element={<Exit />} />
          <Route path="reports" element={guard("reports", <Reports />)} />
          <Route path="workflows" element={guard("workflows", <Workflows />)} />
          <Route path="users" element={guard("users", <UsersRoles />)} />
          <Route path="settings" element={guard("settings", <Settings />)} />
          <Route path="audit" element={guard("audit", <Audit />)} />

          <Route path="me/profile" element={self(<MyProfile />)} />
          <Route path="me/attendance" element={self(<MyAttendance />)} />
          <Route path="me/leave" element={self(<MyLeave />)} />
          <Route path="me/payslips" element={self(<MyPayslips />)} />
          <Route path="me/tasks" element={self(<MyTasks />)} />
          <Route path="me/documents" element={self(<MyDocuments />)} />
          <Route path="me/expenses" element={self(<MyExpenses />)} />
          <Route path="me/tickets" element={self(<MyTickets />)} />
          <Route path="me/performance" element={self(<MyPerformance />)} />
          <Route path="me/holidays" element={<Holidays />} />
          <Route path="me/exit" element={self(<MyExit />)} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
