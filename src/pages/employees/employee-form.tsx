import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, BadgeCheck, Briefcase, Camera, Check, CheckCircle2, FileText, IdCard, KeyRound, Loader2, Plus, Save, Sparkles, Trash2, User, UserPlus, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EmployeeAvatar } from "@/components/common/employee";
import { EmployeePicker, Field, FileInput, SelectField } from "@/components/common/form";
import { ErrorState, LoadingState } from "@/components/common/page";
import { db, f } from "@/data";
import type { CustomField, DocumentCategory, Employee, EmployeeFinancials } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useLookups } from "@/hooks/use-lookups";
import {
  BLOOD_GROUPS, DOCUMENT_CATEGORIES, EMPLOYEE_CATEGORIES, EMPLOYEE_STATUSES, EMPLOYMENT_TYPES, GENDERS, MARITAL_STATUSES, PAYMENT_MODES, SALARY_TYPES,
  SKILL_LEVELS, WORK_MODES, WORKFLOW_DEFINITIONS,
} from "@/lib/constants";
import { addMonths, fmtMoney, todayISO } from "@/lib/format";
import { computeStructure, splitCtc } from "@/lib/payroll";
import { cn } from "@/lib/utils";
import { workflowSettings } from "@/services/common";
import { createEmployee, updateEmployee, type CreateResult, type SalaryInput } from "@/services/employees";

type Sal = SalaryInput & { ctc_annual: number | null };
interface FormState {
  e: Partial<Employee> & { skillsText: string; custom_fields: CustomField[] };
  fin: Partial<EmployeeFinancials>;
  sal: Sal;
  photo: File | null;
  docs: Partial<Record<DocumentCategory, File[]>>;
  login: { enabled: boolean; email: string; password: string; role_id: string };
  customCode: boolean;
}

const EMPTY_SAL: Sal = { ctc_annual: null, basic: 0, hra: 0, conveyance: 0, special_allowance: 0, other_allowances: 0, tds: 0, pf_applicable: true, esi_applicable: true, pt_applicable: true };

