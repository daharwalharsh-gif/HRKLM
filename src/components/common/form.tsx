import { cloneElement, isValidElement, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Check, ChevronsUpDown, FileUp, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { DirectoryEntry } from "@/data";
import { useLookups } from "@/hooks/use-lookups";
import type { Option } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { EmployeeAvatar } from "./employee";

/** Components that forward `id` to a labelable control, so <Field> can link its label automatically. */
const LABELABLE = new Set<unknown>(["input", "textarea", "select", Input, Textarea]);

export function Field({ label, required, error, hint, children, className, htmlFor }: { label?: ReactNode; required?: boolean; error?: string | null; hint?: ReactNode; children: ReactNode; className?: string; htmlFor?: string }) {
  // Link the label to a single child control (Input, Textarea, SelectField, EmployeePicker) when no id is given.
  const auto = useId();
  const only = isValidElement(children) ? (children as ReactElement<{ id?: string }>) : null;
  const linkable = !!only && (LABELABLE.has(only.type) || only.type === SelectField || only.type === EmployeePicker);
  const id = htmlFor ?? only?.props.id ?? (linkable ? auto : undefined);
  if (linkable && !only!.props.id && !htmlFor) children = cloneElement(only!, { id });
  return (
    <div className={cn("space-y-1.5", className)}>
      {label && (
        <Label htmlFor={id} className="text-[13px] font-medium text-foreground/90">
          {label}
          {required && <span className="text-destructive">*</span>}
        </Label>
      )}
      {children}
      {error ? <p className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

const ALL = "__all__";
const NONE = "__none__";

/** Select with an optional "All"/"None" entry (Radix Select can't hold an empty value). */
export function SelectField({
  value,
  onChange,
  options,
  placeholder = "Select…",
  allLabel,
  noneLabel,
  className,
  size,
  disabled,
  id,
}: {
  value: string | null | undefined;
  onChange: (v: string) => void;
  options: Option[];
  placeholder?: string;
  allLabel?: string;
  noneLabel?: string;
  className?: string;
  size?: "sm" | "default";
  disabled?: boolean;
  id?: string;
}) {
  const v = value ? value : allLabel ? ALL : noneLabel ? NONE : undefined;
  return (
    <Select value={v} onValueChange={(x) => onChange(x === ALL || x === NONE ? "" : x)} disabled={disabled}>
      <SelectTrigger id={id} size={size} className={cn("w-full min-w-0", className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {allLabel && <SelectItem value={ALL}>{allLabel}</SelectItem>}
        {noneLabel && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className, delay = 250 }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; delay?: number }) {
  const [v, setV] = useState(value);
  const first = useRef(true);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => onChange(v), delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v]);
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} className="pr-8 pl-8" />
      {v && (
        <button type="button" className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setV("")} aria-label="Clear search">
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

export function EmployeePicker({
  value,
  onChange,
  placeholder = "Select employee",
  filter,
  disabled,
  allowClear = true,
  className,
  id,
  autoOpen,
}: {
  value: string | null | undefined;
  onChange: (id: string | null) => void;
  placeholder?: string;
  filter?: (e: DirectoryEntry) => boolean;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
  id?: string;
  /** Open the list as soon as the picker appears. */
  autoOpen?: boolean;
}) {
  const L = useLookups();
  const [open, setOpen] = useState(!!autoOpen);
  const list = useMemo(() => L.directory.filter((e) => (filter ? filter(e) : true)), [L.directory, filter]);
  const selected = L.emp(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" disabled={disabled} className={cn("h-9 w-full justify-between px-3 font-normal", className)}>
          {selected ? (
            <span className="flex min-w-0 items-center gap-2">
              <EmployeeAvatar name={selected.full_name} photo={selected.photo_url} size={22} />
              <span className="truncate">{selected.full_name}</span>
              <span className="truncate text-xs text-muted-foreground">{selected.employee_code}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
          <span className="flex items-center gap-1">
            {selected && allowClear && !disabled && (
              <X
                className="size-3.5 opacity-60 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(null);
                }}
              />
            )}
            <ChevronsUpDown className="size-4 opacity-50" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-[280px] p-0" align="start">
        <Command filter={(v, s) => (v.toLowerCase().includes(s.toLowerCase()) ? 1 : 0)}>
          <CommandInput placeholder="Search name or ID…" />
          <CommandList>
            <CommandEmpty>No employee found.</CommandEmpty>
            <CommandGroup>
              {list.slice(0, 300).map((e) => (
                <CommandItem
                  key={e.id}
                  value={`${e.full_name} ${e.employee_code}`}
                  onSelect={() => {
                    onChange(e.id);
                    setOpen(false);
                  }}
                >
                  <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={24} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{e.full_name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {e.employee_code} · {L.dept(e.department_id)}
                    </p>
                  </div>
                  {value === e.id && <Check className="size-4" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function FileInput({ value, onChange, accept, multiple, label = "Choose file", compact }: { value: File[] | File | null; onChange: (f: File[] | File | null) => void; accept?: string; multiple?: boolean; label?: string; compact?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const files = Array.isArray(value) ? value : value ? [value] : [];
  return (
    <div>
      <input
        ref={ref}
        type="file"
        className="hidden"
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          onChange(multiple ? [...files, ...list] : list[0] ?? null);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={() => ref.current?.click()}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg border border-dashed border-input bg-muted/30 px-3 text-left text-sm text-muted-foreground transition hover:border-brand-blue hover:bg-secondary",
          compact ? "h-9" : "py-3",
        )}
      >
        <FileUp className="size-4 shrink-0 text-brand-blue" />
        <span className="truncate">{files.length ? (multiple ? `${files.length} file(s) selected` : files[0].name) : label}</span>
      </button>
      {multiple && files.length > 0 && (
        <ul className="mt-2 space-y-1">
          {files.map((f, i) => (
            <li key={i} className="flex items-center justify-between rounded-md bg-muted/50 px-2 py-1 text-xs">
              <span className="truncate">{f.name}</span>
              <button type="button" onClick={() => onChange(files.filter((_, k) => k !== i))} aria-label="Remove file">
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!multiple && files.length > 0 && (
        <button type="button" className="mt-1 text-xs text-muted-foreground hover:text-destructive" onClick={() => onChange(null)}>
          Remove
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Schema-driven dialog form                                           */
/* ------------------------------------------------------------------ */

export type FieldType = "text" | "email" | "tel" | "number" | "date" | "time" | "month" | "textarea" | "select" | "switch" | "employee" | "file" | "color" | "password";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Values = Record<string, any>;

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: Option[];
  placeholder?: string;
  hint?: ReactNode;
  span?: 1 | 2;
  min?: number;
  max?: number;
  step?: number;
  accept?: string;
  disabled?: boolean;
  visible?: (v: Values) => boolean;
  employeeFilter?: (e: DirectoryEntry) => boolean;
  noneLabel?: string;
}

export function validate(fields: FieldDef[], values: Values): Record<string, string> {
  const errs: Record<string, string> = {};
  for (const f of fields) {
    if (f.visible && !f.visible(values)) continue;
    const v = values[f.name];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    if (f.required && empty && f.type !== "switch") errs[f.name] = `${f.label} is required`;
    else if (!empty && f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v))) errs[f.name] = "Enter a valid email";
    else if (!empty && f.type === "number") {
      const n = Number(v);
      if (isNaN(n)) errs[f.name] = "Enter a number";
      else if (f.min != null && n < f.min) errs[f.name] = `Must be at least ${f.min}`;
      else if (f.max != null && n > f.max) errs[f.name] = `Must be at most ${f.max}`;
    }
  }
  return errs;
}

export function FieldControl({ f, value, onChange, error }: { f: FieldDef; value: unknown; onChange: (v: unknown) => void; error?: string }) {
  const id = `fld-${f.name}`;
  let control: ReactNode;
  switch (f.type) {
    case "textarea":
      control = <Textarea id={id} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} rows={3} disabled={f.disabled} aria-invalid={!!error} />;
      break;
    case "select":
      control = <SelectField id={id} value={(value as string) ?? ""} onChange={onChange} options={f.options ?? []} placeholder={f.placeholder} noneLabel={f.noneLabel} disabled={f.disabled} />;
      break;
    case "switch":
      control = (
        <div className="flex h-9 items-center">
          <Switch id={id} checked={!!value} onCheckedChange={onChange} disabled={f.disabled} />
        </div>
      );
      break;
    case "employee":
      control = <EmployeePicker id={id} value={(value as string) ?? null} onChange={onChange} filter={f.employeeFilter} disabled={f.disabled} placeholder={f.placeholder} />;
      break;
    case "file":
      control = <FileInput value={(value as File) ?? null} onChange={onChange} accept={f.accept} compact />;
      break;
    case "color":
      control = <Input id={id} type="color" value={(value as string) || "#2563eb"} onChange={(e) => onChange(e.target.value)} className="h-9 w-20 p-1" />;
      break;
    default:
      control = (
        <Input
          id={id}
          type={f.type}
          value={value === null || value === undefined ? "" : String(value)}
          onChange={(e) => onChange(f.type === "number" ? (e.target.value === "" ? null : e.target.value) : e.target.value)}
          placeholder={f.placeholder}
          min={f.min}
          max={f.max}
          step={f.step ?? (f.type === "number" ? "any" : undefined)}
          disabled={f.disabled}
          aria-invalid={!!error}
        />
      );
  }
  return (
    <Field label={f.label} required={f.required} error={error} hint={f.hint} htmlFor={id} className={cn(f.span === 2 && "sm:col-span-2")}>
      {control}
    </Field>
  );
}

/** Coerce numbers, trim strings, map "" -> null. */
export function normalize(fields: FieldDef[], values: Values): Values {
  const out: Values = { ...values };
  for (const f of fields) {
    const v = out[f.name];
    if (f.type === "number") out[f.name] = v === "" || v === null || v === undefined ? null : Number(v);
    else if (typeof v === "string") out[f.name] = v.trim() === "" ? null : v.trim();
  }
  return out;
}

export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  fields,
  initial,
  submitText = "Save",
  onSubmit,
  wide,
  children,
  after,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  fields: FieldDef[];
  initial?: Values;
  submitText?: string;
  onSubmit: (values: Values) => Promise<unknown> | unknown;
  wide?: boolean;
  children?: ReactNode;
  /** Shown under the fields, with the values typed so far (e.g. a preview that follows them). */
  after?: (values: Values, set: (patch: Values) => void) => ReactNode;
}) {
  const [values, setValues] = useState<Values>(initial ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setValues(initial ?? {});
      setErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validate(fields, values);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await onSubmit(normalize(fields, values));
      onOpenChange(false);
    } catch {
      /* the action already surfaced a toast */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className={cn("max-h-[92vh] overflow-y-auto", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <form onSubmit={submit} noValidate>
          <DialogHeader className="mb-4">
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {fields
              .filter((f) => !f.visible || f.visible(values))
              .map((f) => (
                <FieldControl
                  key={f.name}
                  f={f}
                  value={values[f.name]}
                  error={errors[f.name]}
                  onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))}
                />
              ))}
          </div>
          {after?.(values, (patch) => setValues((s) => ({ ...s, ...patch })))}
          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {submitText}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
