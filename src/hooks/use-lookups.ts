import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { db, type DirectoryEntry } from "@/data";
import type { Branch, Department, Designation, Holiday, LeaveType, Role, Shift } from "@/data/types";

const STALE = 60_000;

/** Organisation masters + company-wide employee directory, cached and joined client-side. */
export function useLookups() {
  const departments = useQuery({ queryKey: ["departments", "lookup"], queryFn: () => db.list("departments", { order: [{ col: "name" }] }), staleTime: STALE });
  const designations = useQuery({ queryKey: ["designations", "lookup"], queryFn: () => db.list("designations", { order: [{ col: "name" }] }), staleTime: STALE });
  const branches = useQuery({ queryKey: ["branches", "lookup"], queryFn: () => db.list("branches", { order: [{ col: "name" }] }), staleTime: STALE });
  const shifts = useQuery({ queryKey: ["shifts", "lookup"], queryFn: () => db.list("shifts", { order: [{ col: "name" }] }), staleTime: STALE });
  const leaveTypes = useQuery({ queryKey: ["leave_types", "lookup"], queryFn: () => db.list("leave_types", { order: [{ col: "name" }] }), staleTime: STALE });
  const roles = useQuery({ queryKey: ["roles", "lookup"], queryFn: () => db.list("roles", { order: [{ col: "name" }] }), staleTime: STALE });
  const holidays = useQuery({ queryKey: ["holidays", "lookup"], queryFn: () => db.list("holidays", { order: [{ col: "date" }] }), staleTime: STALE });
  const directory = useQuery({ queryKey: ["employees", "directory"], queryFn: () => db.rpc<DirectoryEntry[]>("employee_directory"), staleTime: STALE });

  return useMemo(() => {
    const D = (departments.data?.rows ?? []) as Department[];
    const G = (designations.data?.rows ?? []) as Designation[];
    const B = (branches.data?.rows ?? []) as Branch[];
    const S = (shifts.data?.rows ?? []) as Shift[];
    const L = (leaveTypes.data?.rows ?? []) as LeaveType[];
    const R = (roles.data?.rows ?? []) as Role[];
    const H = (holidays.data?.rows ?? []) as Holiday[];
    const E = (directory.data ?? []) as DirectoryEntry[];
    const byId = <T extends { id: string }>(arr: T[]) => new Map(arr.map((x) => [x.id, x]));
    const dm = byId(D), gm = byId(G), bm = byId(B), sm = byId(S), lm = byId(L), rm = byId(R), em = byId(E);
    const userEmp = new Map(E.filter((e) => e.user_id).map((e) => [e.user_id!, e]));
    return {
      loading: departments.isLoading || directory.isLoading,
      departments: D,
      designations: G,
      branches: B,
      shifts: S,
      leaveTypes: L,
      roles: R,
      holidays: H,
      holidaySet: new Set(H.map((h) => h.date)),
      directory: E,
      dept: (id?: string | null) => (id ? dm.get(id)?.name ?? "—" : "—"),
      desig: (id?: string | null) => (id ? gm.get(id)?.name ?? "—" : "—"),
      branch: (id?: string | null) => (id ? bm.get(id)?.name ?? "—" : "—"),
      shift: (id?: string | null) => (id ? sm.get(id) ?? null : null),
      leaveType: (id?: string | null) => (id ? lm.get(id) ?? null : null),
      role: (id?: string | null) => (id ? rm.get(id) ?? null : null),
      emp: (id?: string | null) => (id ? em.get(id) ?? null : null),
      empName: (id?: string | null) => (id ? em.get(id)?.full_name ?? "—" : "—"),
      empByUser: (userId?: string | null) => (userId ? userEmp.get(userId) ?? null : null),
      deptOptions: D.filter((d) => d.is_active).map((d) => ({ value: d.id, label: d.name })),
      desigOptions: G.filter((d) => d.is_active).map((d) => ({ value: d.id, label: d.name })),
      branchOptions: B.filter((d) => d.is_active).map((d) => ({ value: d.id, label: d.name })),
      shiftOptions: S.filter((d) => d.is_active).map((d) => ({ value: d.id, label: `${d.name} (${d.start_time}–${d.end_time})` })),
      leaveTypeOptions: L.filter((d) => d.is_active).map((d) => ({ value: d.id, label: d.name })),
      roleOptions: R.map((r) => ({ value: r.id, label: r.name })),
    };
  }, [departments.data, designations.data, branches.data, shifts.data, leaveTypes.data, roles.data, holidays.data, directory.data, departments.isLoading, directory.isLoading]);
}

export type Lookups = ReturnType<typeof useLookups>;
