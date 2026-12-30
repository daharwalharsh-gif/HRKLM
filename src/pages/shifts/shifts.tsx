import { useEffect, useMemo, useState } from "react";
import { Clock4, Coffee, Loader2, Pencil, Plus, RefreshCw, Timer, Trash2, UserCog, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import { useConfirm } from "@/components/common/confirm";
import { EmployeeAvatar } from "@/components/common/employee";
import { Field, SearchInput, SelectField } from "@/components/common/form";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { db } from "@/data";
import type { Shift } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { useAction, useRows } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { halfDayWindowsLabel } from "@/lib/attendance";
import { ACTIVE_STATUSES, WEEKDAYS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { recalcShiftAttendance } from "@/services/attendance";

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : "");
const hhmmOrValue = (v: unknown) => (typeof v === "string" && /^\d\d:\d\d/.test(v) ? v.slice(0, 5) : v ?? null);

function durationLabel(s: Pick<Shift, "start_time" | "end_time">) {
  const [ah, am] = hhmm(s.start_time).split(":").map(Number);
  const [bh, bm] = hhmm(s.end_time).split(":").map(Number);
  let mins = bh * 60 + bm - (ah * 60 + am);
  if (mins <= 0) mins += 24 * 60;
  return `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
}

interface ShiftForm {
  name: string;
  code: string;
  start_time: string;
  end_time: string;
  break_minutes: string;
  grace_minutes: string;
  full_day_hours: string;
  half_day_hours: string;
  hd_in_from: string;
  hd_in_to: string;
  hd_out_from: string;
  hd_out_to: string;
  is_night_shift: boolean;
  weekly_offs: number[];
  color: string;
  is_active: boolean;
}

const EMPTY: ShiftForm = {
  name: "", code: "", start_time: "09:30", end_time: "18:30", break_minutes: "60", grace_minutes: "15", full_day_hours: "8", half_day_hours: "4",
  hd_in_from: "", hd_in_to: "", hd_out_from: "", hd_out_to: "",
  is_night_shift: false, weekly_offs: [], color: "#2563eb", is_active: true,
};

export function ShiftsPage() {
  const { can, company } = useAuth();
  const L = useLookups();
  const confirm = useConfirm();
  const q = useRows("shifts", { order: [{ col: "start_time" }] });
  const [editing, setEditing] = useState<Shift | "new" | null>(null);
  const [assignFor, setAssignFor] = useState<string | null | "">(null);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of L.directory) if (e.shift_id && (ACTIVE_STATUSES as readonly string[]).includes(e.status)) m.set(e.shift_id, (m.get(e.shift_id) ?? 0) + 1);
    return m;
  }, [L.directory]);
  const unassigned = L.directory.filter((e) => !e.shift_id && (ACTIVE_STATUSES as readonly string[]).includes(e.status)).length;

  const del = useAction((id: string) => db.remove("shifts", id), { success: "Shift deleted" });
  const recalc = useAction((id: string) => recalcShiftAttendance(company!, id), { success: (r) => recalcMessage(r) });
  const companyOffs = (company?.settings.weekly_offs ?? [0]).map((d) => WEEKDAYS[d].slice(0, 3)).join(", ");

  return (
    <div>
      <PageHeader
        icon={Clock4}
        title="Shift Management"
        description="Define working hours, grace periods and weekly offs. Shifts drive late marks, half days and payable days."
        actions={
          <>
            {can("employees", "edit") && (
              <Button variant="outline" onClick={() => setAssignFor("")}>
                <UserCog /> Assign shift
              </Button>
            )}
            {can("shifts", "add") && (
              <Button onClick={() => setEditing("new")}>
                <Plus /> New shift
              </Button>
            )}
          </>
        }
      />

      {unassigned > 0 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
          <span>{unassigned} active employee(s) have no shift — late marks can't be calculated for them.</span>
          {can("employees", "edit") && (
            <Button size="sm" variant="outline" onClick={() => setAssignFor("")}>Assign now</Button>
          )}
        </div>
      )}

      {q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <LoadingState />
      ) : !q.rows.length ? (
        <EmptyState icon={Clock4} title="No shifts yet" description="Create your first shift to start tracking late arrivals and working hours." action={can("shifts", "add") && <Button onClick={() => setEditing("new")}><Plus /> New shift</Button>} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {q.rows.map((s) => (
            <Card key={s.id} className={cn("card-hover gap-0 overflow-hidden py-0 shadow-xs", !s.is_active && "opacity-60")}>
              <div className="h-1.5" style={{ background: s.color ?? "#2563eb" }} />
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-base font-semibold">{s.name}</h3>
                      {s.code && <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{s.code}</span>}
                    </div>
                    <p className="mt-1 text-2xl font-semibold tracking-tight tabular">
                      {hhmm(s.start_time)} <span className="text-muted-foreground">–</span> {hhmm(s.end_time)}
                    </p>
                    <p className="text-xs text-muted-foreground">{durationLabel(s)} span</p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    {s.is_night_shift && <StatusBadge status="info" label="Night" dot={false} className="bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300" />}
                    {!s.is_active && <StatusBadge status="inactive" label="Inactive" />}
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-muted/60 p-2"><p className="flex items-center gap-1 text-muted-foreground"><Coffee className="size-3" /> Break</p><p className="font-semibold">{s.break_minutes} min</p></div>
                  <div className="rounded-lg bg-muted/60 p-2"><p className="flex items-center gap-1 text-muted-foreground"><Timer className="size-3" /> Grace</p><p className="font-semibold">{s.grace_minutes} min</p></div>
                  <div className="rounded-lg bg-muted/60 p-2"><p className="flex items-center gap-1 text-muted-foreground"><Clock4 className="size-3" /> Full / Half</p><p className="font-semibold">{s.full_day_hours}h / {s.half_day_hours}h</p></div>
                </div>
                {halfDayWindowsLabel(s) && (
                  <p className="mt-3 text-xs">
                    <span className="text-muted-foreground">Half day if punch </span>
                    <span className="font-medium">{halfDayWindowsLabel(s)}</span>
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-1">
                  <span className="mr-1 text-xs text-muted-foreground">Weekly off:</span>
                  {(s.weekly_offs?.length ? s.weekly_offs.map((d) => WEEKDAYS[d].slice(0, 3)).join(", ") : `${companyOffs} (company)`).split(", ").map((d) => (
                    <span key={d} className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">{d}</span>
                  ))}
                </div>
                <div className="mt-4 flex items-center justify-between border-t pt-3">
                  <button type="button" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-brand-blue disabled:pointer-events-none" disabled={!can("employees", "edit")} onClick={() => setAssignFor(s.id)}>
                    <Users className="size-4" /> {counts.get(s.id) ?? 0} employee(s)
                  </button>
                  <div className="flex gap-1">
                    {can("attendance", "edit") && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={recalc.isPending}
                        aria-label={`Recalculate attendance for ${s.name}`}
                        title="Recalculate late marks, hours and half days of this shift's attendance"
                        onClick={async () => {
                          if (await confirm({ title: `Recalculate attendance for "${s.name}"?`, description: `Late marks, worked hours and half days of ${counts.get(s.id) ?? 0} employee(s) are worked out again from their punches and this shift's times. Months locked for payroll are left as they are.`, confirmText: "Recalculate" }))
                            await recalc.mutateAsync(s.id);
                        }}
                      >
                        {recalc.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      </Button>
                    )}
                    {can("shifts", "edit") && (
                      <Button variant="ghost" size="icon-sm" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}><Pencil /></Button>
                    )}
                    {can("shifts", "delete") && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive hover:text-destructive"
                        aria-label={`Delete ${s.name}`}
                        onClick={async () => {
                          const n = counts.get(s.id) ?? 0;
                          if (await confirm({ title: `Delete "${s.name}"?`, description: n ? `${n} employee(s) are assigned to this shift. Reassign them first, or deactivate the shift instead.` : "This cannot be undone.", destructive: true, confirmText: "Delete" }))
                            await del.mutateAsync(s.id);
                        }}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ShiftDialog shift={editing} onClose={() => setEditing(null)} />
      <AssignDialog open={assignFor !== null} initialShift={assignFor || ""} onClose={() => setAssignFor(null)} />
    </div>
  );
}

