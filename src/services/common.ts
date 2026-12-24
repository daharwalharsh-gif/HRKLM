import { db, f, type DirectoryEntry } from "@/data";
import type { AppNotification, AppUser, Company, Employee, ModuleKey, PermissionAction, WorkflowKey, WorkflowSettings } from "@/data/types";
import { WORKFLOW_DEFINITIONS } from "@/lib/constants";

/** The signed-in actor, passed from useAuth() into services. */
export interface Actor {
  user: AppUser;
  employee: Employee | null;
  company: Company;
}

export async function workflowSettings(key: WorkflowKey): Promise<WorkflowSettings & { __active: boolean }> {
  const def = WORKFLOW_DEFINITIONS.find((w) => w.key === key)!;
  const { rows } = await db.list("workflows", { filters: [f.eq("key", key)] });
  const wf = rows[0];
  return { ...def.settings, ...(wf?.settings ?? {}), __active: wf?.is_active ?? true };
}

export async function notifyUsers(userIds: (string | null | undefined)[], n: { title: string; message?: string; type?: AppNotification["type"]; link?: string }) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  await db.insert(
    "notifications",
    ids.map((user_id) => ({ user_id, title: n.title, message: n.message ?? null, type: n.type ?? "info", link: n.link ?? null, is_read: false })),
    { returning: false },
  );
}

/** Active users whose role grants `module.action` with company-wide scope (e.g. HR approvers). */
export async function usersWithPermission(module: ModuleKey, action: PermissionAction, companyScopeOnly = true): Promise<AppUser[]> {
  const [users, roles, perms] = await Promise.all([
    db.list("users", { filters: [f.eq("is_active", true)] }),
    db.list("roles"),
    db.list("permissions", { filters: [f.eq("module", module)] }),
  ]);
  const okRoles = new Set(
    perms.rows
      .filter((p) => p[`can_${action}` as const])
      .map((p) => p.role_id)
      .filter((rid) => !companyScopeOnly || roles.rows.find((r) => r.id === rid)?.scope === "company"),
  );
  return users.rows.filter((u) => okRoles.has(u.role_id));
}

export async function directory(): Promise<DirectoryEntry[]> {
  return db.rpc<DirectoryEntry[]>("employee_directory");
}

/** user id of an employee (if they have a login). */
export async function userOfEmployee(employeeId: string | null | undefined): Promise<string | null> {
  if (!employeeId) return null;
  const d = await directory();
  return d.find((e) => e.id === employeeId)?.user_id ?? null;
}

export async function notifyEmployee(employeeId: string | null | undefined, n: Parameters<typeof notifyUsers>[1]) {
  const uid = await userOfEmployee(employeeId);
  if (uid) await notifyUsers([uid], n);
}

export async function notifyPermission(module: ModuleKey, action: PermissionAction, n: Parameters<typeof notifyUsers>[1], exceptUserId?: string) {
  const users = await usersWithPermission(module, action);
  await notifyUsers(
    users.map((u) => u.id).filter((id) => id !== exceptUserId),
    n,
  );
}

export const safeFileName = (name: string) => name.replace(/[^\w.\-]+/g, "_").slice(-80);
