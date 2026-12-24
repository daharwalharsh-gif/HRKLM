import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loadRegister, type RegisterFilters } from "@/services/el";

/** The EL register for a year (merged stored months + attendance + approved leave). */
export function useElRegister(year: number, filters: RegisterFilters = {}, enabled = true) {
  const { company } = useAuth();
  return useQuery({
    // "leave_register" first so useAction's global invalidation and table-keyed refreshes both reach it.
    queryKey: ["leave_register", "el", company?.id, year, filters, company?.settings?.leave_policy, company?.settings?.attendance?.unmarked_as],
    queryFn: () => loadRegister(company!, year, filters),
    enabled: enabled && !!company,
    placeholderData: (prev) => prev,
  });
}
