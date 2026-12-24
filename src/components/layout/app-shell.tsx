import { useState, type ReactNode } from "react";
import { Link, Navigate, Outlet, useNavigate } from "react-router";
import { KeyRound, LogOut, Menu, Monitor, Moon, Sun, User, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { EmployeeAvatar } from "@/components/common/employee";
import { FormDialog } from "@/components/common/form";
import { db, dataMode } from "@/data";
import { useAuth } from "@/hooks/use-auth";
import { useTheme } from "@/hooks/use-theme";
import type { ModuleKey } from "@/data/types";
import { CommandSearch } from "./command-search";
import { NotificationCenter } from "./notifications";
import { Logo, Sidebar, SidebarNav } from "./sidebar";
import { EmptyState } from "@/components/common/page";
import { ShieldAlert } from "lucide-react";

function UserMenu() {
  const { user, role, employee, signOut } = useAuth();
  const { theme, setTheme } = useTheme();
  const nav = useNavigate();
  const [pwOpen, setPwOpen] = useState(false);
  if (!user) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex items-center gap-2 rounded-full p-0.5 pr-2 transition hover:bg-muted" aria-label="Account menu">
            <EmployeeAvatar name={user.full_name} photo={employee?.photo_url ?? user.avatar_url} size={32} />
            <span className="hidden text-left leading-tight md:block">
              <span className="block max-w-[140px] truncate text-sm font-medium">{user.full_name}</span>
              <span className="block max-w-[140px] truncate text-[11px] text-muted-foreground">{role?.name}</span>
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="font-normal">
            <p className="text-sm font-medium">{user.full_name}</p>
            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {employee && (
            <DropdownMenuItem onClick={() => nav("/me/profile")}>
              <User /> My profile
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setPwOpen(true)}>
            <KeyRound /> Change password
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as "light")}>
            <DropdownMenuRadioItem value="light"><Sun /> Light</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark"><Moon /> Dark</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system"><Monitor /> System</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => signOut().then(() => nav("/login"))}>
            <LogOut /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FormDialog
        open={pwOpen}
        onOpenChange={setPwOpen}
        title="Change password"
        fields={[
          { name: "password", label: "New password", type: "password", required: true, span: 2 },
          { name: "confirm", label: "Confirm password", type: "password", required: true, span: 2 },
        ]}
        onSubmit={async (v) => {
          if (String(v.password).length < 6) {
            toast.error("Use at least 6 characters");
            throw new Error("short");
          }
          if (v.password !== v.confirm) {
            toast.error("Passwords do not match");
            throw new Error("mismatch");
          }
          await db.auth.changePassword(v.password).catch((e) => {
            toast.error(e.message);
            throw e;
          });
          toast.success("Password changed");
        }}
      />
    </>
  );
}

function ThemeToggle() {
  const { resolved, setTheme } = useTheme();
  return (
    <Button variant="ghost" size="icon" onClick={() => setTheme(resolved === "dark" ? "light" : "dark")} aria-label="Toggle dark mode">
      {resolved === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
    </Button>
  );
}

export function AppShell() {
  const { status, can } = useAuth();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("hrms-sidebar") === "1");
  const [mobile, setMobile] = useState(false);
  const nav = useNavigate();

  if (status === "loading")
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="size-10 animate-spin rounded-full border-4 border-brand-blue/20 border-t-brand-blue" />
          <p className="text-sm text-muted-foreground">Loading workspace…</p>
        </div>
      </div>
    );
  if (status === "signed_out") return <Navigate to="/login" replace />;
  if (status === "needs_setup") return <Navigate to="/setup" replace />;

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar
        collapsed={collapsed}
        onToggle={() => {
          localStorage.setItem("hrms-sidebar", collapsed ? "0" : "1");
          setCollapsed(!collapsed);
        }}
      />
      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent side="left" className="w-[280px] border-0 bg-sidebar p-0 text-sidebar-foreground [&>button]:text-white">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="flex h-16 items-center border-b border-sidebar-border px-4">
            <Logo />
          </div>
          <SidebarNav onNavigate={() => setMobile(false)} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-md md:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobile(true)} aria-label="Open navigation">
            <Menu />
          </Button>
          <CommandSearch />
          <div className="ml-auto flex items-center gap-1.5">
            {dataMode === "local" && (
              <span className="hidden rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-800 xl:inline dark:bg-amber-500/15 dark:text-amber-300" title="Data is stored in this browser. Configure Supabase for production.">
                Demo mode · browser storage
              </span>
            )}
            {can("employees", "add") && (
              <Button size="sm" className="hidden bg-gradient-to-r from-[#172554] to-[#2563eb] text-white shadow-md shadow-blue-900/20 hover:opacity-95 sm:inline-flex" onClick={() => nav("/employees/new")}>
                <UserPlus /> Add Employee
              </Button>
            )}
            <ThemeToggle />
            <NotificationCenter />
            <UserMenu />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 md:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Route guard: renders children only when the user holds `module.view` (or `action`). */
export function RequirePerm({ module, action = "view", children }: { module: ModuleKey; action?: "view" | "add" | "edit"; children: ReactNode }) {
  const { can, isSelfOnly } = useAuth();
  if (isSelfOnly || !can(module, action))
    return (
      <EmptyState
        icon={ShieldAlert}
        title="You don't have access to this page"
        description="Your role doesn't include this module. Ask an administrator if you need access."
        action={
          <Button asChild variant="outline">
            <Link to="/">Back to dashboard</Link>
          </Button>
        }
        className="py-24"
      />
    );
  return <>{children}</>;
}

export function RequireEmployee({ children }: { children: ReactNode }) {
  const { employee } = useAuth();
  if (!employee)
    return (
      <EmptyState
        icon={User}
        title="No employee record linked"
        description="This login isn't linked to an employee profile, so self-service pages aren't available."
        className="py-24"
      />
    );
  return <>{children}</>;
}
