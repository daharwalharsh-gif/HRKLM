import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { db } from "@/data";
import type { AppUser, Company, Employee, ModuleKey, Permission, PermissionAction, Role } from "@/data/types";
import { logAudit } from "@/services/audit";

export interface AuthState {
  status: "loading" | "signed_out" | "needs_setup" | "ready";
  user: AppUser | null;
  role: Role | null;
  company: Company | null;
  employee: Employee | null;
  permissions: Map<string, Permission>;
  error: string | null;
}

interface AuthApi extends AuthState {
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  reload(): Promise<void>;
  can(module: ModuleKey, action?: PermissionAction): boolean;
  /** Users who can see salary / bank details. */
  canSeeSalary: boolean;
  isSelfOnly: boolean;
}

const Ctx = createContext<AuthApi | null>(null);

const EMPTY: AuthState = { status: "loading", user: null, role: null, company: null, employee: null, permissions: new Map(), error: null };

async function loadProfile(userId: string): Promise<Omit<AuthState, "status" | "error"> | null> {
  const user = await db.get("users", userId);
  if (!user) return null;
  const [role, company, perms, employee] = await Promise.all([
    db.get("roles", user.role_id),
    db.get("companies", user.company_id),
    db.list("permissions", { filters: [{ col: "role_id", op: "eq", value: user.role_id }] }),
    user.employee_id ? db.get("employees", user.employee_id) : Promise.resolve(null),
  ]);
  const permissions = new Map<string, Permission>();
  for (const p of perms.rows) permissions.set(p.module, p);
  return { user, role, company, employee, permissions };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(EMPTY);
  const qc = useQueryClient();

  const hydrate = useCallback(async () => {
    try {
      const session = await db.auth.getSession();
      if (!session) {
        setState({ ...EMPTY, status: "signed_out" });
        return;
      }
      const profile = await loadProfile(session.userId);
      if (!profile) {
        setState({ ...EMPTY, status: "needs_setup" });
        return;
      }
      if (!profile.user?.is_active) {
        await db.auth.signOut();
        setState({ ...EMPTY, status: "signed_out", error: "Your account is deactivated." });
        return;
      }
      setState({ ...profile, status: "ready", error: null });
    } catch (e) {
      setState({ ...EMPTY, status: "signed_out", error: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    void hydrate();
    return db.auth.onChange(() => void hydrate());
  }, [hydrate]);

  const api = useMemo<AuthApi>(() => {
    const can = (module: ModuleKey, action: PermissionAction = "view") => {
      const p = state.permissions.get(module);
      return !!p && !!p[`can_${action}` as const];
    };
    return {
      ...state,
      can,
      canSeeSalary: can("payroll", "view"),
      isSelfOnly: state.role?.scope === "self",
      async signIn(email, password) {
        const s = await db.auth.signIn(email, password);
        qc.clear();
        const profile = await loadProfile(s.userId);
        if (profile?.user) {
          await db.update("users", profile.user.id, { last_login_at: new Date().toISOString() }).catch(() => undefined);
          await logAudit("login", "users", profile.user.id, null, `${profile.user.full_name} signed in`).catch(() => undefined);
        }
        await hydrate();
      },
      async signOut() {
        await db.auth.signOut();
        qc.clear();
        setState({ ...EMPTY, status: "signed_out" });
      },
      reload: hydrate,
    };
  }, [state, hydrate, qc]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

/** The signed-in actor for service calls (assumes status === "ready"). */
export function useActor() {
  const a = useAuth();
  return { user: a.user!, employee: a.employee, company: a.company! };
}