const SECTIONS = [
  { key: "personal", label: "Personal information", short: "Personal", icon: User, letter: "A" },
  { key: "employment", label: "Employment information", short: "Employment", icon: Briefcase, letter: "B" },
  { key: "salary", label: "Salary information", short: "Salary", icon: Wallet, letter: "C" },
  { key: "documents", label: "Document information", short: "Documents", icon: FileText, letter: "D" },
  { key: "additional", label: "Additional information", short: "Additional", icon: Sparkles, letter: "E" },
  { key: "access", label: "Login & access", short: "Login", icon: KeyRound, letter: "F" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

const MULTI_DOCS: DocumentCategory[] = ["education", "experience", "other"];

export function EmployeeFormPage() {
  const { id } = useParams();
  const editing = !!id;
  const { canSeeSalary, can } = useAuth();
  const actor = useActor();
  const L = useLookups();
  const nav = useNavigate();
  const qc = useQueryClient();
  const topRef = useRef<HTMLDivElement>(null);

  const company = useQuery({ queryKey: ["companies", "row", actor.company.id], queryFn: () => db.get("companies", actor.company.id) });
  const existing = useQuery({
    queryKey: ["employee-form", id],
    enabled: editing,
    queryFn: async () => {
      const emp = await db.get("employees", id!);
      if (!emp) throw new Error("Employee not found or you don't have access.");
      const [fin, sal] = canSeeSalary
        ? await Promise.all([db.list("employee_financials", { filters: [f.eq("employee_id", id!)] }), db.list("salary_structures", { filters: [f.eq("employee_id", id!), f.eq("is_current", true)] })])
        : [{ rows: [] }, { rows: [] }];
      return { emp, fin: fin.rows[0] ?? null, sal: sal.rows[0] ?? null };
    },
  });

  const [form, setForm] = useState<FormState | null>(null);
  const [section, setSection] = useState<SectionKey>("personal");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<CreateResult | null>(null);
  const [sameAddress, setSameAddress] = useState(false);
  const [salaryTouched, setSalaryTouched] = useState(false);

  const showSalary = editing ? canSeeSalary : true;
  const sections = SECTIONS.filter((s) => (s.key === "salary" ? showSalary : true));

  // Initialise
  useEffect(() => {
    if (form) return;
    if (editing && !existing.data) return;
    void (async () => {
      const wf = await workflowSettings("employee_creation").catch(() => WORKFLOW_DEFINITIONS[0].settings);
      const employeeRole = L.roles.find((r) => r.key === "employee");
      if (editing && existing.data) {
        const { emp, fin, sal } = existing.data;
        setForm({
          e: { ...emp, skillsText: (emp.skills ?? []).join(", "), custom_fields: emp.custom_fields ?? [] },
          fin: fin ?? { payment_mode: "bank_transfer" },
          sal: sal ? { ...EMPTY_SAL, ...sal, ctc_annual: sal.ctc_annual, effective_from: todayISO() } : EMPTY_SAL,
          photo: null,
          docs: {},
          login: { enabled: false, email: emp.work_email ?? emp.personal_email ?? "", password: String(wf.default_password ?? "Welcome@123"), role_id: employeeRole?.id ?? "" },
          customCode: false,
        });
      } else {
        setForm({
          e: {
            date_of_joining: todayISO(),
            employment_type: "full_time",
            work_mode: "office",
            status: "active",
            salary_type: "monthly",
            probation_months: 6,
            confirmation_date: addMonths(todayISO(), 6),
            gratuity_eligible: false,
            branch_id: L.branches.find((b) => b.is_head_office)?.id ?? null,
            shift_id: L.shifts[0]?.id ?? null,
            skillsText: "",
            custom_fields: [],
          },
          fin: { payment_mode: "bank_transfer" },
          sal: EMPTY_SAL,
          photo: null,
          docs: {},
          login: { enabled: wf.auto_create_login !== false, email: "", password: String(wf.default_password ?? "Welcome@123"), role_id: employeeRole?.id ?? "" },
          customCode: false,
        });
      }
    })();
  }, [editing, existing.data, form, L.roles, L.branches, L.shifts]);

  // keep login role default once roles load
  useEffect(() => {
    if (form && !form.login.role_id && L.roles.length) {
      const r = L.roles.find((x) => x.key === "employee");
      if (r) setForm({ ...form, login: { ...form.login, role_id: r.id } });
    }
  }, [L.roles, form]);

  const calc = useMemo(() => (form ? computeStructure(form.sal, actor.company.settings.payroll) : null), [form, actor.company.settings.payroll]);
  const photoPreview = useMemo(() => (form?.photo ? URL.createObjectURL(form.photo) : null), [form?.photo]);

  if (editing && existing.error) return <ErrorState error={existing.error} />;
  if (!form) return <LoadingState label="Preparing form…" />;

  const co = company.data ?? actor.company;
  const nextCode = co.employee_code_prefix + String(co.next_employee_number).padStart(co.employee_code_padding, "0");

  const setE = (k: string, v: unknown) => setForm((s) => (s ? { ...s, e: { ...s.e, [k]: v } } : s));
  const setFin = (k: keyof EmployeeFinancials, v: unknown) => setForm((s) => (s ? { ...s, fin: { ...s.fin, [k]: v } } : s));
  const setSal = (k: keyof Sal, v: unknown) => {
    setSalaryTouched(true);
    setForm((s) => (s ? { ...s, sal: { ...s.sal, [k]: v } } : s));
  };
  const setLogin = (k: keyof FormState["login"], v: unknown) => setForm((s) => (s ? { ...s, login: { ...s.login, [k]: v } } : s));
  const err = (k: string) => errors[k];

  // A blank login email falls back to the work / personal email.
  const loginEmail = (form.login.email || form.e.work_email || form.e.personal_email || "").trim().toLowerCase();
  const loginInput = { ...form.login, email: loginEmail };

  const validate = (): Record<string, string> => {
    const x: Record<string, string> = {};
    const e = form.e;
    const email = (v?: string | null) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
    // Format checks apply to what is typed now: a value that came unchanged from the record (e.g. an
    // imported sheet) never blocks saving an unrelated edit.
    const was = existing.data;
    const kept = (now: unknown, before: unknown) => editing && !!was && String(now ?? "") === String(before ?? "");
    if (!e.full_name?.trim()) x.full_name = "Full name is required";
    if (!e.gender) x.gender = "Select gender";
    if (e.mobile && !/^\d{10}$/.test(e.mobile) && !kept(e.mobile, was?.emp.mobile)) x.mobile = "Enter a 10-digit mobile number";
    if (e.emergency_contact_phone && !/^\d{10}$/.test(e.emergency_contact_phone) && !kept(e.emergency_contact_phone, was?.emp.emergency_contact_phone)) x.emergency_contact_phone = "Enter a 10-digit number";
    if (!email(e.personal_email) && !kept(e.personal_email, was?.emp.personal_email)) x.personal_email = "Invalid email";
    if (!email(e.work_email) && !kept(e.work_email, was?.emp.work_email)) x.work_email = "Invalid email";
    if (e.date_of_birth && e.date_of_birth > todayISO()) x.date_of_birth = "Date of birth is in the future";
    if (!e.date_of_joining) x.date_of_joining = "Date of joining is required";
    if (!e.department_id) x.department_id = "Select a department";
    if (!e.designation_id) x.designation_id = "Select a designation";
    if (form.customCode && !e.employee_code?.trim()) x.employee_code = "Enter the employee ID or switch back to auto";
    if (form.fin.aadhaar_number && !/^\d{12}$/.test(form.fin.aadhaar_number) && !kept(form.fin.aadhaar_number, was?.fin?.aadhaar_number)) x.aadhaar_number = "Aadhaar must be 12 digits";
    if (form.fin.pan_number && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.fin.pan_number) && !kept(form.fin.pan_number, was?.fin?.pan_number)) x.pan_number = "PAN format: ABCDE1234F";
    if (form.fin.bank_ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.fin.bank_ifsc) && !kept(form.fin.bank_ifsc, was?.fin?.bank_ifsc)) x.bank_ifsc = "IFSC format: ABCD0123456";
    if (form.login.enabled && !(editing && existing.data?.emp.user_id)) {
      if (!loginEmail || !email(loginEmail)) x.login_email = "A valid login email is required";
      if (form.login.password.length < 8) x.login_password = "Password must be at least 8 characters";
      if (!form.login.role_id) x.login_role = "Select a role";
    }
    return x;
  };

  const sectionOf = (k: string): SectionKey =>
    ["full_name", "gender", "mobile", "emergency_contact_phone", "personal_email", "date_of_birth", "employee_code"].includes(k)
      ? "personal"
      : ["date_of_joining", "department_id", "designation_id", "work_email"].includes(k)
        ? "employment"
        : ["bank_ifsc"].includes(k)
          ? "salary"
          : ["aadhaar_number", "pan_number"].includes(k)
            ? "documents"
            : "access";

  const save = async () => {
    const x = validate();
    setErrors(x);
    if (Object.keys(x).length) {
      const first = Object.keys(x)[0];
      setSection(sectionOf(first));
      toast.error(`Please fix ${Object.keys(x).length} field(s): ${Object.values(x)[0]}`);
      topRef.current?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    setSaving(true);
    try {
      const { skillsText, ...emp } = form.e;
      const employee: Partial<Employee> = {
        ...emp,
        employee_code: form.customCode ? emp.employee_code?.trim() : editing ? emp.employee_code : undefined,
        skills: skillsText.split(",").map((s) => s.trim()).filter(Boolean),
        custom_fields: form.e.custom_fields.filter((c) => c.label.trim()),
        work_email: emp.work_email?.trim() || null,
      };
      const docs = Object.entries(form.docs).flatMap(([cat, files]) =>
        (files ?? []).map((file, i) => ({
          category: cat as DocumentCategory,
          title: `${DOCUMENT_CATEGORIES.find((d) => d.value === cat)?.label ?? "Document"}${(files ?? []).length > 1 ? ` (${i + 1})` : ""}`,
          file,
        })),
      );
      const hasSalary = form.sal.basic > 0 || form.sal.special_allowance > 0 || form.sal.other_allowances > 0;
      const fin = { ...form.fin, account_holder_name: form.fin.account_holder_name || form.e.full_name || null };
      if (editing) {
        await updateEmployee(actor, id!, {
          employee,
          financials: canSeeSalary ? fin : null,
          salary: canSeeSalary && hasSalary ? form.sal : null,
          salaryChanged: salaryTouched,
          canSeeSalary,
          photo: form.photo,
          documents: docs,
        });
        if (form.login.enabled && !existing.data?.emp.user_id) {
          const { createLogin } = await import("@/services/employees");
          await createLogin(actor, { id: id!, full_name: employee.full_name ?? "" }, loginInput);
        }
        await db.flush?.();
        await qc.invalidateQueries();
        toast.success("Employee updated");
        nav(`/employees/${id}`);
      } else {
        const r = await createEmployee(actor, {
          employee,
          financials: fin,
          salary: hasSalary ? form.sal : null,
          photo: form.photo,
          documents: docs,
          login: form.login.enabled ? loginInput : null,
        });
        await db.flush?.();
        await qc.invalidateQueries();
        for (const w of r.warnings) toast.warning(w);
        setDone(r);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const idx = sections.findIndex((s) => s.key === section);
  const go = (d: number) => {
    const n = sections[idx + d];
    if (n) {
      setSection(n.key);
      topRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  };

  const T = (k: keyof Employee, label: string, opts: { required?: boolean; type?: string; placeholder?: string; span?: boolean; hint?: string } = {}) => (
    <Field label={label} required={opts.required} error={err(k)} hint={opts.hint} className={cn(opts.span && "sm:col-span-2")} htmlFor={`e-${k}`}>
      <Input
        id={`e-${k}`}
        type={opts.type ?? "text"}
        value={(form.e[k] as string | number | null | undefined) ?? ""}
        placeholder={opts.placeholder}
        aria-invalid={!!err(k)}
        onChange={(ev) => setE(k, opts.type === "number" ? (ev.target.value === "" ? null : Number(ev.target.value)) : ev.target.value)}
      />
    </Field>
  );
  const S = (k: keyof Employee, label: string, options: { value: string; label: string }[], opts: { required?: boolean; none?: string } = {}) => (
    <Field label={label} required={opts.required} error={err(k)} htmlFor={`e-${k}`}>
      <SelectField id={`e-${k}`} value={(form.e[k] as string) ?? ""} onChange={(v) => setE(k, v || null)} options={options} noneLabel={opts.none} placeholder={`Select ${label.toLowerCase()}`} />
    </Field>
  );
  const FinT = (k: keyof EmployeeFinancials, label: string, opts: { placeholder?: string; upper?: boolean; digits?: boolean } = {}) => (
    <Field label={label} error={err(k)} htmlFor={`fin-${k}`}>
      <Input
        id={`fin-${k}`}
        value={(form.fin[k] as string) ?? ""}
        placeholder={opts.placeholder}
        aria-invalid={!!err(k)}
        onChange={(ev) => setFin(k, opts.digits ? ev.target.value.replace(/\D/g, "") : opts.upper ? ev.target.value.toUpperCase().replace(/\s/g, "") : ev.target.value)}
      />
    </Field>
  );
  const Money = (k: keyof Sal, label: string) => (
    <Field label={label} htmlFor={`sal-${k}`}>
      <div className="relative">
        <span className="absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">₹</span>
        <Input id={`sal-${k}`} type="number" min={0} className="pl-7 tabular" value={(form.sal[k] as number) || ""} onChange={(ev) => setSal(k, Number(ev.target.value) || 0)} />
      </div>
    </Field>
  );
  const Computed = ({ label, value, strong }: { label: string; value: number; strong?: boolean }) => (
    <div className={cn("rounded-lg border bg-muted/40 px-3 py-2", strong && "border-brand-blue/30 bg-secondary")}>
      <p className="text-[11px] font-medium text-muted-foreground uppercase">{label}</p>
      <p className={cn("tabular", strong ? "text-lg font-semibold text-brand-blue" : "font-medium")}>{fmtMoney(value)}</p>
    </div>
  );

  const sectionBody: Record<SectionKey, ReactNode> = {
    personal: (
      <div className="space-y-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <label className="group relative cursor-pointer">
            {photoPreview ? (
              <img src={photoPreview} alt="Employee photo preview" className="size-24 rounded-2xl object-cover ring-4 ring-secondary" />
            ) : editing && form.e.photo_url ? (
              <EmployeeAvatar name={form.e.full_name ?? "?"} photo={form.e.photo_url} size={96} className="rounded-2xl" />
            ) : (
              <div className="flex size-24 flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-input bg-muted/40 text-muted-foreground transition group-hover:border-brand-blue group-hover:text-brand-blue">
                <Camera className="size-6" />
                <span className="text-[11px] font-medium">Add photo</span>
              </div>
            )}
            <input type="file" accept="image/*" className="hidden" onChange={(ev) => setForm({ ...form, photo: ev.target.files?.[0] ?? null })} />
            <span className="absolute -right-1 -bottom-1 flex size-7 items-center justify-center rounded-full bg-brand-blue text-white shadow ring-2 ring-background">
              <Camera className="size-3.5" />
            </span>
          </label>
          <div className="flex-1 space-y-2">
            <p className="text-sm font-medium">Employee ID</p>
            {editing ? (
              <p className="inline-flex items-center gap-2 rounded-lg bg-secondary px-3 py-1.5 font-mono text-sm font-semibold text-secondary-foreground">
                <IdCard className="size-4" /> {form.e.employee_code}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                {form.customCode ? (
                  <Input className="w-44 font-mono" value={form.e.employee_code ?? ""} onChange={(ev) => setE("employee_code", ev.target.value.toUpperCase())} placeholder="e.g. EMP-0007" aria-invalid={!!err("employee_code")} />
                ) : (
                  <span className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#172554] to-[#2563eb] px-3 py-1.5 font-mono text-sm font-semibold text-white">
                    <Sparkles className="size-4" /> {nextCode}
                  </span>
                )}
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={form.customCode} onCheckedChange={(c) => setForm({ ...form, customCode: c })} /> Use existing ID (migration)
                </label>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{editing ? "Employee IDs are permanent." : "Generated automatically and guaranteed unique when you save."}</p>
            {err("employee_code") && <p className="text-xs text-destructive">{err("employee_code")}</p>}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {T("full_name", "Full name", { required: true, placeholder: "As per Aadhaar" })}
          {T("father_name", "Father's / husband's name")}
          {T("mother_name", "Mother's name")}
          {T("date_of_birth", "Date of birth", { type: "date" })}
          {S("gender", "Gender", GENDERS, { required: true })}
          {S("marital_status", "Marital status", MARITAL_STATUSES)}
          {T("personal_email", "Personal email", { type: "email", placeholder: "name@example.com" })}
          {T("mobile", "Mobile number", { placeholder: "10-digit mobile" })}
          {S("blood_group", "Blood group", BLOOD_GROUPS)}
          {T("emergency_contact_name", "Emergency contact name")}
          {T("emergency_contact_phone", "Emergency contact number")}
          {T("emergency_contact_relation", "Relationship", { placeholder: "Father, Spouse…" })}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Field label="Current address">
            <Textarea rows={3} value={form.e.current_address ?? ""} onChange={(ev) => { setE("current_address", ev.target.value); if (sameAddress) setE("permanent_address", ev.target.value); }} />
          </Field>
          <Field
            label={
              <span className="flex w-full items-center justify-between">
                Permanent address
                <label className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                  <Checkbox checked={sameAddress} onCheckedChange={(c) => { setSameAddress(!!c); if (c) setE("permanent_address", form.e.current_address ?? ""); }} /> Same as current
                </label>
              </span>
            }
          >
            <Textarea rows={3} value={form.e.permanent_address ?? ""} disabled={sameAddress} onChange={(ev) => setE("permanent_address", ev.target.value)} />
          </Field>
        </div>
      </div>
    ),
    employment: (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Date of joining" required error={err("date_of_joining")}>
          <Input type="date" value={form.e.date_of_joining ?? ""} onChange={(ev) => { setE("date_of_joining", ev.target.value); if (form.e.probation_months) setE("confirmation_date", addMonths(ev.target.value, form.e.probation_months)); }} />
        </Field>
        {S("department_id", "Department", L.deptOptions, { required: true })}
        {T("sub_department", "Sub-department / section", { placeholder: "e.g. Tailor-G, QC, Accounts" })}
        {S("designation_id", "Designation", L.desigOptions, { required: true })}
        {S("branch_id", "Branch / location", L.branchOptions)}
        <Field label="Reporting manager">
          <EmployeePicker value={form.e.reporting_manager_id} onChange={(v) => setE("reporting_manager_id", v)} filter={(d) => d.id !== id && ["active", "probation", "on_notice"].includes(d.status)} />
        </Field>
        {S("employment_type", "Employment type", EMPLOYMENT_TYPES, { required: true })}
        {S("work_mode", "Work mode", WORK_MODES)}
        {S("shift_id", "Shift", L.shiftOptions, { none: "No shift" })}
        <Field label="Probation period (months)">
          <Input type="number" min={0} max={24} value={form.e.probation_months ?? ""} onChange={(ev) => { const m = ev.target.value === "" ? null : Number(ev.target.value); setE("probation_months", m); if (m && form.e.date_of_joining) setE("confirmation_date", addMonths(form.e.date_of_joining, m)); }} />
        </Field>
        {T("confirmation_date", "Confirmation date", { type: "date", hint: "Auto-calculated from probation" })}
        {S("status", "Employee status", EMPLOYEE_STATUSES, { required: true })}
        {T("work_email", "Work email", { type: "email" })}
        {S("employee_category", "Employee category", EMPLOYEE_CATEGORIES)}
        {S("salary_type", "Salary type", SALARY_TYPES)}
        {S("skill_level", "Skill level", SKILL_LEVELS)}
        <Field label="Gratuity eligible">
          <div className="flex h-9 items-center gap-2">
            <Switch checked={!!form.e.gratuity_eligible} onCheckedChange={(c) => setE("gratuity_eligible", c)} />
            <span className="text-sm text-muted-foreground">{form.e.gratuity_eligible ? "Yes" : "No"}</span>
          </div>
        </Field>
      </div>
    ),
    salary: calc && (
      <div className="space-y-6">
        {!canSeeSalary && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">You can enter salary at onboarding, but only payroll-authorised users can view it afterwards.</p>}
        <div className="flex flex-col gap-3 rounded-xl border bg-secondary/50 p-4 sm:flex-row sm:items-end">
          <Field label="CTC (annual)" className="flex-1" htmlFor="sal-ctc">
            <div className="relative">
              <span className="absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">₹</span>
              <Input id="sal-ctc" type="number" min={0} className="pl-7 tabular" value={form.sal.ctc_annual ?? ""} onChange={(ev) => setSal("ctc_annual", ev.target.value === "" ? null : Number(ev.target.value))} />
            </div>
          </Field>
          <Button
            type="button"
            variant="outline"
            disabled={!form.sal.ctc_annual}
            onClick={() => {
              const b = splitCtc(form.sal.ctc_annual!, actor.company.settings.payroll, { pf: form.sal.pf_applicable, esi: form.sal.esi_applicable });
              setForm({ ...form, sal: { ...form.sal, ...b } });
              setSalaryTouched(true);
            }}
          >
            <Sparkles /> Auto-calculate breakup
          </Button>
          <p className="text-xs text-muted-foreground sm:max-w-[240px]">Basic 50% of gross · HRA 40% of basic · Conveyance ₹1,600 · Special = balance. Edit any component below.</p>
        </div>
        <div>
          <p className="mb-3 text-sm font-semibold">Monthly earnings</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {Money("basic", "Basic salary (+VDA)")}
            {Money("hra", "HRA")}
            {Money("conveyance", "Conveyance allowance")}
            {Money("special_allowance", "Special allowance")}
            {Money("other_allowances", "Other allowances")}
          </div>
        </div>
        <div>
          <p className="mb-3 text-sm font-semibold">Statutory deductions</p>
          <div className="mb-4 flex flex-wrap gap-5">
            {([["pf_applicable", "PF applicable"], ["esi_applicable", "ESI applicable"], ["pt_applicable", "Professional tax applicable"]] as const).map(([k, l]) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <Switch checked={form.sal[k]} onCheckedChange={(c) => setSal(k, c)} /> {l}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Computed label={`PF (employee ${actor.company.settings.payroll.pf_employee_rate}%)`} value={calc.pf_employee} />
            <Computed label={`ESI (${actor.company.settings.payroll.esi_employee_rate}%)`} value={calc.esi_employee} />
            <Computed label="Professional tax" value={calc.professional_tax} />
            <div className="max-w-full">{Money("tds", "TDS (monthly)")}</div>
          </div>
          {form.sal.esi_applicable && !calc.esi_eligible && <p className="mt-2 text-xs text-amber-600">Gross exceeds the ESI wage ceiling of {fmtMoney(actor.company.settings.payroll.esi_wage_ceiling)} — ESI will not be deducted.</p>}
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Computed label="Monthly gross salary" value={calc.gross_monthly} strong />
          <Computed label="Net salary (take-home)" value={calc.net_monthly} strong />
          <Computed label="Employer PF + ESI" value={calc.employer_pf + calc.employer_esi} />
          <Computed label="CTC (calculated, annual)" value={calc.ctc_annual} />
        </div>
        {editing && salaryTouched && (
          <Field label="Revision effective from" hint="A new salary structure is created; the previous one is kept in salary history.">
            <Input type="date" className="w-48" value={form.sal.effective_from ?? todayISO()} onChange={(ev) => setSal("effective_from", ev.target.value)} />
          </Field>
        )}
        <div>
          <p className="mb-3 text-sm font-semibold">Payment & bank account</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Payment mode">
              <SelectField value={form.fin.payment_mode ?? "bank_transfer"} onChange={(v) => setFin("payment_mode", v)} options={PAYMENT_MODES} />
            </Field>
            {FinT("bank_name", "Bank name")}
            {FinT("bank_account_number", "Account number", { digits: true })}
            {FinT("bank_ifsc", "IFSC code", { upper: true, placeholder: "ABCD0123456" })}
            {FinT("bank_branch", "Bank branch")}
            {FinT("account_holder_name", "Account holder name", { placeholder: form.e.full_name ?? "" })}
          </div>
        </div>
        <div>
          <p className="mb-3 text-sm font-semibold">PF & ESI registration</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {FinT("uan_number", "UAN", { digits: true })}
            {FinT("pf_number", "PF account number")}
            {FinT("esic_number", "ESIC number", { digits: true })}
          </div>
        </div>
      </div>
    ),
    documents: (
      <div className="space-y-6">
        {(showSalary || !editing) && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FinT("aadhaar_number", "Aadhaar number", { digits: true, placeholder: "12-digit Aadhaar" })}
            {FinT("pan_number", "PAN number", { upper: true, placeholder: "ABCDE1234F" })}
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DOCUMENT_CATEGORIES.map((d) => {
            const multi = MULTI_DOCS.includes(d.value);
            const files = form.docs[d.value] ?? [];
            return (
              <div key={d.value} className={cn("rounded-xl border p-3", files.length && "border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-500/5")}>
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-sm font-medium">{d.label}</p>
                  {files.length > 0 && <Check className="size-4 text-emerald-600" />}
                </div>
                <FileInput
                  value={multi ? files : files[0] ?? null}
                  multiple={multi}
                  accept="image/*,.pdf,.doc,.docx"
                  label={multi ? "Add files" : "Choose file"}
                  compact
                  onChange={(v) => setForm({ ...form, docs: { ...form.docs, [d.value]: Array.isArray(v) ? v : v ? [v] : [] } })}
                />
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">Files are stored privately and linked to this employee's ID. {editing && <Link className="text-brand-blue hover:underline" to={`/employees/${id}?tab=documents`}>View existing documents →</Link>}</p>
      </div>
    ),
    additional: (
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Field label="Skills" hint="Comma separated, e.g. Stitching, Overlock machine, MS Excel">
            <Input value={form.e.skillsText} onChange={(ev) => setE("skillsText", ev.target.value)} />
          </Field>
          {T("qualifications", "Qualifications / education")}
          <Field label="Previous experience">
            <Textarea rows={3} value={form.e.previous_experience ?? ""} onChange={(ev) => setE("previous_experience", ev.target.value)} />
          </Field>
          <Field label="Notes">
            <Textarea rows={3} value={form.e.notes ?? ""} onChange={(ev) => setE("notes", ev.target.value)} />
          </Field>
          <Field label="Employee description" className="lg:col-span-2">
            <Textarea rows={3} value={form.e.description ?? ""} onChange={(ev) => setE("description", ev.target.value)} placeholder="Role summary, responsibilities…" />
          </Field>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-semibold">Custom fields</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setE("custom_fields", [...form.e.custom_fields, { label: "", value: "" }])}>
              <Plus /> Add field
            </Button>
          </div>
          {form.e.custom_fields.length ? (
            <div className="space-y-2">
              {form.e.custom_fields.map((c, i) => (
                <div key={i} className="flex gap-2">
                  <Input placeholder="Field name" value={c.label} onChange={(ev) => setE("custom_fields", form.e.custom_fields.map((x, k) => (k === i ? { ...x, label: ev.target.value } : x)))} className="max-w-[240px]" />
                  <Input placeholder="Value" value={c.value} onChange={(ev) => setE("custom_fields", form.e.custom_fields.map((x, k) => (k === i ? { ...x, value: ev.target.value } : x)))} />
                  <Button type="button" variant="ghost" size="icon" onClick={() => setE("custom_fields", form.e.custom_fields.filter((_, k) => k !== i))} aria-label="Remove field">
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Add any extra information you track, e.g. Gratuity amount, Warning letters, Uniform size.</p>
          )}
        </div>
      </div>
    ),
    access: (
      <div className="space-y-5">
        {editing && existing.data?.emp.user_id ? (
          <div className="flex items-center gap-3 rounded-xl bg-emerald-50 p-4 text-sm dark:bg-emerald-500/10">
            <BadgeCheck className="size-6 text-emerald-600" /> This employee already has a login. Manage it under <Link to="/users" className="font-medium text-brand-blue">Users & Roles</Link>.
          </div>
        ) : (
          <>
            <label className="flex items-start gap-3 rounded-xl border p-4">
              <Switch checked={form.login.enabled} onCheckedChange={(c) => setLogin("enabled", c)} className="mt-0.5" disabled={!can("users", "add") && !can("employees", "add")} />
              <span>
                <span className="block font-medium">Generate employee login</span>
                <span className="text-sm text-muted-foreground">The employee can check in/out, apply for leave, download payslips and raise tickets from the self-service portal.</span>
              </span>
            </label>
            {form.login.enabled && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field label="Login email" required error={err("login_email")} htmlFor="login-email" hint={!form.login.email && (form.e.work_email || form.e.personal_email) ? "Leave blank to use the email shown" : undefined}>
                  <Input id="login-email" type="email" value={form.login.email} placeholder={form.e.work_email || form.e.personal_email || "name@company.com"} onChange={(ev) => setLogin("email", ev.target.value)} />
                </Field>
                <Field label="Temporary password" required error={err("login_password")} hint="Share securely; the employee can change it after signing in." htmlFor="login-password">
                  <Input id="login-password" value={form.login.password} onChange={(ev) => setLogin("password", ev.target.value)} />
                </Field>
                <Field label="Role" required error={err("login_role")} htmlFor="login-role">
                  <SelectField id="login-role" value={form.login.role_id} onChange={(v) => setLogin("role_id", v)} options={L.roleOptions} />
                </Field>
              </div>
            )}
          </>
        )}
        <div className="rounded-xl border bg-muted/30 p-4">
          <p className="mb-3 text-sm font-semibold">What happens when you save</p>
          <ol className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
            {["Unique Employee ID is generated", "Employee profile is created", "All information is saved to the database", "Login account is generated (if enabled)", "Department & reporting manager are assigned", "Employee record is activated", "Employee appears in Employee Management", "Linked to Attendance, Leave, Payroll & all modules"].map((s, i) => (
              <li key={s} className="flex items-center gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-blue/10 text-[11px] font-semibold text-brand-blue">{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
        </div>
      </div>
    ),
  };

  const current = sections[idx] ?? sections[0];

  return (
    <div ref={topRef} className="scroll-mt-20">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => nav(-1)} aria-label="Back">
            <ArrowLeft />
          </Button>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{editing ? `Edit employee · ${form.e.full_name}` : "Add new employee"}</h1>
            <p className="text-sm text-muted-foreground">{editing ? `${form.e.employee_code} · changes are tracked in the activity history` : "Direct onboarding — the employee is created, activated and connected to every module on save."}</p>
          </div>
        </div>
        <Button onClick={save} disabled={saving} className="bg-gradient-to-r from-[#172554] to-[#2563eb] text-white shadow-lg shadow-blue-900/25 hover:opacity-95">
          {saving ? <Loader2 className="animate-spin" /> : <Save />} {editing ? "Save changes" : "Save employee"}
        </Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-[250px_minmax(0,1fr)]">
        <Card className="h-fit gap-0 p-2 shadow-xs lg:sticky lg:top-24">
          <nav className="flex gap-1 overflow-x-auto lg:flex-col" aria-label="Form sections">
            {sections.map((s, i) => {
              const active = s.key === section;
              const hasErr = Object.keys(errors).some((k) => sectionOf(k) === s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setSection(s.key)}
                  className={cn("flex shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition", active ? "bg-secondary font-semibold text-secondary-foreground" : "text-muted-foreground hover:bg-muted")}
                >
                  <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold", active ? "bg-brand-blue text-white" : i < idx ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
                    {i < idx && !active ? <Check className="size-3.5" /> : s.letter}
                  </span>
                  <span className="hidden sm:inline lg:hidden xl:inline">{s.label}</span>
                  <span className="sm:hidden lg:inline xl:hidden">{s.short}</span>
                  {hasErr && <span className="ml-auto size-2 rounded-full bg-destructive" />}
                </button>
              );
            })}
          </nav>
        </Card>

        <Card className="gap-0 py-0 shadow-xs">
          <div className="flex items-center gap-3 border-b px-6 py-4">
            <span className="flex size-9 items-center justify-center rounded-xl bg-secondary text-brand-blue">
              <current.icon className="size-5" />
            </span>
            <div>
              <p className="text-xs font-semibold text-muted-foreground">SECTION {current.letter}</p>
              <h2 className="font-semibold">{current.label}</h2>
            </div>
          </div>
          <div className="p-6">{sectionBody[current.key]}</div>
          <div className="flex items-center justify-between border-t px-6 py-4">
            <Button variant="outline" onClick={() => go(-1)} disabled={idx === 0}>
              <ArrowLeft /> Previous
            </Button>
            {idx < sections.length - 1 ? (
              <Button variant="secondary" onClick={() => go(1)}>
                Next <ArrowRight />
              </Button>
            ) : (
              <Button onClick={save} disabled={saving}>
                {saving ? <Loader2 className="animate-spin" /> : <Save />} {editing ? "Save changes" : "Save employee"}
              </Button>
            )}
          </div>
        </Card>
      </div>

      <Dialog open={!!done} onOpenChange={(o) => !o && nav(`/employees/${done?.employee.id}`)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="items-center text-center">
            <div className="mb-2 flex size-14 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-500/15">
              <CheckCircle2 className="size-8 text-emerald-600" />
            </div>
            <DialogTitle>Employee onboarded successfully</DialogTitle>
            <DialogDescription>
              <span className="font-semibold text-foreground">{done?.employee.full_name}</span> was created with ID{" "}
              <span className="rounded bg-secondary px-1.5 py-0.5 font-mono font-semibold text-secondary-foreground">{done?.employee.employee_code}</span>
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1.5 text-sm">
            {[
              ["Employee ID generated", true],
              ["Profile created & saved", true],
              ["Department assigned", !!done?.employee.department_id],
              ["Reporting manager assigned", !!done?.employee.reporting_manager_id],
              ["Login account generated", done?.loginCreated ?? false],
              ["Employee record activated", true],
              ["Visible in Employee Management", true],
              ["Connected to Attendance, Leave & Payroll", true],
            ].map(([l, ok]) => (
              <li key={String(l)} className="flex items-center gap-2">
                {ok ? <CheckCircle2 className="size-4 text-emerald-600" /> : <span className="size-4 rounded-full border-2 border-muted-foreground/30" />}
                <span className={ok ? "" : "text-muted-foreground"}>{l}{!ok ? (l === "Login account generated" ? " (skipped)" : " (not set)") : ""}</span>
              </li>
            ))}
          </ul>
          <DialogFooter className="gap-2 sm:justify-center">
            <Button variant="outline" onClick={() => { setDone(null); setForm(null); setSection("personal"); setErrors({}); }}>
              <UserPlus /> Add another
            </Button>
            <Button onClick={() => nav(`/employees/${done?.employee.id}`)}>View profile</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
