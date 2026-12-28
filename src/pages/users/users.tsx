import { useEffect, useMemo, useState } from "react";
import { KeyRound, Loader2, Lock, MoreHorizontal, Plus, Save, ShieldCheck, Trash2, UserCheck, UserCog, UserPlus, UserX, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConfirm } from "@/components/common/confirm";
import { DataTable, type Column } from "@/components/common/data-table";
import { EmployeeAvatar, EmployeeCell } from "@/components/common/employee";
import { EmployeePicker, Field, FormDialog, SearchInput, SelectField } from "@/components/common/form";
import { ANY_PERIOD, PeriodFilter, inPeriod, type Period } from "@/components/common/period-filter";
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db, f } from "@/data";
import type { AppUser, ModuleKey, Permission, PermissionAction, Role, RoleScope } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { ACTIONS, labelOf, MODULES, ROLE_SCOPES } from "@/lib/constants";
import { fmtDateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { createLogin } from "@/services/employees";

type Flags = Record<PermissionAction, boolean>;
type Matrix = Record<ModuleKey, Flags>;

const emptyFlags = (): Flags => ({ view: false, add: false, edit: false, delete: false, approve: false, export: false });
const fromPerm = (p?: Permission): Flags =>
  p ? { view: p.can_view, add: p.can_add, edit: p.can_edit, delete: p.can_delete, approve: p.can_approve, export: p.can_export } : emptyFlags();
const toPerm = (x: Flags) => ({ can_view: x.view, can_add: x.add, can_edit: x.edit, can_delete: x.delete, can_approve: x.approve, can_export: x.export });

/* ------------------------------------------------------------------ */
/* Users                                                               */
/* ------------------------------------------------------------------ */

function CreateLoginDialog({ open, onOpenChange, roles }: { open: boolean; onOpenChange: (o: boolean) => void; roles: Role[] }) {
  const actor = useActor();
  const L = useLookups();
  const [linkEmployee, setLinkEmployee] = useState(true);
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [form, setForm] = useState({ email: "", full_name: "", password: "Welcome@123", role_id: "" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLinkEmployee(true);
      setEmployeeId(null);
      setError(null);
      setForm({ email: "", full_name: "", password: "Welcome@123", role_id: roles.find((r) => r.key === "employee")?.id ?? "" });
    }
  }, [open, roles]);

  const pickEmployee = (id: string | null) => {
    setEmployeeId(id);
    const e = L.emp(id);
    if (e) setForm((s) => ({ ...s, email: e.work_email ?? s.email, full_name: e.full_name }));
  };

  const create = useAction(
    async () => {
      const email = form.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address");
      if (form.password.length < 8) throw new Error("Password must be at least 8 characters");
      if (!form.role_id) throw new Error("Select a role");
      if (linkEmployee) {
        const e = L.emp(employeeId);
        if (!e) throw new Error("Select the employee to link");
        return createLogin(actor, { id: e.id, full_name: e.full_name }, { email, password: form.password, role_id: form.role_id });
      }
      if (!form.full_name.trim()) throw new Error("Enter the user's full name");
      return (await db.admin.createUser({ email, password: form.password, full_name: form.full_name.trim(), role_id: form.role_id, employee_id: null })).user_id;
    },
    { success: "Login created", onSuccess: () => onOpenChange(false) },
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !create.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create login</DialogTitle>
          <DialogDescription>Give an employee access to the self-service portal, or create an administrator login.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            create.mutate(undefined, { onError: (err) => setError(err.message) });
          }}
        >
          <label className="flex items-center justify-between rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
            <span>
              <span className="font-medium">Link to an employee record</span>
              <span className="block text-xs text-muted-foreground">Required for check-in, leave, payslips and other self-service</span>
            </span>
            <Switch checked={linkEmployee} onCheckedChange={setLinkEmployee} />
          </label>
          {linkEmployee ? (
            <Field label="Employee" required hint="Only employees without a login are listed.">
              <EmployeePicker value={employeeId} onChange={pickEmployee} filter={(e) => !e.user_id && ["active", "probation", "on_notice"].includes(e.status)} />
            </Field>
          ) : (
            <Field label="Full name" required>
              <Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
            </Field>
          )}
          <Field label="Login email" required>
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@company.com" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Initial password" required hint="Share securely; the user can change it after signing in.">
              <Input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            <Field label="Role" required>
              <SelectField value={form.role_id} onChange={(v) => setForm({ ...form, role_id: v })} options={roles.map((r) => ({ value: r.id, label: r.name }))} />
            </Field>
          </div>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />} Create login
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UsersTab({ users, roles, loading, error, refetch }: { users: AppUser[]; roles: Role[]; loading: boolean; error: unknown; refetch: () => void }) {
  const auth = useAuth();
  const confirm = useConfirm();
  const [search, setSearch] = useState("");
  const [roleF, setRoleF] = useState("");
  const [statusF, setStatusF] = useState("");
  const [login, setLogin] = useState<Period>(ANY_PERIOD);
  const [createOpen, setCreateOpen] = useState(false);
  const [roleFor, setRoleFor] = useState<AppUser | null>(null);
  const [pwFor, setPwFor] = useState<AppUser | null>(null);
  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);
  const canAdd = auth.can("users", "add") || auth.can("employees", "add");
  const canEdit = auth.can("users", "edit");

  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return users
      .filter((u) => !t || u.full_name.toLowerCase().includes(t) || u.email.toLowerCase().includes(t))
      .filter((u) => !roleF || u.role_id === roleF)
      .filter((u) => !statusF || (statusF === "active" ? u.is_active : !u.is_active))
      .filter((u) => inPeriod(u.last_login_at, login))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }, [users, search, roleF, statusF, login]);

  const setActive = useAction(({ u, active }: { u: AppUser; active: boolean }) => db.admin.setActive(u.id, active), {
    success: (_r, a) => `${a.u.full_name} ${a.active ? "activated" : "deactivated"}`,
  });
  const changeRole = useAction(
    async ({ u, role_id }: { u: AppUser; role_id: string }) => {
      if (u.id === auth.user?.id && roleById.get(u.role_id)?.key === "super_admin" && roleById.get(role_id)?.key !== "super_admin") {
        const supers = users.filter((x) => x.is_active && roleById.get(x.role_id)?.key === "super_admin");
        if (supers.length <= 1) throw new Error("You are the only Super Admin – assign another Super Admin first.");
      }
      return db.update("users", u.id, { role_id });
    },
    {
      success: "Role updated",
      onSuccess: (_r, a) => {
        if (a.u.id === auth.user?.id) void auth.reload();
      },
    },
  );
  const resetPw = useAction(({ u, password }: { u: AppUser; password: string }) => db.admin.setPassword(u.id, password), { success: (_r, a) => `Password reset for ${a.u.full_name}` });

  const columns: Column<AppUser>[] = [
    {
      key: "user",
      header: "User",
      sort: (u) => u.full_name,
      cell: (u) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <EmployeeAvatar name={u.full_name} photo={u.avatar_url} size={34} />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {u.full_name} {u.id === auth.user?.id && <span className="text-xs font-normal text-muted-foreground">(you)</span>}
            </p>
            <p className="truncate text-xs text-muted-foreground">{u.email}</p>
          </div>
        </div>
      ),
    },
    { key: "employee", header: "Linked employee", cell: (u) => (u.employee_id ? <EmployeeCell id={u.employee_id} size={28} /> : <span className="text-xs text-muted-foreground">Not linked</span>) },
    {
      key: "role",
      header: "Role",
      sort: (u) => roleById.get(u.role_id)?.name ?? "",
      cell: (u) => (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
          <ShieldCheck className="size-3.5" /> {roleById.get(u.role_id)?.name ?? "—"}
        </span>
      ),
    },
    { key: "status", header: "Status", sort: (u) => (u.is_active ? 1 : 0), cell: (u) => <StatusBadge status={u.is_active ? "active" : "inactive"} label={u.is_active ? "Active" : "Deactivated"} /> },
    {
      key: "login",
      header: "Last sign-in",
      sort: (u) => u.last_login_at ?? "",
      cell: (u) => <span className="text-xs whitespace-nowrap text-muted-foreground" title={fmtDateTime(u.last_login_at)}>{u.last_login_at ? timeAgo(u.last_login_at) : "Never"}</span>,
    },
    {
      key: "actions",
      header: "",
      className: "w-10 text-right",
      cell: (u) =>
        canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.full_name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setRoleFor(u)}>
                <UserCog /> Change role
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPwFor(u)}>
                <KeyRound /> Reset password
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {u.is_active ? (
                <DropdownMenuItem
                  variant="destructive"
                  disabled={u.id === auth.user?.id}
                  onClick={async () => {
                    if (await confirm({ title: `Deactivate ${u.full_name}?`, description: "They will be signed out and can no longer log in. Their records are kept.", confirmText: "Deactivate", destructive: true }))
                      setActive.mutate({ u, active: false });
                  }}
                >
                  <UserX /> Deactivate
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onClick={async () => {
                    if (await confirm({ title: `Reactivate ${u.full_name}?`, confirmText: "Activate" })) setActive.mutate({ u, active: true });
                  }}
                >
                  <UserCheck /> Activate
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ),
    },
  ];

  return (
    <>
      <Section
        title="User accounts"
        description={`${users.length} logins · ${users.filter((u) => u.is_active).length} active`}
        actions={
          canAdd && (
            <Button onClick={() => setCreateOpen(true)}>
              <UserPlus /> Create login
            </Button>
          )
        }
        contentClassName="p-0"
      >
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[1.3fr_1fr_1fr_auto]">
          <SearchInput value={search} onChange={setSearch} placeholder="Search name or email…" />
          <SelectField value={roleF} onChange={setRoleF} allLabel="All roles" options={roles.map((r) => ({ value: r.id, label: r.name }))} />
          <SelectField value={statusF} onChange={setStatusF} allLabel="All statuses" options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Deactivated" }]} />
          <PeriodFilter value={login} onChange={setLogin} noun="Last login" />
        </div>
        <DataTable columns={columns} rows={rows} rowKey={(u) => u.id} loading={loading} error={error} onRetry={refetch} empty={{ title: "No users match", icon: Users }} />
      </Section>

      <CreateLoginDialog open={createOpen} onOpenChange={setCreateOpen} roles={roles} />
      <FormDialog
        open={!!roleFor}
        onOpenChange={(o) => !o && setRoleFor(null)}
        title={`Change role – ${roleFor?.full_name ?? ""}`}
        description="Permissions take effect on the user's next page load."
        initial={{ role_id: roleFor?.role_id }}
        fields={[{ name: "role_id", label: "Role", type: "select", required: true, span: 2, options: roles.map((r) => ({ value: r.id, label: `${r.name} · ${labelOf(ROLE_SCOPES, r.scope)}` })) }]}
        onSubmit={(v) => changeRole.mutateAsync({ u: roleFor!, role_id: v.role_id })}
      />
      <FormDialog
        open={!!pwFor}
        onOpenChange={(o) => !o && setPwFor(null)}
        title={`Reset password – ${pwFor?.full_name ?? ""}`}
        initial={{ password: "" }}
        fields={[{ name: "password", label: "New password", type: "text", required: true, span: 2, hint: "At least 8 characters. Share it securely." }]}
        onSubmit={async (v) => {
          if (String(v.password).length < 8) {
            toast.error("Use at least 8 characters");
            throw new Error("short");
          }
          await resetPw.mutateAsync({ u: pwFor!, password: v.password });
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Roles & permissions                                                 */
/* ------------------------------------------------------------------ */

function RolesTab({ roles, users }: { roles: Role[]; users: AppUser[] }) {
  const auth = useAuth();
  const confirm = useConfirm();
  const perms = useRows("permissions");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0];
  const canEdit = auth.can("users", "edit");
  const locked = selected?.key === "super_admin" || !canEdit;

  const saved = useMemo<Matrix>(() => {
    const m = {} as Matrix;
    for (const mod of MODULES) m[mod.key] = fromPerm(perms.rows.find((p) => p.role_id === selected?.id && p.module === mod.key));
    return m;
  }, [perms.rows, selected?.id]);
  const [matrix, setMatrix] = useState<Matrix>(saved);
  const [scope, setScope] = useState<RoleScope>(selected?.scope ?? "self");
  useEffect(() => setMatrix(saved), [saved]);
  useEffect(() => setScope(selected?.scope ?? "self"), [selected?.id, selected?.scope]);
  const dirty = JSON.stringify(matrix) !== JSON.stringify(saved) || scope !== selected?.scope;

  const toggle = (mod: ModuleKey, a: PermissionAction, v: boolean) =>
    setMatrix((m) => {
      const row = { ...m[mod], [a]: v };
      if (a !== "view" && v) row.view = true; // any action implies view
      if (a === "view" && !v) for (const x of ACTIONS) row[x] = false;
      return { ...m, [mod]: row };
    });
  const toggleRow = (mod: ModuleKey) => {
    const all = ACTIONS.every((a) => matrix[mod][a]);
    setMatrix((m) => ({ ...m, [mod]: Object.fromEntries(ACTIONS.map((a) => [a, !all])) as Flags }));
  };
  const toggleCol = (a: PermissionAction) => {
    const all = MODULES.every((m) => matrix[m.key][a]);
    setMatrix((m) => {
      const out = { ...m };
      for (const mod of MODULES) {
        const row = { ...out[mod.key], [a]: !all };
        if (a !== "view" && !all) row.view = true;
        if (a === "view" && all) for (const x of ACTIONS) row[x] = false;
        out[mod.key] = row;
      }
      return out;
    });
  };

  const save = useAction(
    async () => {
      if (!selected) return;
      const changed = MODULES.filter((m) => JSON.stringify(matrix[m.key]) !== JSON.stringify(saved[m.key]));
      for (const m of changed) {
        const existing = perms.rows.find((p) => p.role_id === selected.id && p.module === m.key);
        if (existing) await db.update("permissions", existing.id, toPerm(matrix[m.key]));
        else await db.insert("permissions", [{ role_id: selected.id, module: m.key, ...toPerm(matrix[m.key]) }]);
      }
      if (scope !== selected.scope) await db.update("roles", selected.id, { scope });
      return changed.length;
    },
    {
      success: `Permissions saved for ${selected?.name ?? "role"}`,
      onSuccess: () => {
        if (selected?.id === auth.user?.role_id) void auth.reload();
      },
    },
  );

  const create = useAction(
    async (v: { name: string; key: string; description: string | null; scope: RoleScope; clone_from: string | null }) => {
      const key = (v.key || v.name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (roles.some((r) => r.key === key)) throw new Error(`A role with key "${key}" already exists`);
      const [role] = await db.insert("roles", [{ key, name: v.name, description: v.description, scope: v.scope, is_system: false }]);
      const src = perms.rows.filter((p) => p.role_id === v.clone_from);
      await db.insert(
        "permissions",
        MODULES.map((m) => ({ role_id: role.id, module: m.key, ...toPerm(fromPerm(src.find((p) => p.module === m.key))) })),
      );
      return role;
    },
    { success: (r) => `Role "${r.name}" created`, onSuccess: (r) => setSelectedId(r.id) },
  );

  const remove = useAction(
    async (r: Role) => {
      if (r.is_system) throw new Error("System roles cannot be deleted");
      if (users.some((u) => u.role_id === r.id)) throw new Error("Reassign this role's users before deleting it");
      await db.removeWhere("permissions", [f.eq("role_id", r.id)]);
      await db.remove("roles", r.id);
    },
    { success: "Role deleted", onSuccess: () => setSelectedId(null) },
  );

  if (perms.isLoading) return <LoadingState />;
  if (perms.error) return <ErrorState error={perms.error} retry={() => perms.refetch()} />;
  if (!selected) return <EmptyState title="No roles defined" />;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <Section
        title="Roles"
        description={`${roles.length} roles`}
        actions={
          auth.can("users", "add") && (
            <Button size="sm" variant="outline" onClick={() => setNewOpen(true)}>
              <Plus /> New role
            </Button>
          )
        }
        contentClassName="p-2"
      >
        <ul className="space-y-1">
          {roles.map((r) => {
            const count = users.filter((u) => u.role_id === r.id).length;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={cn("w-full rounded-lg px-3 py-2.5 text-left transition hover:bg-muted", selected.id === r.id && "bg-secondary ring-1 ring-brand-blue/30")}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{r.name}</span>
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular">{count}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    {labelOf(ROLE_SCOPES, r.scope)}
                    {r.is_system && <span className="rounded bg-muted px-1 text-[10px] font-semibold uppercase">System</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section
        title={
          <span className="flex items-center gap-2">
            {selected.name} {locked && selected.key === "super_admin" && <Lock className="size-3.5 text-muted-foreground" />}
          </span>
        }
        description={selected.description ?? undefined}
        actions={
          <>
            {!selected.is_system && auth.can("users", "delete") && (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={async () => {
                  if (await confirm({ title: `Delete role "${selected.name}"?`, description: "Its permission matrix is deleted too.", destructive: true, confirmText: "Delete" })) remove.mutate(selected);
                }}
              >
                <Trash2 /> Delete
              </Button>
            )}
            {!locked && (
              <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? <Loader2 className="animate-spin" /> : <Save />} Save
              </Button>
            )}
          </>
        }
        contentClassName="p-0"
      >
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-end">
          <Field label="Data scope" hint="How far this role's permissions reach across employees." className="sm:w-72">
            <SelectField value={scope} onChange={(v) => setScope(v as RoleScope)} options={ROLE_SCOPES} disabled={locked} />
          </Field>
          {selected.key === "super_admin" && (
            <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
              <Lock className="size-3.5" /> Super Admin always keeps full access and cannot be edited.
            </p>
          )}
        </div>
        <div className="scrollbar-thin overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground uppercase">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Module</th>
                {ACTIONS.map((a) => (
                  <th key={a} className="px-2 py-2.5 text-center font-semibold">
                    <button type="button" disabled={locked} onClick={() => toggleCol(a)} className="uppercase hover:text-foreground disabled:hover:text-muted-foreground" title={`Toggle ${a} for all modules`}>
                      {a}
                    </button>
                  </th>
                ))}
                <th className="px-2 py-2.5 text-center font-semibold">All</th>
              </tr>
            </thead>
            <tbody>
              {MODULES.map((m) => {
                const row = matrix[m.key];
                const all = ACTIONS.every((a) => row[a]);
                const some = ACTIONS.some((a) => row[a]);
                return (
                  <tr key={m.key} className="border-t hover:bg-muted/30">
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{m.label}</p>
                      <p className="text-xs text-muted-foreground">{m.description}</p>
                    </td>
                    {ACTIONS.map((a) => (
                      <td key={a} className="px-2 py-2.5 text-center">
                        <Checkbox checked={row[a]} disabled={locked} onCheckedChange={(v) => toggle(m.key, a, v === true)} aria-label={`${m.label}: ${a}`} />
                      </td>
                    ))}
                    <td className="px-2 py-2.5 text-center">
                      <Checkbox checked={all ? true : some ? "indeterminate" : false} disabled={locked} onCheckedChange={() => toggleRow(m.key)} aria-label={`${m.label}: all actions`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <FormDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        title="New role"
        description="Start from an existing role's permissions and adjust the matrix afterwards."
        initial={{ scope: "self", clone_from: roles.find((r) => r.key === "employee")?.id ?? null }}
        fields={[
          { name: "name", label: "Role name", type: "text", required: true },
          { name: "key", label: "Key (optional)", type: "text", placeholder: "auto from name" },
          { name: "scope", label: "Data scope", type: "select", required: true, options: ROLE_SCOPES },
          { name: "clone_from", label: "Copy permissions from", type: "select", options: roles.map((r) => ({ value: r.id, label: r.name })), noneLabel: "Start empty" },
          { name: "description", label: "Description", type: "textarea", span: 2 },
        ]}
        onSubmit={(v) => create.mutateAsync(v as never)}
      />
    </div>
  );
}

export function UsersRolesPage() {
  const users = useRows("users", { order: [{ col: "full_name" }] });
  const roles = useRows("roles", { order: [{ col: "name" }] });
  const L = useLookups();
  const withoutLogin = L.directory.filter((e) => !e.user_id && ["active", "probation", "on_notice"].includes(e.status)).length;

  return (
    <div>
      <PageHeader title="Users & Roles" description="Login accounts, roles and the permission matrix behind every screen." icon={ShieldCheck} />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total logins" value={users.rows.length} icon={Users} loading={users.isLoading} />
        <StatCard label="Active" value={users.rows.filter((u) => u.is_active).length} icon={UserCheck} tone="green" loading={users.isLoading} />
        <StatCard label="Deactivated" value={users.rows.filter((u) => !u.is_active).length} icon={UserX} tone="red" loading={users.isLoading} />
        <StatCard label="Employees without login" value={withoutLogin} icon={UserPlus} tone="amber" loading={L.loading} />
      </div>
      <Tabs defaultValue="users">
        <TabsList className="mb-4">
          <TabsTrigger value="users">
            <Users /> Users
          </TabsTrigger>
          <TabsTrigger value="roles">
            <ShieldCheck /> Roles & permissions
          </TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTab users={users.rows} roles={roles.rows} loading={users.isLoading || roles.isLoading} error={users.error || roles.error} refetch={() => void users.refetch()} />
        </TabsContent>
        <TabsContent value="roles">{roles.isLoading ? <LoadingState /> : <RolesTab roles={roles.rows} users={users.rows} />}</TabsContent>
      </Tabs>
    </div>
  );
}
