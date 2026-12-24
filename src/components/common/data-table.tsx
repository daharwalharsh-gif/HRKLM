import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState } from "./page";

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Value used for client-side sorting. */
  sort?: (row: T) => string | number | null | undefined;
  className?: string;
  headerClassName?: string;
  hidden?: boolean;
}

interface Props<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRowClick?: (row: T) => void;
  selectable?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (s: Set<string>) => void;
  empty?: { title: string; description?: ReactNode; action?: ReactNode; icon?: React.ComponentType<{ className?: string }> };
  /** Client-side pagination page size (default 25). Ignored when `server` is given. */
  pageSize?: number;
  /** Server-side pagination: rows are the current page. */
  server?: { page: number; pageSize: number; total: number; onPage: (p: number) => void; onPageSize?: (n: number) => void };
  className?: string;
  dense?: boolean;
  footer?: ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  onRowClick,
  selectable,
  selected,
  onSelectedChange,
  empty,
  pageSize: initialPageSize = 25,
  server,
  className,
  dense,
  footer,
}: Props<T>) {
  const cols = columns.filter((c) => !c.hidden);
  const [sort, setSort] = useState<{ key: string; asc: boolean } | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(initialPageSize);

  const sorted = useMemo(() => {
    if (!sort || server) return rows;
    const col = cols.find((c) => c.key === sort.key);
    if (!col?.sort) return rows;
    const get = col.sort;
    return [...rows].sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      if (av == null) return 1;
      if (bv == null) return -1;
      const c = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true });
      return sort.asc ? c : -c;
    });
  }, [rows, sort, cols, server]);

  const total = server ? server.total : sorted.length;
  const curPage = server ? server.page : page;
  const size = server ? server.pageSize : pageSize;
  const pages = Math.max(1, Math.ceil(total / size));
  const visible = server ? rows : sorted.slice(curPage * size, curPage * size + size);

  useEffect(() => {
    if (!server && page > 0 && page >= pages) setPage(pages - 1);
  }, [pages, page, server]);

  const goto = (p: number) => {
    const n = Math.max(0, Math.min(pages - 1, p));
    if (server) server.onPage(n);
    else setPage(n);
  };

  const keys = visible.map(rowKey);
  const allChecked = selectable && keys.length > 0 && keys.every((k) => selected?.has(k));
  const someChecked = selectable && keys.some((k) => selected?.has(k));
  const toggleAll = () => {
    const s = new Set(selected);
    if (allChecked) keys.forEach((k) => s.delete(k));
    else keys.forEach((k) => s.add(k));
    onSelectedChange?.(s);
  };
  const toggle = (k: string) => {
    const s = new Set(selected);
    if (s.has(k)) s.delete(k);
    else s.add(k);
    onSelectedChange?.(s);
  };

  if (error) return <ErrorState error={error} retry={onRetry} className="m-4" />;

  return (
    <div className={cn("w-full", className)}>
      <div className="scrollbar-thin overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              {selectable && (
                <TableHead className="w-10 pl-4">
                  <Checkbox checked={allChecked ? true : someChecked ? "indeterminate" : false} onCheckedChange={toggleAll} aria-label="Select all" />
                </TableHead>
              )}
              {cols.map((c) => (
                <TableHead key={c.key} className={cn("h-10 text-xs font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase first:pl-4", c.headerClassName)}>
                  {c.sort && !server ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 hover:text-foreground"
                      onClick={() => setSort((s) => (s?.key === c.key ? (s.asc ? { key: c.key, asc: false } : null) : { key: c.key, asc: true }))}
                    >
                      {c.header}
                      {sort?.key === c.key ? sort.asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-40" />}
                    </button>
                  ) : (
                    c.header
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && !rows.length
              ? Array.from({ length: 6 }).map((_, i) => (
                  <TableRow key={i}>
                    {selectable && <TableCell className="pl-4"><Skeleton className="size-4" /></TableCell>}
                    {cols.map((c) => (
                      <TableCell key={c.key} className="first:pl-4">
                        <Skeleton className="h-4 w-full max-w-[140px]" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              : visible.map((row) => {
                  const k = rowKey(row);
                  return (
                    <TableRow
                      key={k}
                      data-state={selected?.has(k) ? "selected" : undefined}
                      className={cn(onRowClick && "cursor-pointer", dense ? "[&>td]:py-1.5" : "[&>td]:py-2.5")}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                    >
                      {selectable && (
                        <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
                          <Checkbox checked={selected?.has(k) ?? false} onCheckedChange={() => toggle(k)} aria-label="Select row" />
                        </TableCell>
                      )}
                      {cols.map((c) => (
                        <TableCell key={c.key} className={cn("first:pl-4", c.className)}>
                          {c.cell(row)}
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })}
          </TableBody>
        </Table>
      </div>
      {!loading && !rows.length && <EmptyState title={empty?.title ?? "Nothing here yet"} description={empty?.description} action={empty?.action} icon={empty?.icon} />}
      {footer}
      {total > 0 && (total > size || server) && (
        <div className="flex flex-col items-center justify-between gap-3 border-t px-4 py-3 text-sm sm:flex-row">
          <p className="text-muted-foreground">
            Showing <span className="font-medium text-foreground">{curPage * size + 1}</span>–
            <span className="font-medium text-foreground">{Math.min(total, curPage * size + size)}</span> of <span className="font-medium text-foreground">{total}</span>
          </p>
          <div className="flex items-center gap-2">
            <Select
              value={String(size)}
              onValueChange={(v) => {
                if (server?.onPageSize) server.onPageSize(Number(v));
                else {
                  setPageSize(Number(v));
                  setPage(0);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-[116px]" aria-label="Rows per page">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[10, 25, 50, 100].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n} / page
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon-sm" onClick={() => goto(0)} disabled={curPage === 0} aria-label="First page"><ChevronsLeft /></Button>
            <Button variant="outline" size="icon-sm" onClick={() => goto(curPage - 1)} disabled={curPage === 0} aria-label="Previous page"><ChevronLeft /></Button>
            <span className="px-1 tabular">
              {curPage + 1} / {pages}
            </span>
            <Button variant="outline" size="icon-sm" onClick={() => goto(curPage + 1)} disabled={curPage >= pages - 1} aria-label="Next page"><ChevronRight /></Button>
            <Button variant="outline" size="icon-sm" onClick={() => goto(pages - 1)} disabled={curPage >= pages - 1} aria-label="Last page"><ChevronsRight /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
