/**
 * Attendance → Holiday calendar: the year at a glance. A date in the calendar is a paid
 * holiday (H) in attendance and payroll; any other date is a normal working day.
 */
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormDialog, type FieldDef } from "@/components/common/form";
import { ErrorState, LoadingState, Section } from "@/components/common/page";
import { useConfirm } from "@/components/common/confirm";
import { db, f } from "@/data";
import type { Holiday } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { HOLIDAY_TYPES, WEEKDAYS } from "@/lib/constants";
import { daysInMonth, fmtDate, fmtMonth, todayISO, weekday } from "@/lib/format";
import { cn } from "@/lib/utils";

type Editing = { holiday: Holiday | null; date: string };

const pad = (n: number) => String(n).padStart(2, "0");

export function HolidayCalendar() {
  const { company, can } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const [year, setYear] = useState(Number(todayISO().slice(0, 4)));
  const [editing, setEditing] = useState<Editing | null>(null);
  const q = useRows("holidays", { filters: [f.gte("date", `${year}-01-01`), f.lte("date", `${year}-12-31`)], order: [{ col: "date" }] });
  const canAdd = can("settings", "add");
  const canEdit = can("settings", "edit");
  const canDelete = can("settings", "delete");
  const offs = company?.settings.weekly_offs ?? [0];
  const today = todayISO();

  const byDate = useMemo(() => {
    const m = new Map<string, Holiday[]>();
    for (const h of q.rows) m.set(h.date, [...(m.get(h.date) ?? []), h]);
    return m;
  }, [q.rows]);

  const save = useAction(
    async (v: { id: string | null; name: string; date: string; type: Holiday["type"]; branch_id: string | null; description: string | null }) => {
      const row = { name: v.name.trim(), date: v.date, type: v.type, branch_id: v.branch_id || null, description: v.description || null };
      if (v.id) return db.update("holidays", v.id, row);
      const same = (await db.list("holidays", { filters: [f.eq("date", v.date)] })).rows.find((h) => (h.branch_id ?? null) === row.branch_id);
      if (same) throw new Error(`${fmtDate(v.date)} is already a holiday (${same.name}).`);
      return (await db.insert("holidays", [row]))[0];
    },
    { success: (_, v) => (v.id ? "Holiday updated" : `${v.name} added on ${fmtDate(v.date)} – it is a holiday in attendance now`) },
  );
  const remove = useAction((h: Holiday) => db.remove("holidays", h.id), { success: () => "Holiday removed – that date is a working day now" });

  const onRemove = async (h: Holiday) => {
    if (!(await confirm({ title: `Remove ${h.name}?`, description: `${fmtDate(h.date, "long")} becomes a normal working day: attendance and payroll count it like any other day.`, confirmText: "Remove holiday", destructive: true }))) return false;
    await remove.mutateAsync(h);
    return true;
  };

  const openDay = (date: string) => {
    const h = byDate.get(date)?.[0] ?? null;
    if (h ? canEdit || canDelete : canAdd) setEditing({ holiday: h, date });
  };

  const fields: FieldDef[] = [
    { name: "name", label: "Holiday name", type: "text", required: true, placeholder: "e.g. Diwali" },
    { name: "date", label: "Date", type: "date", required: true },
    { name: "type", label: "Type", type: "select", required: true, options: HOLIDAY_TYPES },
    { name: "branch_id", label: "Applies to", type: "select", options: L.branchOptions, noneLabel: "All branches" },
  ];

  return (
    <Section
      title={`Holiday calendar ${year}`}
      description={
        <>
          A date in this calendar is a paid holiday (H) in attendance and payroll. A date that is not here is a normal working day.{" "}
          {canAdd ? <span className="font-medium text-foreground">Click a date to add or change a holiday.</span> : "Only people who can change company settings can edit it."}
        </>
      }
      actions={
        <div className="flex items-center gap-1.5">
          <Button size="icon-sm" variant="outline" aria-label="Previous year" onClick={() => setYear((y) => y - 1)}>
            <ChevronLeft />
          </Button>
          <span className="w-12 text-center text-sm font-semibold tabular">{year}</span>
          <Button size="icon-sm" variant="outline" aria-label="Next year" onClick={() => setYear((y) => y + 1)}>
            <ChevronRight />
          </Button>
          {canAdd && (
            <Button size="sm" className="ml-2" onClick={() => setEditing({ holiday: null, date: year === Number(today.slice(0, 4)) ? today : `${year}-01-01` })}>
              <Plus /> Add holiday
            </Button>
          )}
        </div>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <LoadingState />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {Array.from({ length: 12 }, (_, i) => {
              const ym = `${year}-${pad(i + 1)}`;
              const first = `${ym}-01`;
              const lead = weekday(first);
              const n = daysInMonth(first);
              const monthHolidays = q.rows.filter((h) => h.date.startsWith(ym));
              return (
                <div key={ym} className="rounded-xl border p-3">
                  <p className="mb-2 text-sm font-semibold">{fmtMonth(first, true)}</p>
                  <div className="grid grid-cols-7 gap-0.5 text-center text-[10px]">
                    {"SMTWTFS".split("").map((d, k) => (
                      <span key={k} className={cn("py-0.5 font-medium text-muted-foreground", offs.includes(k) && "text-red-400")}>
                        {d}
                      </span>
                    ))}
                    {Array.from({ length: lead }, (_, k) => (
                      <span key={`b${k}`} />
                    ))}
                    {Array.from({ length: n }, (_, k) => {
                      const date = `${ym}-${pad(k + 1)}`;
                      const hs = byDate.get(date);
                      const off = offs.includes(weekday(date));
                      const clickable = hs ? canEdit || canDelete : canAdd;
                      const title = hs ? `${fmtDate(date)} · ${hs.map((h) => h.name + (h.branch_id ? ` (${L.branch(h.branch_id)})` : "")).join(", ")}` : `${fmtDate(date)} · ${off ? "Weekly off" : "Working day"}${canAdd ? " · click to add a holiday" : ""}`;
                      return (
                        <button
                          key={date}
                          type="button"
                          disabled={!clickable}
                          title={title}
                          aria-label={title}
                          onClick={() => openDay(date)}
                          className={cn(
                            "h-7 rounded-md text-xs tabular transition",
                            hs ? "bg-red-500 font-semibold text-white" : off ? "bg-muted text-muted-foreground" : "hover:bg-primary/10",
                            date === today && "ring-2 ring-primary ring-offset-1",
                            clickable ? "cursor-pointer" : "cursor-default",
                            clickable && hs && "hover:bg-red-600",
                          )}
                        >
                          {k + 1}
                        </button>
                      );
                    })}
                  </div>
                  <ul className="mt-2 min-h-5 space-y-0.5 text-xs">
                    {monthHolidays.map((h) => (
                      <li key={h.id} className="flex gap-1.5">
                        <span className="w-5 shrink-0 font-semibold text-red-600 tabular">{Number(h.date.slice(8))}</span>
                        <span className="truncate">{h.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border">
            <div className="border-b px-3 py-2.5">
              <p className="text-sm font-semibold">{q.rows.length} holiday(s) in {year}</p>
              <p className="text-xs text-muted-foreground">Weekly off: {offs.map((d) => WEEKDAYS[d]).join(", ") || "none"}</p>
            </div>
            {q.rows.length ? (
              <ul className="max-h-[70vh] divide-y overflow-y-auto">
                {q.rows.map((h) => (
                  <li key={h.id} className="flex items-center gap-2 px-3 py-2">
                    <button type="button" className="min-w-0 flex-1 text-left disabled:cursor-default" disabled={!canEdit} onClick={() => setEditing({ holiday: h, date: h.date })}>
                      <p className="truncate text-sm font-medium">{h.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {fmtDate(h.date)} · {WEEKDAYS[weekday(h.date)]}
                        {h.branch_id ? ` · ${L.branch(h.branch_id)}` : ""}
                      </p>
                    </button>
                    {canDelete && (
                      <Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-red-600" aria-label={`Remove ${h.name}`} disabled={remove.isPending} onClick={() => void onRemove(h)}>
                        <Trash2 />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 py-8 text-center text-sm text-muted-foreground">No holidays in {year}. Every day except the weekly off is a working day.</p>
            )}
          </div>
        </div>
      )}

      <FormDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.holiday ? "Edit holiday" : "Add holiday"}
        description={editing?.holiday ? `${fmtDate(editing.holiday.date, "long")} is a holiday.` : "Attendance shows this date as H (paid holiday) for everyone it applies to."}
        fields={fields}
        initial={
          editing?.holiday
            ? { name: editing.holiday.name, date: editing.holiday.date, type: editing.holiday.type, branch_id: editing.holiday.branch_id ?? "" }
            : { name: "", date: editing?.date ?? "", type: "festival", branch_id: "" }
        }
        submitText={editing?.holiday ? "Save holiday" : "Add holiday"}
        onSubmit={(v) => save.mutateAsync({ id: editing?.holiday?.id ?? null, name: String(v.name ?? ""), date: String(v.date), type: v.type, branch_id: v.branch_id || null, description: editing?.holiday?.description ?? null })}
        after={() =>
          editing?.holiday && canDelete ? (
            <div className="mt-4 flex items-center justify-between rounded-lg border border-red-200 bg-red-50/50 px-3 py-2 dark:border-red-500/20 dark:bg-red-500/5">
              <p className="text-xs text-muted-foreground">Not a holiday after all? It becomes a working day.</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-red-600 hover:text-red-700"
                disabled={remove.isPending}
                onClick={async () => {
                  if (editing?.holiday && (await onRemove(editing.holiday))) setEditing(null);
                }}
              >
                {remove.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />} Remove holiday
              </Button>
            </div>
          ) : null
        }
      />
    </Section>
  );
}
