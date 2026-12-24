import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Search } from "lucide-react";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { EmployeeAvatar } from "@/components/common/employee";
import { useAuth } from "@/hooks/use-auth";
import { useLookups } from "@/hooks/use-lookups";
import { useNav } from "./sidebar";

export function CommandSearch() {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const groups = useNav();
  const { can } = useAuth();
  const L = useLookups();
  const canEmployees = can("employees", "view");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (to: string) => {
    setOpen(false);
    nav(to);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-full max-w-md items-center gap-2 rounded-lg border bg-muted/40 px-3 text-sm text-muted-foreground transition hover:bg-muted"
      >
        <Search className="size-4" />
        <span className="hidden truncate sm:inline">Search employees, pages…</span>
        <kbd className="ml-auto hidden rounded border bg-background px-1.5 py-0.5 font-mono text-[10px] sm:inline">Ctrl K</kbd>
      </button>
      <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Search employees and pages">
        <CommandInput placeholder="Type a name, employee ID or page…" />
        <CommandList>
          <CommandEmpty>No results.</CommandEmpty>
          {canEmployees && (
            <CommandGroup heading="Employees">
              {L.directory.slice(0, 400).map((e) => (
                <CommandItem key={e.id} value={`${e.full_name} ${e.employee_code} ${L.dept(e.department_id)}`} onSelect={() => go(`/employees/${e.id}`)}>
                  <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={24} />
                  <span className="truncate">{e.full_name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{e.employee_code}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandSeparator />
          {groups.map((g) => (
            <CommandGroup key={g.label} heading={g.label}>
              {g.items.map((i) => (
                <CommandItem key={i.to} value={`${g.label} ${i.label}`} onSelect={() => go(i.to)}>
                  <i.icon /> {i.label}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandDialog>
    </>
  );
}