const recalcMessage = (r: { updated: number; locked: number }) =>
  `Attendance recalculated: ${r.updated} record(s) updated${r.locked ? `, ${r.locked} locked for payroll left as they are` : ""}`;

/** Fields that change late marks, hours or half days of saved attendance. */
const TIMING: (keyof Shift)[] = ["start_time", "end_time", "break_minutes", "grace_minutes", "full_day_hours", "half_day_hours", "half_day_in_from", "half_day_in_to", "half_day_out_from", "half_day_out_to"];

function ShiftDialog({ shift, onClose }: { shift: Shift | "new" | null; onClose: () => void }) {
  const { company, can } = useAuth();
  const [v, setV] = useState<ShiftForm>(EMPTY);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!shift) return;
    setErr(null);
    setV(
      shift === "new"
        ? EMPTY
        : {
            name: shift.name, code: shift.code ?? "", start_time: hhmm(shift.start_time), end_time: hhmm(shift.end_time), break_minutes: String(shift.break_minutes),
            grace_minutes: String(shift.grace_minutes), full_day_hours: String(shift.full_day_hours), half_day_hours: String(shift.half_day_hours),
            hd_in_from: hhmm(shift.half_day_in_from), hd_in_to: hhmm(shift.half_day_in_to), hd_out_from: hhmm(shift.half_day_out_from), hd_out_to: hhmm(shift.half_day_out_to),
            is_night_shift: shift.is_night_shift, weekly_offs: shift.weekly_offs ?? [], color: shift.color ?? "#2563eb", is_active: shift.is_active,
          },
    );
  }, [shift]);

  const save = useAction(
    async (form: ShiftForm) => {
      const row: Partial<Shift> = {
        name: form.name.trim(), code: form.code.trim() || null, start_time: form.start_time, end_time: form.end_time,
        break_minutes: Number(form.break_minutes) || 0, grace_minutes: Number(form.grace_minutes) || 0, full_day_hours: Number(form.full_day_hours) || 8,
        half_day_hours: Number(form.half_day_hours) || 4,
        half_day_in_from: form.hd_in_from || null, half_day_in_to: form.hd_in_to || null, half_day_out_from: form.hd_out_from || null, half_day_out_to: form.hd_out_to || null,
        is_night_shift: form.is_night_shift, weekly_offs: form.weekly_offs.length ? [...form.weekly_offs].sort() : null,
        color: form.color, is_active: form.is_active,
      };
      if (!shift || shift === "new") return { row: (await db.insert("shifts", [row]))[0], recalc: null };
      const saved = await db.update("shifts", shift.id, row);
      // Saved attendance keeps the late marks and hours of the old times: work them out again.
      const changed = TIMING.some((k) => String(hhmmOrValue(shift[k])) !== String(hhmmOrValue(saved[k])));
      const recalc = changed && company && can("attendance", "edit") ? await recalcShiftAttendance(company, shift.id) : null;
      return { row: saved, recalc };
    },
    {
      success: (r) => (shift === "new" ? "Shift created" : r.recalc ? `Shift updated · ${recalcMessage(r.recalc)}` : "Shift updated"),
      onSuccess: onClose,
    },
  );

  const set = <K extends keyof ShiftForm>(k: K, val: ShiftForm[K]) => setV((s) => ({ ...s, [k]: val }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!v.name.trim()) return setErr("Shift name is required");
    if (!v.start_time || !v.end_time) return setErr("Start and end time are required");
    if (Number(v.half_day_hours) > Number(v.full_day_hours)) return setErr("Half-day hours cannot exceed full-day hours");
    if (!v.hd_in_from !== !v.hd_in_to) return setErr("Give both times of the punch-in half-day window, or neither");
    if (!v.hd_out_from !== !v.hd_out_to) return setErr("Give both times of the punch-out half-day window, or neither");
    setErr(null);
    await save.mutateAsync(v).catch(() => undefined);
  };

  return (
    <Dialog open={!!shift} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} noValidate>
          <DialogHeader className="mb-4">
            <DialogTitle>{shift === "new" ? "New shift" : "Edit shift"}</DialogTitle>
            <DialogDescription>Late marks use start time + grace. Hours below full-day become half day; below half-day become absent. A punch inside a half-day window below also makes a half day.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Shift name" required><Input value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="General Shift" /></Field>
            <Field label="Code"><Input value={v.code} onChange={(e) => set("code", e.target.value.toUpperCase())} placeholder="GEN" /></Field>
            <Field label="Start time" required><Input type="time" value={v.start_time} onChange={(e) => set("start_time", e.target.value)} /></Field>
            <Field label="End time" required hint={v.start_time && v.end_time && v.end_time < v.start_time ? "Ends next day" : undefined}><Input type="time" value={v.end_time} onChange={(e) => set("end_time", e.target.value)} /></Field>
            <Field label="Break (minutes)"><Input type="number" min={0} value={v.break_minutes} onChange={(e) => set("break_minutes", e.target.value)} /></Field>
            <Field label="Grace period (minutes)"><Input type="number" min={0} value={v.grace_minutes} onChange={(e) => set("grace_minutes", e.target.value)} /></Field>
            <Field label="Full-day hours"><Input type="number" min={1} step="0.5" value={v.full_day_hours} onChange={(e) => set("full_day_hours", e.target.value)} /></Field>
            <Field label="Half-day hours"><Input type="number" min={0.5} step="0.5" value={v.half_day_hours} onChange={(e) => set("half_day_hours", e.target.value)} /></Field>
            <div className="space-y-2 rounded-lg border p-3 sm:col-span-2">
              <p className="text-sm font-medium">Half day by punch time</p>
              <p className="-mt-1 text-xs text-muted-foreground">A punch-in or a punch-out between these times counts the day as a half day. Leave empty to use hours only.</p>
              <div className="grid grid-cols-[auto_1fr_auto_1fr] items-center gap-2 text-sm">
                <span>Punch-in from</span>
                <Input type="time" aria-label="Half day punch-in from" value={v.hd_in_from} onChange={(e) => set("hd_in_from", e.target.value)} />
                <span>to</span>
                <Input type="time" aria-label="Half day punch-in to" value={v.hd_in_to} onChange={(e) => set("hd_in_to", e.target.value)} />
                <span>Punch-out from</span>
                <Input type="time" aria-label="Half day punch-out from" value={v.hd_out_from} onChange={(e) => set("hd_out_from", e.target.value)} />
                <span>to</span>
                <Input type="time" aria-label="Half day punch-out to" value={v.hd_out_to} onChange={(e) => set("hd_out_to", e.target.value)} />
              </div>
            </div>
            <Field label="Weekly offs" hint="Leave empty to use the company default." className="sm:col-span-2">
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((d, i) => {
                  const on = v.weekly_offs.includes(i);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set("weekly_offs", on ? v.weekly_offs.filter((x) => x !== i) : [...v.weekly_offs, i])}
                      className={cn("rounded-full border px-3 py-1 text-xs font-medium transition", on ? "border-brand-blue bg-brand-blue text-white" : "hover:border-brand-blue hover:text-brand-blue")}
                    >
                      {d.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
            </Field>
            <Field label="Colour"><Input type="color" value={v.color} onChange={(e) => set("color", e.target.value)} className="h-9 w-20 p-1" /></Field>
            <div className="flex items-end gap-6">
              <label className="flex items-center gap-2 text-sm"><Switch checked={v.is_night_shift} onCheckedChange={(c) => set("is_night_shift", c)} /> Night shift</label>
              <label className="flex items-center gap-2 text-sm"><Switch checked={v.is_active} onCheckedChange={(c) => set("is_active", c)} /> Active</label>
            </div>
          </div>
          {err && <p className="mt-4 text-sm text-destructive">{err}</p>}
          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="animate-spin" />} Save shift</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AssignDialog({ open, initialShift, onClose }: { open: boolean; initialShift: string; onClose: () => void }) {
  const L = useLookups();
  const { can } = useAuth();
  const [shiftId, setShiftId] = useState("");
  const [dept, setDept] = useState("");
  const [search, setSearch] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (open) {
      setShiftId(initialShift);
      setSel(new Set(initialShift ? L.directory.filter((e) => e.shift_id === initialShift).map((e) => e.id) : []));
      setDept("");
      setSearch("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialShift]);

  const list = useMemo(() => {
    const t = search.trim().toLowerCase();
    return L.directory
      .filter((e) => (ACTIVE_STATUSES as readonly string[]).includes(e.status))
      .filter((e) => !dept || e.department_id === dept)
      .filter((e) => !t || e.full_name.toLowerCase().includes(t) || e.employee_code.toLowerCase().includes(t));
  }, [L.directory, dept, search]);

  const toggle = (id: string) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const allVisible = list.length > 0 && list.every((e) => sel.has(e.id));

  const assign = useAction(
    async () => {
      if (!can("employees", "edit")) throw new Error("You need Employee Management → Edit permission to assign shifts.");
      const ids = [...sel].filter((id) => L.emp(id)?.shift_id !== shiftId);
      setBusy(true);
      setProgress(0);
      try {
        let i = 0;
        for (const id of ids) {
          await db.update("employees", id, { shift_id: shiftId });
          setProgress(++i);
        }
      } finally {
        setBusy(false);
      }
      return ids.length;
    },
    { success: (n) => `Shift assigned to ${n} employee(s)`, onSuccess: onClose },
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Assign shift</DialogTitle>
          <DialogDescription>Select a shift and the employees who should work it. Changes apply from today's attendance onward.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Shift" required>
            <SelectField value={shiftId} onChange={setShiftId} options={L.shiftOptions} placeholder="Choose shift" />
          </Field>
          <Field label="Department">
            <SelectField value={dept} onChange={setDept} options={L.deptOptions} allLabel="All departments" />
          </Field>
          <Field label="Search">
            <SearchInput value={search} onChange={setSearch} placeholder="Name or ID" />
          </Field>
        </div>
        <div className="flex items-center justify-between border-y py-2 text-sm">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={allVisible}
              onCheckedChange={() =>
                setSel((s) => {
                  const n = new Set(s);
                  for (const e of list) allVisible ? n.delete(e.id) : n.add(e.id);
                  return n;
                })
              }
            />
            Select all shown ({list.length})
          </label>
          <span className="text-muted-foreground">{sel.size} selected</span>
        </div>
        <div className="scrollbar-thin -mx-1 min-h-[200px] flex-1 overflow-y-auto px-1">
          {list.map((e) => {
            const cur = L.shift(e.shift_id);
            return (
              <label key={e.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60">
                <Checkbox checked={sel.has(e.id)} onCheckedChange={() => toggle(e.id)} />
                <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={28} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{e.full_name}</p>
                  <p className="truncate text-xs text-muted-foreground">{e.employee_code} · {L.dept(e.department_id)}</p>
                </div>
                <span className={cn("rounded-full px-2 py-0.5 text-[11px]", cur ? "bg-secondary text-secondary-foreground" : "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300")}>
                  {cur?.name ?? "No shift"}
                </span>
              </label>
            );
          })}
          {!list.length && <p className="py-10 text-center text-sm text-muted-foreground">No employees match.</p>}
        </div>
        <DialogFooter>
          {busy && <span className="mr-auto text-sm text-muted-foreground">Updating {progress}…</span>}
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button
            onClick={() => {
              if (!shiftId) return toast.error("Choose a shift first");
              if (!sel.size) return toast.error("Select at least one employee");
              void assign.mutateAsync(undefined).catch(() => undefined);
            }}
            disabled={busy}
          >
            {busy && <Loader2 className="animate-spin" />} Assign to {sel.size} employee(s)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
