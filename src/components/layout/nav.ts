import {
  BarChart3, BookOpenCheck, Building2, CalendarCheck2, CalendarDays, Clock4, DoorOpen, FileText, FolderOpen, Gift, HandCoins, Headset, History, LayoutDashboard, LifeBuoy,
  ListChecks, Package, PartyPopper, Plane, Receipt, ShieldCheck, Target, TrendingUp, User, Users, Wallet, Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ModuleKey } from "@/data/types";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  module?: ModuleKey;
  /** Visible only to users with an employee record. */
  self?: boolean;
  highlight?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  { label: "Overview", items: [{ to: "/", label: "Dashboard", icon: LayoutDashboard }] },
  {
    label: "People",
    items: [
      { to: "/employees", label: "Employee Management", icon: Users, module: "employees", highlight: true },
      { to: "/attendance", label: "Attendance", icon: CalendarCheck2, module: "attendance" },
      { to: "/leave", label: "Leave", icon: Plane, module: "leave" },
      { to: "/el-register", label: "EL Register", icon: BookOpenCheck, module: "leave" },
      { to: "/shifts", label: "Shifts", icon: Clock4, module: "shifts" },
      { to: "/payroll", label: "Payroll", icon: Wallet, module: "payroll" },
      { to: "/advances", label: "Advance Pay", icon: HandCoins, module: "payroll" },
      { to: "/bonus", label: "Bonus", icon: Gift, module: "payroll" },
    ],
  },
  {
    label: "Workplace",
    items: [
      { to: "/performance", label: "Performance", icon: TrendingUp, module: "performance" },
      { to: "/tasks", label: "Tasks", icon: ListChecks, module: "tasks" },
      { to: "/documents", label: "Documents", icon: FolderOpen, module: "documents" },
      { to: "/expenses", label: "Expenses", icon: Receipt, module: "expenses" },
      { to: "/assets", label: "Assets", icon: Package, module: "assets" },
      { to: "/helpdesk", label: "HR Helpdesk", icon: Headset, module: "helpdesk" },
      { to: "/exit", label: "Exit Management", icon: DoorOpen, module: "exit" },
    ],
  },
  {
    label: "Insights",
    items: [
      { to: "/reports", label: "Reports & Analytics", icon: BarChart3, module: "reports" },
      { to: "/audit", label: "Audit Logs", icon: History, module: "audit" },
    ],
  },
  {
    label: "Administration",
    items: [
      { to: "/workflows", label: "Workflow Automation", icon: Workflow, module: "workflows" },
      { to: "/users", label: "Users & Roles", icon: ShieldCheck, module: "users" },
      { to: "/settings", label: "Company Settings", icon: Building2, module: "settings" },
    ],
  },
  {
    label: "My Space",
    items: [
      { to: "/me/profile", label: "My Profile", icon: User, self: true },
      { to: "/me/attendance", label: "My Attendance", icon: CalendarCheck2, self: true },
      { to: "/me/leave", label: "My Leave", icon: CalendarDays, self: true },
      { to: "/me/payslips", label: "My Payslips", icon: Wallet, self: true },
      { to: "/me/tasks", label: "My Tasks", icon: ListChecks, self: true },
      { to: "/me/documents", label: "My Documents", icon: FileText, self: true },
      { to: "/me/expenses", label: "My Expenses", icon: Receipt, self: true },
      { to: "/me/tickets", label: "HR Tickets", icon: LifeBuoy, self: true },
      { to: "/me/performance", label: "My Reviews", icon: Target, self: true },
      { to: "/me/holidays", label: "Holidays & News", icon: PartyPopper, self: true },
      { to: "/me/exit", label: "Resignation", icon: DoorOpen, self: true },
    ],
  },
];
