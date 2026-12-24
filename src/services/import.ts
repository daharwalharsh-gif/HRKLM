import { db } from "@/data";
import type { Employee } from "@/data/types";
import type { ImportRecord } from "@/lib/import-map";
import { salaryBreakup } from "@/lib/import-map";
import { titleCase } from "@/lib/format";
import { logAudit } from "./audit";
import { type Actor } from "./common";
import { buildSalaryRow, initLeaveBalances } from "./employees";

export interface ImportOptions {
  createMasters: boolean;
  updateExisting: boolean;
  initLeave: boolean;
}

export interface ImportSummary {
  created: number;
  updated: number;
  skipped: number;
  failed: { row: number; name: string; error: string }[];
  mastersCreated: string[];
}

const key = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

async function ensureMasters(names: (string | null)[], table: "departments" | "designations" | "branches", create: boolean, created: string[]) {
  const { rows } = await db.list(table);
  const map = new Map<string, string>(rows.map((r) => [key(r.name), r.id]));
  const missing = [...new Set(names.filter((n): n is string => !!n && !map.has(key(n))).map((n) => titleCase(n)))];
  if (create && missing.length) {
    const base = table === "designations" ? { level: null, department_id: null, description: null, is_active: true } : table === "departments" ? { code: null, description: null, head_employee_id: null, is_active: true } : { code: null, address: null, city: null, state: null, is_head_office: false, is_active: true };
    const inserted = await db.insert(table, missing.map((name) => ({ name, ...base })) as never[]);
    for (const r of inserted as { id: string; name: string }[]) map.set(key(r.name), r.id);
    created.push(...missing.map((m) => `${table.slice(0, -1)}: ${m}`));
  }
  return (name: string | null) => (name ? map.get(key(name)) ?? null : null);
}

export async function importEmployees(actor: Actor, records: ImportRecord[], opts: ImportOptions, onProgress?: (done: number, total: number) => void): Promise<ImportSummary> {
  const summary: ImportSummary = { created: 0, updated: 0, skipped: 0, failed: [], mastersCreated: [] };
  const valid = records.filter((r) => !r.errors.length);
  summary.skipped += records.length - valid.length;
  for (const r of records.filter((r) => r.errors.length)) summary.failed.push({ row: r.row, name: r.employee.full_name ?? "", error: r.errors.join("; ") });

  const deptId = await ensureMasters(valid.map((r) => r.department), "departments", opts.createMasters, summary.mastersCreated);
  const desigId = await ensureMasters(valid.map((r) => r.designation), "designations", opts.createMasters, summary.mastersCreated);
  const branchId = await ensureMasters(valid.map((r) => r.branch), "branches", opts.createMasters, summary.mastersCreated);

  const { rows: existing } = await db.list("employees");
  const byCode = new Map(existing.map((e) => [e.employee_code.toUpperCase(), e]));
  const { rows: defaultShift } = await db.list("shifts", { filters: [{ col: "is_active", op: "eq", value: true }], limit: 1 });

  let done = 0;
  const total = valid.length;
  const created: { rec: ImportRecord; emp: Employee }[] = [];

  for (const rec of valid) {
    const e: Partial<Employee> = {
      ...rec.employee,
      department_id: deptId(rec.department),
      designation_id: desigId(rec.designation),
      branch_id: branchId(rec.branch),
      employee_category: rec.employee.salary_type === "piece_rate" || rec.employee.skill_level === "unskilled" ? "worker" : null,
      work_mode: "office",
      login_enabled: false,
    };
    const match = rec.employee.employee_code ? byCode.get(rec.employee.employee_code.toUpperCase()) : undefined;
    try {
      if (match) {
        if (!opts.updateExisting) {
          summary.skipped++;
        } else {
          const patch = Object.fromEntries(Object.entries(e).filter(([k, v]) => v !== null && v !== undefined && v !== "" && k !== "employee_code")) as Partial<Employee>;
          await db.update("employees", match.id, patch);
          await upsertFinancials(match.id, rec);
          summary.updated++;
        }
      } else {
        if (!e.shift_id && defaultShift[0]) e.shift_id = defaultShift[0].id;
        const [emp] = await db.insert("employees", [e]);
        byCode.set(emp.employee_code.toUpperCase(), emp);
        created.push({ rec, emp });
        summary.created++;
      }
    } catch (err) {
      summary.failed.push({ row: rec.row, name: rec.employee.full_name ?? "", error: (err as Error).message });
    }
    done++;
    if (done % 5 === 0 || done === total) onProgress?.(done, total);
  }

  // Statutory, bank, salary & leave for newly created employees
  const fin = created.map(({ rec, emp }) => ({ ...rec.financials, employee_id: emp.id }));
  for (let i = 0; i < fin.length; i += 100) await db.insert("employee_financials", fin.slice(i, i + 100), { returning: false });
  const sal = created
    .filter(({ rec }) => rec.salary.gross != null || rec.salary.basic != null)
    .map(({ rec, emp }) => {
      const b = salaryBreakup(rec.salary);
      const gross = b.basic + b.hra + b.conveyance + b.special_allowance + b.other_allowances;
      return buildSalaryRow(
        emp.id,
        { ...b, pf_applicable: !!rec.financials.uan_number, esi_applicable: !!rec.financials.esic_number || gross <= actor.company.settings.payroll.esi_wage_ceiling, pt_applicable: true, remarks: "Imported from employee master" },
        actor,
        emp.date_of_joining,
      );
    });
  for (let i = 0; i < sal.length; i += 100) await db.insert("salary_structures", sal.slice(i, i + 100), { returning: false });
  if (opts.initLeave) for (const { emp } of created) if (["active", "probation", "on_notice"].includes(emp.status)) await initLeaveBalances(emp).catch(() => undefined);

  // Resolve reporting managers by name or code
  const all = [...byCode.values()];
  for (const { rec, emp } of created) {
    if (!rec.reportingManager) continue;
    const k = key(rec.reportingManager);
    const m = all.find((x) => key(x.employee_code) === k || key(x.full_name) === k);
    if (m && m.id !== emp.id) await db.update("employees", emp.id, { reporting_manager_id: m.id }).catch(() => undefined);
  }

  await logAudit("import", "employees", null, null, `Imported employees: ${summary.created} created, ${summary.updated} updated, ${summary.skipped} skipped`).catch(() => undefined);
  return summary;
}

async function upsertFinancials(employeeId: string, rec: ImportRecord) {
  const patch = Object.fromEntries(Object.entries(rec.financials).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  const { rows } = await db.list("employee_financials", { filters: [{ col: "employee_id", op: "eq", value: employeeId }] }).catch(() => ({ rows: [] as never[] }));
  if (rows[0]) await db.update("employee_financials", (rows[0] as { id: string }).id, patch);
  else await db.insert("employee_financials", [{ ...patch, employee_id: employeeId }], { returning: false });
}
