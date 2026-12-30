#!/usr/bin/env node
/**
 * Validates supabase/migrations against a real PostgreSQL engine (PGlite,
 * Postgres compiled to WASM) — no Docker or Supabase project required.
 *
 *   node scripts/validate-migrations.mjs        (npm run test:sql)
 *
 * 1. Stubs the parts of Supabase the migrations rely on (auth schema,
 *    auth.uid(), anon/authenticated/service_role roles, storage schema).
 * 2. Applies every migration in order (fails with the file name on error).
 * 3. Checks the schema matches the TypeScript contract in src/data/types.ts.
 * 4. Runs behavioural assertions as different users (RLS, triggers, RPCs)
 *    by switching to the `authenticated` role with a JWT `sub` claim.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(root, "supabase", "migrations");

let failures = 0;
let passes = 0;
const ok = (msg) => {
  passes++;
  console.log(`  \u2713 ${msg}`);
};
const fail = (msg, detail) => {
  failures++;
  console.log(`  \u2717 ${msg}${detail ? `\n      ${detail}` : ""}`);
};
const check = (cond, msg, detail) => (cond ? ok(msg) : fail(msg, detail));

const db = new PGlite({ extensions: { pgcrypto } });

// ---------------------------------------------------------------------------
// Supabase stubs
// ---------------------------------------------------------------------------
const STUB_SQL = `
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;

create schema if not exists auth;
create table auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb default '{}'::jsonb
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create or replace function auth.role() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '')
$$;
grant usage on schema auth to anon, authenticated, service_role;

create schema if not exists storage;
create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now()
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text not null,
  owner uuid,
  created_at timestamptz default now()
);
create or replace function storage.foldername(name text) returns text[] language plpgsql immutable as $$
declare _parts text[];
begin
  _parts := string_to_array(name, '/');
  return _parts[1:array_length(_parts, 1) - 1];
end $$;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects, storage.buckets to authenticated, service_role;
`;

const POST_SQL = `
grant usage on schema public, app to anon, authenticated, service_role;
grant all on all tables in schema public to authenticated, service_role;
grant all on all sequences in schema public to authenticated, service_role;
grant select on auth.users to service_role;
`;

console.log("\nApplying Supabase stubs …");
await db.exec(STUB_SQL);

console.log("Applying migrations …");
const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
for (const f of files) {
  const sql = readFileSync(join(migrationsDir, f), "utf8");
  try {
    await db.exec(sql);
    ok(`migration ${f}`);
  } catch (e) {
    fail(`migration ${f}`, e.message);
    console.log(`\nMigration failed — aborting. (${f})`);
    process.exit(1);
  }
}
await db.exec(POST_SQL);

// ---------------------------------------------------------------------------
// Contract check: tables & columns vs src/data/types.ts
// ---------------------------------------------------------------------------
console.log("\nContract: schema vs src/data/types.ts");
{
  const ts = readFileSync(join(root, "src", "data", "types.ts"), "utf8");
  const interfaces = new Map();
  const re = /(?:export )?interface (\w+)(?: extends (\w+))? \{([\s\S]*?)\n\}/g;
  let m;
  while ((m = re.exec(ts))) {
    const fields = [];
    for (const line of m[3].split("\n")) {
      const fm = /^\s{2}(\w+)(\?)?:/.exec(line);
      if (fm) fields.push({ name: fm[1], optional: !!fm[2] });
    }
    interfaces.set(m[1], { base: m[2] ?? null, fields });
  }
  const allFields = (name) => {
    const it = interfaces.get(name);
    if (!it) return [];
    const own = it.fields;
    const inherited = it.base ? allFields(it.base) : [];
    const map = new Map();
    for (const f of [...inherited, ...own]) map.set(f.name, f);
    return [...map.values()];
  };
  const registry = interfaces.get("Tables");
  const tableMap = new Map();
  for (const line of ts.slice(ts.indexOf("export interface Tables {")).split("\n").slice(1)) {
    const tm = /^\s{2}(\w+): (\w+);/.exec(line);
    if (tm) tableMap.set(tm[1], tm[2]);
    if (/^\}/.test(line)) break;
  }
  check(registry && tableMap.size === 34, `Tables registry lists 34 tables (found ${tableMap.size})`);

  const { rows: dbTables } = await db.query(
    `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const dbTableSet = new Set(dbTables.map((r) => r.table_name));
  const missing = [...tableMap.keys()].filter((t) => !dbTableSet.has(t));
  const extra = [...dbTableSet].filter((t) => !tableMap.has(t));
  check(missing.length === 0, "every registry table exists in the database", missing.join(", "));
  check(extra.length === 0, "no tables outside the registry", extra.join(", "));
  const forbidden = [...dbTableSet].filter((t) => /candidate|recruit|interview|applicant|job_opening|resume/i.test(t));
  check(forbidden.length === 0, "no recruitment / candidate / interview tables", forbidden.join(", "));

  const { rows: cols } = await db.query(
    `select table_name, column_name from information_schema.columns where table_schema = 'public'`,
  );
  const colsByTable = new Map();
  for (const c of cols) {
    if (!colsByTable.has(c.table_name)) colsByTable.set(c.table_name, new Set());
    colsByTable.get(c.table_name).add(c.column_name);
  }
  const problems = [];
  for (const [table, iface] of tableMap) {
    const dbCols = colsByTable.get(table) ?? new Set();
    const fields = allFields(iface);
    for (const f of fields) {
      if (!dbCols.has(f.name) && !f.optional) problems.push(`${table}.${f.name} missing in DB`);
    }
    const tsNames = new Set(fields.map((f) => f.name));
    for (const c of dbCols) if (!tsNames.has(c)) problems.push(`${table}.${c} not in types.ts`);
  }
  check(problems.length === 0, "every column matches the TypeScript interfaces", problems.join("; "));

  const { rows: emp } = await db.query(
    `select count(*)::int as n from information_schema.columns c
       join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
      where c.table_schema = 'public' and c.column_name = 'employee_id' and t.table_type = 'BASE TABLE'`,
  );
  const { rows: fks } = await db.query(`
    select tc.table_name
      from information_schema.table_constraints tc
      join information_schema.key_column_usage k on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema
      join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
     where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'
       and k.column_name = 'employee_id' and ccu.table_name = 'employees'`);
  const fkTables = new Set(fks.map((r) => r.table_name));
  // audit_logs intentionally has no FK (history must survive deletions)
  check(
    fkTables.size === emp[0].n - 1 && !fkTables.has("audit_logs"),
    `employee_id is a FK to employees on every employee-related table (${fkTables.size})`,
  );
}

// ---------------------------------------------------------------------------
// Identity helpers
// ---------------------------------------------------------------------------
async function as(uid, sql, params = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ""}', false); set role authenticated;`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}
async function asPostgres(sql, params = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  return db.query(sql, params);
}
async function expectError(label, fn, pattern) {
  try {
    await fn();
    fail(label, "expected an error but the statement succeeded");
  } catch (e) {
    if (pattern && !pattern.test(e.message)) fail(label, `unexpected error: ${e.message}`);
    else ok(label);
  }
}

const A = randomUUID(); // Alice — Acme super admin
const B = randomUUID(); // Bob   — Beta super admin
const C = randomUUID(); // Carol — Acme employee (self-service)
const D = randomUUID(); // Dave  — Acme HR executive (no payroll rights)
await asPostgres(
  `insert into auth.users (id, email) values ($1,'alice@acme.test'), ($2,'bob@beta.test'), ($3,'carol@acme.test'), ($4,'dave@acme.test')`,
  [A, B, C, D],
);

// ---------------------------------------------------------------------------
console.log("\nBootstrap & company isolation");
const acme = (await as(A, `select public.bootstrap_company('Acme', 'Alice') as id`)).rows[0].id;
const beta = (await as(B, `select public.bootstrap_company('Beta', 'Bob') as id`)).rows[0].id;
check(acme && beta && acme !== beta, "bootstrap_company creates two separate companies");

{
  const { rows } = await as(A, `select id, name, settings from companies`);
  check(rows.length === 1 && rows[0].name === "Acme", "Alice sees only Acme");
  check(rows[0].settings?.attendance?.unmarked_as === "absent", "company settings default includes attendance.unmarked_as");
  const lp = rows[0].settings?.leave_policy ?? {};
  check(lp.el_days_per_earned === 20 && lp.el_min_days === 20 && lp.el_hold_limit === 30 && lp.el_encash_divisor === 26 && lp.cl_per_year === 7,
    "company settings default includes the EL leave_policy (20 / 20 / 30 / 26 / 7)");
  const clq = await as(A, `select annual_quota from leave_types where code = 'CL'`);
  check(Number(clq.rows[0]?.annual_quota) === 7, "default Casual Leave quota is 7 a year");
  const roles = await as(A, `select key, scope, company_id from roles`);
  check(roles.rows.length === 9 && roles.rows.every((r) => r.company_id === acme), "Alice sees the 9 Acme system roles only");
  const perms = await as(A, `select count(*)::int as n from permissions`);
  check(perms.rows[0].n === 162, `9 roles x 18 modules = 162 permission rows (got ${perms.rows[0].n})`);
  const hrExec = await as(
    A,
    `select p.* from permissions p join roles r on r.id = p.role_id where r.key = 'hr_executive' and p.module in ('employees','payroll','leave') order by p.module`,
  );
  const byMod = Object.fromEntries(hrExec.rows.map((r) => [r.module, r]));
  check(
    byMod.employees.can_view && byMod.employees.can_add && byMod.employees.can_edit && !byMod.employees.can_delete &&
      byMod.employees.can_export && !byMod.payroll.can_view && byMod.leave.can_approve,
    "HR Executive matrix expanded like expandMatrix (employees v/a/e/x, no payroll, leave approve)",
  );
  const wf = await as(A, `select key, steps, settings from workflows order by key`);
  check(wf.rows.length === 5 && wf.rows.find((w) => w.key === "employee_creation").settings.default_password === "Welcome@123", "5 workflows seeded with settings");
  const lt = await as(A, `select count(*)::int as n from leave_types`);
  const sc = await as(A, `select count(*)::int as n from salary_components`);
  const br = await as(A, `select count(*)::int as n from branches where is_head_office`);
  check(lt.rows[0].n === 5 && sc.rows[0].n === 9 && br.rows[0].n === 1, "default leave types (5), salary components (9) and head office seeded");
  const me = await as(A, `select u.full_name, r.key from users u join roles r on r.id = u.role_id where u.id = $1`, [A]);
  check(me.rows[0]?.key === "super_admin" && me.rows[0]?.full_name === "Alice", "caller becomes Super Admin");
}
await expectError("bootstrap_company refuses a second company for the same user", () =>
  as(A, `select public.bootstrap_company('Acme 2', 'Alice')`), /already belongs/);
{
  const { rows } = await as(B, `select name from companies`);
  check(rows.length === 1 && rows[0].name === "Beta", "Bob sees only Beta");
  const roles = await as(B, `select count(*)::int as n from roles where company_id = $1`, [acme]);
  check(roles.rows[0].n === 0, "Bob cannot see Acme roles");
}

// ---------------------------------------------------------------------------
console.log("\nEmployee codes");
const e1 = (await as(A, `insert into employees (full_name, date_of_joining) values ('Employee One', '2024-01-01') returning id, employee_code, company_id`)).rows[0];
check(e1.employee_code === "EMP-0001", `first employee gets EMP-0001 (got ${e1.employee_code})`);
check(e1.company_id === acme, "company_id defaulted from the caller");
const e7 = (await as(A, `insert into employees (full_name, date_of_joining, employee_code) values ('Imported Seven', '2012-04-02', 'EMP-0007') returning id, employee_code`)).rows[0];
check(e7.employee_code === "EMP-0007", "explicit employee code is kept");
const e8 = (await as(A, `insert into employees (full_name, date_of_joining) values ('Employee Eight', '2024-02-01') returning id, employee_code`)).rows[0];
check(e8.employee_code === "EMP-0008", `counter jumps past imported code -> EMP-0008 (got ${e8.employee_code})`);
await expectError("duplicate employee code rejected", () =>
  as(A, `insert into employees (full_name, date_of_joining, employee_code) values ('Dup', '2024-01-01', 'EMP-0007')`), /duplicate|unique/i);
{
  const { rows } = await as(B, `select count(*)::int as n from employees`);
  check(rows[0].n === 0, "Bob (Beta) cannot see Acme employees");
  const bEmp = (await as(B, `insert into employees (full_name, date_of_joining) values ('Beta One', '2024-01-01') returning employee_code`)).rows[0];
  check(bEmp.employee_code === "EMP-0001", "employee numbering is per company");
}
await expectError("Bob cannot write attendance for an Acme employee", () =>
  as(B, `insert into attendance (employee_id, date, status, source) values ($1, '2024-05-01', 'present', 'manual')`, [e1.id]),
  /row-level security|violates/i);

// ---------------------------------------------------------------------------
console.log("\nSelf-service employee (Carol)");
const carol = (await as(A, `insert into employees (full_name, date_of_joining, mobile) values ('Carol', '2023-03-01', '111') returning id, employee_code`)).rows[0];
const roleIds = Object.fromEntries((await as(A, `select key, id from roles`)).rows.map((r) => [r.key, r.id]));
await asPostgres(
  `insert into users (id, company_id, email, full_name, role_id, employee_id) values ($1, $2, 'carol@acme.test', 'Carol', $3, $4)`,
  [C, acme, roleIds.employee, carol.id],
);
await asPostgres(
  `insert into users (id, company_id, email, full_name, role_id) values ($1, $2, 'dave@acme.test', 'Dave', $3)`,
  [D, acme, roleIds.hr_executive],
);
await as(A, `insert into salary_structures (employee_id, effective_from, basic, gross_monthly) values ($1, '2024-01-01', 20000, 30000), ($2, '2023-03-01', 15000, 22000)`, [e1.id, carol.id]);
await as(A, `insert into employee_financials (employee_id, aadhaar_number, pan_number, bank_account_number) values ($1, '123456789012', 'ABCDE1234F', '00112233445566')`, [carol.id]);
{
  const own = await as(C, `select id from employees`);
  check(own.rows.length === 1 && own.rows[0].id === carol.id, "Carol sees only her own employee row");
  const sal = await as(C, `select employee_id from salary_structures`);
  check(sal.rows.length === 1 && sal.rows[0].employee_id === carol.id, "Carol sees her own salary structure, not others'");
  const fin = await as(C, `select employee_id from employee_financials`);
  check(fin.rows.length === 1, "Carol sees her own bank/statutory details");
  const dir = await as(C, `select * from public.employee_directory()`);
  const codes = dir.rows.map((r) => r.employee_code).sort();
  check(dir.rows.length === 4 && codes.join(",") === "EMP-0001,EMP-0007,EMP-0008,EMP-0009", `employee_directory() returns Acme only (${codes.join(",")})`);
  check(dir.rows.every((r) => !("mobile" in r) && !("date_of_birth" in r)), "directory exposes no sensitive columns");
  const upd = await as(C, `select * from public.update_my_profile($1::jsonb)`, [JSON.stringify({ mobile: "9999999999", full_name: "Hacked", status: "terminated" })]);
  check(upd.rows[0]?.mobile === "9999999999" && upd.rows[0]?.full_name === "Carol" && upd.rows[0]?.status === "active",
    "update_my_profile changes whitelisted fields only");
  const direct = await as(C, `update employees set full_name = 'Hacked' where id = $1 returning id`, [carol.id]);
  check(direct.rows.length === 0, "Carol cannot update her employee row directly");
}
{
  const dirB = await as(B, `select count(*)::int as n from public.employee_directory()`);
  check(dirB.rows[0].n === 1, "Bob's directory only lists Beta employees");
}

// ---------------------------------------------------------------------------
console.log("\nHR Executive (Dave) — no payroll rights");
{
  const emps = await as(D, `select count(*)::int as n from employees`);
  check(emps.rows[0].n === 4, "Dave sees all Acme employees (company scope)");
  const sal = await as(D, `select count(*)::int as n from salary_structures`);
  check(sal.rows[0].n === 0, "Dave cannot read salary structures");
  const fin = await as(D, `select count(*)::int as n from employee_financials`);
  check(fin.rows[0].n === 0, "Dave cannot read bank/statutory details");
  await as(D, `insert into salary_structures (employee_id, effective_from, basic) values ($1, '2024-06-01', 21000)`, [e8.id]);
  const cnt = await asPostgres(`select count(*)::int as n from salary_structures where employee_id = $1`, [e8.id]);
  check(cnt.rows[0].n === 1, "Dave can write salary during onboarding (insert without RETURNING)");
  const aud = await as(D, `select entity from audit_logs where entity in ('salary_structures','employee_financials')`);
  check(aud.rows.length === 0, "Dave cannot read salary/bank changes through audit logs");
}

// ---------------------------------------------------------------------------
console.log("\nAudit trail");
{
  const { rows } = await asPostgres(`select new_data from audit_logs where entity = 'employee_financials' and action = 'create'`);
  check(rows.length === 1 && rows[0].new_data.aadhaar_number === "XXXX9012" && rows[0].new_data.bank_account_number === "XXXX5566",
    `sensitive identifiers masked in audit JSON (${rows[0]?.new_data?.aadhaar_number})`);
  const emp = await asPostgres(`select actor_name, employee_id, entity_id from audit_logs where entity = 'employees' and action = 'create' and company_id = $1`, [acme]);
  check(emp.rows.length === 4 && emp.rows.every((r) => r.actor_name === "Alice" && r.employee_id === r.entity_id),
    "employee creation logged with actor and employee_id");
  const upd = await asPostgres(`select count(*)::int as n from audit_logs where entity = 'employees' and action = 'update' and employee_id = $1`, [carol.id]);
  check(upd.rows[0].n === 1, "profile update logged");
  const comp = await asPostgres(`select count(*)::int as n from audit_logs where entity = 'companies' and action = 'update'`);
  check(comp.rows[0].n === 0, "employee-counter bumps are not logged as company edits");
  const mine = await as(C, `select employee_id from audit_logs`);
  check(mine.rows.length > 0 && mine.rows.every((r) => r.employee_id === carol.id), "Carol sees only audit entries about herself");
  await expectError("audit logs are append-only for clients", async () => {
    const r = await as(A, `update audit_logs set summary = 'x' returning id`);
    if (r.rows.length === 0) throw new Error("no rows updated");
  });
}

// ---------------------------------------------------------------------------
console.log("\nAttendance lock guard");
{
  const att = (await as(A, `insert into attendance (employee_id, date, status, source) values ($1, '2025-01-05', 'present', 'manual') returning id`, [carol.id])).rows[0];
  await as(A, `update attendance set is_locked = true where id = $1`, [att.id]);
  await expectError("locked attendance cannot be edited", () =>
    as(A, `update attendance set status = 'absent' where id = $1`, [att.id]), /locked/);
  await expectError("locked attendance cannot be deleted", () =>
    as(A, `delete from attendance where id = $1`, [att.id]), /locked/);
  const unlock = await as(A, `update attendance set is_locked = false where id = $1 returning is_locked`, [att.id]);
  check(unlock.rows[0]?.is_locked === false, "payroll editor can unlock a row");
  await as(A, `insert into payroll (month, attendance_locked) values ('2025-01-01', true)`);
  await expectError("no new attendance in a payroll-locked month", () =>
    as(A, `insert into attendance (employee_id, date, status, source) values ($1, '2025-01-06', 'present', 'manual')`, [carol.id]), /locked/);
  await expectError("payroll month must be the first of the month", () =>
    as(A, `insert into payroll (month) values ('2025-02-15')`), /check/i);
}

// ---------------------------------------------------------------------------
console.log("\nSelf-service guards");
{
  const today = (await asPostgres(`select (now() at time zone 'Asia/Kolkata')::date::text as d`)).rows[0].d;
  const cl = (await as(C, `select id from leave_types where code = 'CL'`)).rows[0].id;
  const lr = (await as(C, `insert into leave_requests (employee_id, leave_type_id, from_date, to_date, days, reason) values ($1, $2, $3, $3, 1, 'Personal') returning id, status`, [carol.id, cl, today])).rows[0];
  check(lr.status === "pending", "Carol applies for leave");
  await expectError("Carol cannot approve her own leave", () =>
    as(C, `update leave_requests set status = 'approved' where id = $1`, [lr.id]), /not allowed|cannot/);
  await expectError("Carol cannot create pre-approved leave", () =>
    as(C, `insert into leave_requests (employee_id, leave_type_id, from_date, to_date, days, status) values ($1, $2, $3, $3, 1, 'approved')`, [carol.id, cl, today]), /cannot/);
  const cancel = await as(C, `update leave_requests set status = 'cancelled' where id = $1 returning status`, [lr.id]);
  check(cancel.rows[0]?.status === "cancelled", "Carol can cancel her own leave");
  const lr2 = (await as(C, `insert into leave_requests (employee_id, leave_type_id, from_date, to_date, days, reason) values ($1, $2, $3, $3, 1, 'Trip') returning id`, [carol.id, cl, today])).rows[0];
  await as(A, `update leave_requests set status = 'approved' where id = $1`, [lr2.id]);
  await expectError("Carol cannot cancel leave HR has already approved", () =>
    as(C, `update leave_requests set status = 'cancelled' where id = $1`, [lr2.id]), /no longer/);

  const att = await as(C, `insert into attendance (employee_id, date, check_in, status, source) values ($1, $2, now(), 'present', 'web') returning id`, [carol.id, today]);
  check(att.rows.length === 1, "Carol can check in for today");
  const out = await as(C, `update attendance set check_out = now(), work_minutes = 480 where id = $1 returning work_minutes`, [att.rows[0].id]);
  check(out.rows[0]?.work_minutes === 480, "Carol can check out");
  await expectError("Carol cannot back-date attendance", () =>
    as(C, `insert into attendance (employee_id, date, status, source) values ($1, '2024-06-03', 'present', 'web')`, [carol.id]), /today/);

  await expectError("Carol cannot submit an already-completed exit", () =>
    as(C, `insert into exit_requests (employee_id, resignation_date, status) values ($1, $2, 'completed')`, [carol.id, today]), /cannot/);
  const ex = await as(C, `insert into exit_requests (employee_id, resignation_date, reason) values ($1, $2, 'Relocating') returning id`, [carol.id, today]);
  check(ex.rows.length === 1, "Carol can submit a resignation");
  const wd = await as(C, `update exit_requests set status = 'withdrawn' where id = $1 returning status`, [ex.rows[0].id]);
  check(wd.rows[0]?.status === "withdrawn", "Carol can withdraw her resignation");
  const cx = (await as(C, `insert into exit_requests (employee_id, resignation_date, reason) values ($1, $2, 'Second try') returning id`, [carol.id, today])).rows[0];
  const cn = await as(A, `update exit_requests set status = 'cancelled', remarks = 'Cancelled by HR' where id = $1 returning status`, [cx.id]);
  check(cn.rows[0]?.status === "cancelled", "HR can cancel an exit under way (0009)");
  await expectError("Carol cannot cancel an exit herself", () => as(C, `update exit_requests set status = 'cancelled' where id = $1`, [cx.id]), /cannot|not allowed|no longer/);

  const exp = (await as(C, `insert into expenses (employee_id, title, category, expense_date, amount) values ($1, 'Taxi', 'travel', $2, 450) returning id`, [carol.id, today])).rows[0];
  await expectError("Carol cannot approve her own expense", () =>
    as(C, `update expenses set status = 'approved' where id = $1`, [exp.id]), /cannot/);
  const appr = await as(A, `update expenses set status = 'approved', approver_id = $2, approved_at = now() where id = $1 returning status`, [exp.id, A]);
  check(appr.rows[0]?.status === "approved", "admin approves the expense");
  await expectError("Carol cannot delete an approved expense", () =>
    as(C, `delete from expenses where id = $1`, [exp.id]), /no longer/);

  await expectError("Carol cannot change her own role", () =>
    as(C, `update users set role_id = $2 where id = $1`, [C, roleIds.super_admin]), /only update/);
  const login = await as(C, `update users set last_login_at = now() where id = $1 returning id`, [C]);
  check(login.rows.length === 1, "Carol can stamp her last login");
  await expectError("roles from another company are rejected", async () => {
    const betaRole = (await as(B, `select id from roles where key = 'employee'`)).rows[0].id;
    await as(A, `update users set role_id = $2 where id = $1`, [C, betaRole]);
  }, /Role does not belong/);
}

// ---------------------------------------------------------------------------
console.log("\nNotifications");
{
  await as(A, `insert into notifications (user_id, title) values ($1, 'Welcome Carol')`, [C]);
  const mine = await as(C, `select title from notifications`);
  check(mine.rows.length === 1, "Carol sees her notification");
  const theirs = await as(B, `select count(*)::int as n from notifications`);
  check(theirs.rows[0].n === 0, "Bob sees no Acme notifications");
  const alice = await as(A, `select count(*)::int as n from notifications`);
  check(alice.rows[0].n === 0, "notifications are private even to admins");
  await expectError("cannot notify a user of another company", () =>
    as(B, `insert into notifications (user_id, title) values ($1, 'Hi')`, [C]), /row-level security|violates/i);
}

// ---------------------------------------------------------------------------
console.log("\nPayroll & payslips visibility");
{
  const run = (await as(A, `select id from payroll where month = '2025-01-01'`)).rows[0];
  const slip = (await as(A, `insert into payslips (employee_id, payroll_id, month, net_pay) values ($1, $2, '2025-01-01', 21000) returning id`, [carol.id, run.id])).rows[0];
  const draft = await as(C, `select count(*)::int as n from payslips`);
  check(draft.rows[0].n === 0, "draft payslip hidden from the employee");
  const runHidden = await as(C, `select count(*)::int as n from payroll`);
  check(runHidden.rows[0].n === 0, "draft payroll run hidden from the employee");
  await as(A, `update payslips set status = 'approved' where id = $1`, [slip.id]);
  await as(A, `update payroll set status = 'approved' where id = $1`, [run.id]);
  const approved = await as(C, `select net_pay from payslips`);
  check(approved.rows.length === 1 && Number(approved.rows[0].net_pay) === 21000, "approved payslip visible to the employee");
  const runVisible = await as(C, `select count(*)::int as n from payroll`);
  check(runVisible.rows[0].n === 1, "approved payroll run visible to the employee");
  const daveSlips = await as(D, `select count(*)::int as n from payslips`);
  check(daveSlips.rows[0].n === 0, "HR Executive cannot see payslips");
}

// ---------------------------------------------------------------------------
console.log("\nTicket & asset numbering");
{
  const t1 = (await as(C, `insert into helpdesk_tickets (employee_id, category, subject) values ($1, 'payroll', 'Payslip query') returning ticket_no`, [carol.id])).rows[0];
  const t2 = (await as(C, `insert into helpdesk_tickets (employee_id, category, subject) values ($1, 'leave', 'Leave balance') returning ticket_no`, [carol.id])).rows[0];
  check(t1.ticket_no === "HD-00001" && t2.ticket_no === "HD-00002", `ticket numbers ${t1.ticket_no}, ${t2.ticket_no}`);
  const a1 = (await as(A, `insert into assets (name, category) values ('Laptop', 'laptop') returning asset_code`)).rows[0];
  const a2 = (await as(A, `insert into assets (name, category, employee_id, status) values ('Phone', 'mobile', $1, 'assigned') returning asset_code`, [carol.id])).rows[0];
  check(a1.asset_code === "AST-0001" && a2.asset_code === "AST-0002", `asset codes ${a1.asset_code}, ${a2.asset_code}`);
  const myAssets = await as(C, `select asset_code from assets`);
  check(myAssets.rows.length === 1 && myAssets.rows[0].asset_code === "AST-0002", "Carol sees only the asset in her custody");
}

// ---------------------------------------------------------------------------
console.log("\nStorage policies");
{
  await asPostgres(`select 1`);
  const own = await as(C, `insert into storage.objects (bucket_id, name) values ('documents', $1) returning id`, [`${acme}/${carol.id}/${randomUUID()}-aadhaar.pdf`]);
  check(own.rows.length === 1, "Carol can upload into her own document folder");
  await expectError("Carol cannot upload into a colleague's folder", () =>
    as(C, `insert into storage.objects (bucket_id, name) values ('documents', $1)`, [`${acme}/${e1.id}/${randomUUID()}-x.pdf`]),
    /row-level security|violates/i);
  const hr = await as(A, `insert into storage.objects (bucket_id, name) values ('documents', $1) returning id`, [`${acme}/${e1.id}/${randomUUID()}-pan.pdf`]);
  check(hr.rows.length === 1, "admin can upload for any employee");
  const bobSees = await as(B, `select count(*)::int as n from storage.objects where bucket_id = 'documents'`);
  check(bobSees.rows[0].n === 0, "Bob cannot see Acme documents");
  const carolSees = await as(C, `select count(*)::int as n from storage.objects where bucket_id = 'documents'`);
  check(carolSees.rows[0].n === 1, "Carol sees only her own documents");
  const av = await as(C, `insert into storage.objects (bucket_id, name) values ('avatars', $1) returning id`, [`${acme}/${carol.id}/${randomUUID()}-me.png`]);
  check(av.rows.length === 1, "Carol can upload her own avatar");
  const buckets = await asPostgres(`select id, public from storage.buckets order by id`);
  check(buckets.rows.length === 2 && buckets.rows[0].public === true && buckets.rows[1].public === false, "avatars public, documents private");
}

// ---------------------------------------------------------------------------
console.log("\nDepartment & team scope");
{
  const E = randomUUID(); // Department manager (Garments)
  const F = randomUUID(); // Team leader
  await asPostgres(`insert into auth.users (id, email) values ($1, 'erin@acme.test'), ($2, 'frank@acme.test')`, [E, F]);
  const dept = (await as(A, `insert into departments (name) values ('Garments') returning id`)).rows[0].id;
  const ins = async (name, deptId, mgr) =>
    (await as(A, `insert into employees (full_name, date_of_joining, department_id, reporting_manager_id) values ($1, '2024-01-01', $2, $3) returning id`, [name, deptId, mgr])).rows[0].id;
  const mgr = await ins("Garments Head", dept, null);
  const w1 = await ins("Tailor One", dept, mgr);
  const w2 = await ins("Tailor Two", dept, null);
  const tl = await ins("Line Lead", null, null);
  const w3 = await ins("Helper Three", null, tl);
  await asPostgres(
    `insert into users (id, company_id, email, full_name, role_id, employee_id) values ($1, $2, 'erin@acme.test', 'Erin', $3, $4), ($5, $2, 'frank@acme.test', 'Frank', $6, $7)`,
    [E, acme, roleIds.department_manager, mgr, F, roleIds.team_leader, tl],
  );
  const eSees = (await as(E, `select id from employees`)).rows.map((r) => r.id).sort();
  check(eSees.length === 3 && [mgr, w1, w2].every((x) => eSees.includes(x)), `department manager sees own department only (${eSees.length})`);
  const fSees = (await as(F, `select id from employees`)).rows.map((r) => r.id).sort();
  check(fSees.length === 2 && [tl, w3].every((x) => fSees.includes(x)), `team leader sees self + direct reports (${fSees.length})`);

  const cl = (await as(A, `select id from leave_types where code = 'CL'`)).rows[0].id;
  const lr2 = (await as(A, `insert into leave_requests (employee_id, leave_type_id, from_date, to_date, days) values ($1, $2, '2025-03-03', '2025-03-03', 1) returning id`, [w2, cl])).rows[0].id;
  const lr3 = (await as(A, `insert into leave_requests (employee_id, leave_type_id, from_date, to_date, days) values ($1, $2, '2025-03-04', '2025-03-04', 1) returning id`, [w3, cl])).rows[0].id;
  const eLeaves = (await as(E, `select id from leave_requests`)).rows.map((r) => r.id);
  check(eLeaves.includes(lr2) && !eLeaves.includes(lr3), "department manager sees department leave, not other teams'");
  const approve = await as(F, `update leave_requests set status = 'manager_approved', manager_id = $2, manager_action_at = now() where id = $1 returning status`, [lr3, tl]);
  check(approve.rows[0]?.status === "manager_approved", "team leader approves a direct report's leave");
  const notMine = await as(F, `update leave_requests set status = 'manager_approved' where id = $1 returning id`, [lr2]);
  check(notMine.rows.length === 0, "team leader cannot act on leave outside the team");
  const sync = await as(F, `insert into attendance (employee_id, date, status, source, leave_request_id) values ($1, '2025-03-04', 'on_leave', 'leave', $2) returning id`, [w3, lr3]);
  check(sync.rows.length === 1, "leave approver writes the leave day into attendance (source = leave)");
  await expectError("leave approver cannot write non-leave attendance", () =>
    as(F, `insert into attendance (employee_id, date, status, source) values ($1, '2025-03-05', 'present', 'manual')`, [w2]),
    /row-level security|violates/i);
  const fSal = await as(F, `select count(*)::int as n from salary_structures`);
  check(fSal.rows[0].n === 0, "team leader cannot read salaries");
}

// ---------------------------------------------------------------------------
console.log("\nEL register & encashment");
{
  const G = randomUUID(); // Gita — team leader of one worker
  const P = randomUUID(); // Pavan — payroll manager (no leave edit)
  await asPostgres(`insert into auth.users (id, email) values ($1, 'gita@acme.test'), ($2, 'pavan@acme.test')`, [G, P]);
  const lead = (await as(A, `insert into employees (full_name, date_of_joining) values ('EL Lead', '2024-01-01') returning id`)).rows[0].id;
  const worker = (await as(A, `insert into employees (full_name, date_of_joining, reporting_manager_id) values ('EL Worker', '2024-01-01', $1) returning id`, [lead])).rows[0].id;
  await asPostgres(
    `insert into users (id, company_id, email, full_name, role_id, employee_id) values ($1, $2, 'gita@acme.test', 'Gita', $3, $4), ($5, $2, 'pavan@acme.test', 'Pavan', $6, null)`,
    [G, acme, roleIds.team_leader, lead, P, roleIds.payroll_manager],
  );

  const reg = await as(A, `insert into leave_register (employee_id, year, month, worked_days, used_el, used_cl, paid_days, source) values ($1, 2026, 1, 24.5, 1, 0, 26.5, 'import'), ($2, 2026, 1, 25, 0.5, 0, null, 'manual') returning id, company_id`, [carol.id, worker]);
  check(reg.rows.length === 2 && reg.rows[0].company_id === acme, "admin stores EL register months (company filled by default)");
  await expectError("one register row per employee and month", () =>
    as(A, `insert into leave_register (employee_id, year, month, worked_days) values ($1, 2026, 1, 20)`, [carol.id]), /duplicate|unique/i);
  await expectError("register month must be 1-12", () =>
    as(A, `insert into leave_register (employee_id, year, month) values ($1, 2026, 13)`, [carol.id]), /check/i);
  await expectError("worked days cannot exceed 31", () =>
    as(A, `insert into leave_register (employee_id, year, month, worked_days) values ($1, 2026, 2, 32)`, [carol.id]), /check/i);
  await expectError("register source is import or manual", () =>
    as(A, `insert into leave_register (employee_id, year, month, source) values ($1, 2026, 2, 'excel')`, [carol.id]), /check/i);

  const mine = await as(C, `select worked_days from leave_register`);
  check(mine.rows.length === 1 && Number(mine.rows[0].worked_days) === 24.5, "Carol reads only her own EL register");
  await expectError("Carol cannot write her own EL register", () =>
    as(C, `insert into leave_register (employee_id, year, month, worked_days) values ($1, 2026, 3, 26)`, [carol.id]), /row-level security|violates/i);
  const selfUpd = await as(C, `update leave_register set worked_days = 31 where employee_id = $1 returning id`, [carol.id]);
  check(selfUpd.rows.length === 0, "Carol cannot change her own register month");

  const gSees = await as(G, `select employee_id from leave_register`);
  check(gSees.rows.length === 1 && gSees.rows[0].employee_id === worker, "team leader reads a direct report's register only");
  const gUpd = await as(G, `update leave_register set worked_days = 31 where employee_id = $1 returning id`, [worker]);
  check(gUpd.rows.length === 0, "team leader cannot change a report's register");
  await expectError("team leader cannot add register months", () =>
    as(G, `insert into leave_register (employee_id, year, month) values ($1, 2026, 2)`, [worker]), /row-level security|violates/i);

  const dUpd = await as(D, `update leave_register set used_el = 2, source = 'manual' where employee_id = $1 and month = 1 returning used_el`, [carol.id]);
  check(Number(dUpd.rows[0]?.used_el) === 2, "HR Executive (leave edit) overrides a register month");
  const dIns = await as(D, `insert into leave_register (employee_id, year, month, worked_days) values ($1, 2026, 2, 22) returning id`, [carol.id]);
  check(dIns.rows.length === 1, "HR Executive adds a register month");
  const dDel = await as(D, `delete from leave_register where id = $1 returning id`, [dIns.rows[0].id]);
  check(dDel.rows.length === 1, "HR Executive reverts a month by deleting the override");
  await expectError("payroll manager cannot edit the EL register", () =>
    as(P, `insert into leave_register (employee_id, year, month) values ($1, 2026, 4)`, [carol.id]), /row-level security|violates/i);
  const audit = await as(A, `select count(*)::int as n from audit_logs where entity = 'leave_register'`);
  check(audit.rows[0].n >= 3, `register changes are audit-logged (${audit.rows[0].n})`);

  const el = (await as(A, `select id from leave_types where code = 'EL'`)).rows[0].id;
  const bal = await as(A, `insert into leave_balances (employee_id, leave_type_id, year, allocated, used, carried_forward) values ($1, $2, 2026, 3, 1, -4.5), ($3, $2, 2026, 0, 0, 42) returning id, encashed`, [carol.id, el, worker]);
  check(bal.rows.length === 2 && Number(bal.rows[0].encashed) === 0, "EL opening balance may be negative; encashed defaults to 0");
  await expectError("encashed days cannot be negative", () =>
    as(A, `update leave_balances set encashed = -1 where id = $1`, [bal.rows[0].id]), /check/i);
  await expectError("allocated days cannot be negative", () =>
    as(A, `update leave_balances set allocated = -1 where id = $1`, [bal.rows[0].id]), /check/i);
  const enc = await as(P, `update leave_balances set encashed = encashed + 12, carried_forward = 30 where id = $1 returning carried_forward, encashed`, [bal.rows[1].id]);
  check(Number(enc.rows[0]?.carried_forward) === 30 && Number(enc.rows[0]?.encashed) === 12, "payroll manager encashes EL above the hold limit");
}

// ---------------------------------------------------------------------------
console.log("\nSalary sheet & bonus register (0006)");
{
  const calc = await asPostgres(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'payslips' and column_name = 'calc'`);
  check(calc.rows.length === 1, "payslips.calc keeps the salary-sheet calculation");
  const b = await as(A, `insert into bonus_register (employee_id, fy_start, days, advance_due, paid) values ($1, 2026, '{"2026-04": 26, "2026-05": 25}', 100, 0) returning id, company_id`, [carol.id]);
  check(b.rows.length === 1 && b.rows[0].company_id === acme, "admin adds a bonus register row (company filled in)");
  await expectError("one bonus row per employee and year", () => as(A, `insert into bonus_register (employee_id, fy_start) values ($1, 2026)`, [carol.id]), /duplicate|unique/i);
  await expectError("advance due cannot be negative", () => as(A, `update bonus_register set advance_due = -1 where id = $1`, [b.rows[0].id]), /check/i);
  const own = await as(C, `select employee_id from bonus_register`);
  check(own.rows.length === 1 && own.rows[0].employee_id === carol.id, "Carol reads her own bonus row");
  const selfUpd = await as(C, `update bonus_register set paid = 999 where employee_id = $1 returning id`, [carol.id]);
  check(selfUpd.rows.length === 0, "Carol cannot change her bonus row");
  const other = await as(B, `select id from bonus_register`);
  check(other.rows.length === 0, "another company cannot see the bonus register");
  const pUpd = await as(A, `update bonus_register set paid = 50 where id = $1 returning paid`, [b.rows[0].id]);
  check(Number(pUpd.rows[0]?.paid) === 50, "admin updates bonus amounts paid");
  const aud = await as(A, `select count(*)::int as n from audit_logs where entity = 'bonus_register'`);
  check(aud.rows[0].n >= 2, `bonus changes are audit-logged (${aud.rows[0].n})`);
}

// ---------------------------------------------------------------------------
console.log("\nAdvance pay (0008)");
{
  const a = await as(A, `insert into salary_advances (employee_id, paid_on, amount, deduct_month) values ($1, '2026-12-05', 5000, '2026-12-01') returning id, company_id`, [carol.id]);
  check(a.rows.length === 1 && a.rows[0].company_id === acme, "admin adds an advance (company filled in)");
  await expectError("an advance must be more than 0", () => as(A, `insert into salary_advances (employee_id, paid_on, amount, deduct_month) values ($1, '2026-12-05', 0, '2026-12-01')`, [carol.id]), /check/i);
  await expectError("deduct month is the first of a month", () => as(A, `insert into salary_advances (employee_id, paid_on, amount, deduct_month) values ($1, '2026-12-05', 10, '2026-12-15')`, [carol.id]), /check/i);
  const own = await as(C, `select employee_id from salary_advances`);
  check(own.rows.length === 1 && own.rows[0].employee_id === carol.id, "Carol reads her own advance");
  const selfUpd = await as(C, `update salary_advances set amount = 1 where employee_id = $1 returning id`, [carol.id]);
  check(selfUpd.rows.length === 0, "Carol cannot change her advance");
  const other = await as(B, `select id from salary_advances`);
  check(other.rows.length === 0, "another company cannot see advances");
  const aud = await as(A, `select count(*)::int as n from audit_logs where entity = 'salary_advances'`);
  check(aud.rows[0].n >= 1, `advances are audit-logged (${aud.rows[0].n})`);
}

// ---------------------------------------------------------------------------
console.log("\nExtra working paid (0010)");
{
  const p = await as(A, `insert into extra_work_payments (employee_id, month, minutes, amount, paid_on) values ($1, '2026-12-01', 90, 250, '2026-12-31') returning id, company_id`, [carol.id]);
  check(p.rows.length === 1 && p.rows[0].company_id === acme, "admin marks extra working paid (company filled in)");
  await expectError("one paid mark per employee and month", () => as(A, `insert into extra_work_payments (employee_id, month, minutes, amount, paid_on) values ($1, '2026-12-01', 10, 5, '2026-12-31')`, [carol.id]), /duplicate|unique/i);
  await expectError("month is the first of a month", () => as(A, `insert into extra_work_payments (employee_id, month, minutes, amount, paid_on) values ($1, '2026-11-15', 10, 5, '2026-12-31')`, [carol.id]), /check/i);
  const own = await as(C, `select employee_id from extra_work_payments`);
  check(own.rows.length === 1 && own.rows[0].employee_id === carol.id, "Carol reads her own extra working payment");
  const selfUpd = await as(C, `update extra_work_payments set amount = 1 where employee_id = $1 returning id`, [carol.id]);
  check(selfUpd.rows.length === 0, "Carol cannot change it");
  const other = await as(B, `select id from extra_work_payments`);
  check(other.rows.length === 0, "another company cannot see it");
  const aud = await as(A, `select count(*)::int as n from audit_logs where entity = 'extra_work_payments'`);
  check(aud.rows[0].n >= 1, `paid marks are audit-logged (${aud.rows[0].n})`);
}

// ---------------------------------------------------------------------------
console.log("\nCascade & cleanup");
{
  await as(A, `delete from attendance where employee_id = $1 and is_locked`, [carol.id]);
  const del = await as(A, `delete from employees where id = $1 returning id`, [e8.id]);
  check(del.rows.length === 1, "admin can delete an employee (cascades to linked rows)");
  const orphan = await asPostgres(`select count(*)::int as n from salary_structures where employee_id = $1`, [e8.id]);
  check(orphan.rows[0].n === 0, "linked salary rows removed by cascade");
  const kept = await asPostgres(`select count(*)::int as n from audit_logs where employee_id = $1`, [e8.id]);
  check(kept.rows[0].n > 0, "audit history kept after the employee is deleted");
  await asPostgres(`delete from companies where id = $1`, [beta]);
  const gone = await asPostgres(`select count(*)::int as n from employees where company_id = $1`, [beta]);
  check(gone.rows[0].n === 0, "deleting a company cascades cleanly");
}

console.log(`\n${passes} passed, ${failures} failed\n`);
await db.close();
process.exit(failures ? 1 : 0);
