import { NavLink } from "react-router";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { APP_NAME } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NAV, type NavGroup } from "./nav";

export function useNav(): NavGroup[] {
  const { can, employee, isSelfOnly } = useAuth();
  return NAV.map((g) => ({
    ...g,
    items: g.items.filter((i) => {
      if (i.self) return !!employee;
      if (i.to === "/") return true;
      if (isSelfOnly) return false;
      return i.module ? can(i.module, "view") : true;
    }),
  })).filter((g) => g.items.length);
}

export function Logo({ collapsed }: { collapsed?: boolean }) {
  const { company } = useAuth();
  return (
    <div className="flex items-center gap-2.5">
      <div className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15">
        <svg viewBox="0 0 64 64" className="size-6">
          <path d="M18 46V18h6v11l11-11h8L31 30l13 16h-8l-9.5-12L24 36.5V46z" fill="#fff" />
          <circle cx="48" cy="18" r="5" fill="#60a5fa" />
        </svg>
      </div>
      {!collapsed && (
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[15px] font-semibold text-white">{company?.name ?? APP_NAME.split(" ")[0]} HRMS</p>
          <p className="truncate text-[11px] text-sidebar-muted">People operations suite</p>
        </div>
      )}
    </div>
  );
}

export function SidebarNav({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const groups = useNav();
  return (
    <nav className="scrollbar-thin flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {groups.map((g) => (
        <div key={g.label}>
          {!collapsed && <p className="mb-1.5 px-2 text-[10.5px] font-semibold tracking-[0.08em] text-sidebar-muted/80 uppercase">{g.label}</p>}
          <ul className="space-y-0.5">
            {g.items.map((i) => {
              const link = (
                <NavLink
                  to={i.to}
                  end={i.to === "/"}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      "group flex items-center gap-3 rounded-lg px-2.5 py-2 text-[13.5px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-hover hover:text-white",
                      isActive && "bg-sidebar-active text-white shadow-md shadow-blue-950/40 hover:bg-sidebar-active",
                      collapsed && "justify-center px-0",
                    )
                  }
                >
                  <i.icon className="size-[18px] shrink-0" />
                  {!collapsed && <span className="truncate">{i.label}</span>}
                  {!collapsed && i.highlight && <span className="ml-auto rounded-full bg-white/15 px-1.5 py-px text-[10px] font-semibold text-white">Core</span>}
                </NavLink>
              );
              return (
                <li key={i.to}>
                  {collapsed ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{link}</TooltipTrigger>
                      <TooltipContent side="right">{i.label}</TooltipContent>
                    </Tooltip>
                  ) : (
                    link
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  return (
    <aside
      className={cn(
        "no-print sticky top-0 hidden h-screen shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:flex",
        collapsed ? "w-[4.5rem]" : "w-[16.25rem]",
      )}
    >
      <div className={cn("flex h-16 items-center border-b border-sidebar-border px-4", collapsed && "justify-center px-0")}>
        <Logo collapsed={collapsed} />
      </div>
      <SidebarNav collapsed={collapsed} />
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center justify-center gap-2 border-t border-sidebar-border py-3 text-xs text-sidebar-muted hover:text-white"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
      </button>
    </aside>
  );
}
