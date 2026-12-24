import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { db, type ListOptions } from "@/data";
import type { TableName, UUID } from "@/data/types";

/** Paginated / filtered list with count. */
export function useList<T extends TableName>(table: T, opts: ListOptions = {}, enabled = true) {
  return useQuery({
    queryKey: [table, "list", opts],
    queryFn: () => db.list(table, opts),
    enabled,
    placeholderData: (prev) => prev,
  });
}

/** All rows (convenience). */
export function useRows<T extends TableName>(table: T, opts: ListOptions = {}, enabled = true) {
  const q = useList(table, opts, enabled);
  return { ...q, rows: q.data?.rows ?? [] };
}

export function useRow<T extends TableName>(table: T, id: UUID | null | undefined) {
  return useQuery({
    queryKey: [table, "row", id],
    queryFn: () => db.get(table, id!),
    enabled: !!id,
  });
}

/**
 * Wrap a service call with toast feedback and global cache invalidation.
 * Every workflow touches several modules, so we refresh everything on success —
 * this keeps all interconnected screens consistent.
 */
export function useAction<A, R>(
  fn: (args: A) => Promise<R>,
  opts: { success?: string | ((r: R, a: A) => string); onSuccess?: (r: R, a: A) => void; silent?: boolean } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (r, a) => {
      await db.flush?.(); // saved before we say so
      await qc.invalidateQueries();
      if (opts.success && !opts.silent) toast.success(typeof opts.success === "function" ? opts.success(r, a) : opts.success);
      opts.onSuccess?.(r, a);
    },
    onError: (e: Error) => {
      toast.error(e.message || "Something went wrong");
    },
  });
}

export function useInvalidateAll() {
  const qc = useQueryClient();
  return async () => {
    await db.flush?.();
    await qc.invalidateQueries();
  };
}
