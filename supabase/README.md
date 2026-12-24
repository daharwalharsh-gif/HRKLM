# KLM HRMS — Supabase backend

Everything the HRMS needs in Supabase: PostgreSQL schema, row-level security, triggers, RPCs, storage buckets and one Edge Function.

```
supabase/
├── config.toml
├── migrations/
│   ├── 20260101000001_schema.sql      30 tables, constraints, indexes
│   ├── 20260101000002_functions.sql   app.* security helpers + public RPCs
│   ├── 20260101000003_triggers.sql    codes, audit trail, lock/self-service guards
│   ├── 20260101000004_rls.sql         row-level security on every table
│   └── 20260101000005_storage.sql     avatars + documents buckets & policies
└── functions/
    └── admin-users/index.ts           create logins, reset passwords, (de)activate
```

The schema mirrors `src/data/types.ts` exactly. `npm run test:sql` checks that the two match, and it also runs 100+ RLS and trigger assertions against a real Postgres engine (PGlite), so you don't need Docker for it.

## 1. Create the project

1. Create a project at <https://supabase.com/dashboard>.
2. Copy **Project URL** and **anon public key** (Settings → API) into the app's `.env`:
   ```
   VITE_SUPABASE_URL=https://<ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<anon key>
   ```
3. Authentication → Providers → Email: keep enabled. For an internal HRMS you'll usually want **Confirm email** turned off. HR creates logins through the Edge Function, and those are pre-confirmed anyway.

## 2. Apply the database migrations

**Option A — Supabase CLI (recommended)**

```bash
npm i -g supabase            # or: npx supabase …
supabase login
supabase link --project-ref <ref>
supabase db push             # applies supabase/migrations in order
```

**Option B — SQL editor**

Open Dashboard → SQL Editor and run each file in `supabase/migrations/` **in filename order** (0001 → 0005). Every file is idempotent only on a fresh database, so run each one once.

## 3. Deploy the Edge Function

```bash
supabase functions deploy admin-users
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase, so nothing else needs configuring. The service-role key is only ever used inside this function. Never put it in the frontend `.env`.

Request bodies (POST, `Authorization: Bearer <user access token>`; `supabase.functions.invoke("admin-users", { body })` adds the header for you):

| action | body | needs | returns |
|---|---|---|---|
| `create` | `{ email, password, full_name, role_id, employee_id? }` | `users.add`, or `employees.add` (Employee role only) | `{ user_id }` |
| `set_password` | `{ user_id, password }` | `users.edit` | `{ ok: true }` |
| `set_active` | `{ user_id, is_active }` | `users.edit` | `{ ok: true }` |

Errors come back as `{ error }` with a 4xx/5xx status.

## 4. First run — bootstrap the company

1. Open the app and choose **Create company**. The app signs the first administrator up with `supabase.auth.signUp`.
2. The app then calls:
   ```ts
   await supabase.rpc("bootstrap_company", { p_company_name: "KLM", p_full_name: "Admin Name" });
   ```
   In one transaction this creates:
   - the company
   - the 9 system roles, each with its 18-module permission matrix
   - the 5 workflows
   - the default leave types and salary components
   - a Head Office branch
   - the caller's own **Super Admin** user row

   It refuses to run twice for the same login.
3. From then on HR adds employees directly. Logins for employees are created through the `admin-users` function.

## Security model (summary)

- **Company isolation**: every table carries `company_id`. It defaults to `app.current_company_id()`, and RLS filters on it. Clients never send it.
- **Permissions**: `permissions` is a role × module matrix (view / add / edit / delete / approve / export). `app.has_perm(module, action)` reads it.
- **Scope**: each role has a scope (`company`, `department`, `team` = direct reports, or `self`). `app.can_access_employee(id)` applies it to every employee-linked row.
- **Self-service**: employees can always read their own rows. They can write their own attendance (today only), leave requests, expenses, resignation, documents and tickets.
- **Self-service guards**: triggers stop employees from approving their own leave, expenses or exit, back-dating attendance, or changing their own role.
- **Restricted data**: bank and statutory IDs (`employee_financials`), salary history (`salary_structures`) and `payslips` need `payroll.view`, or must be the caller's own record. Payslips become visible to their owner only once approved.
- **Profile edits**: employees edit their own profile through `rpc("update_my_profile", { p_patch })`, which only touches whitelisted personal fields. Everyone can resolve names via `rpc("employee_directory")`.
- **Audit**: every insert, update and delete is written to `audit_logs`, with Aadhaar, PAN, bank account, UAN, ESIC and PF numbers masked to their last four characters.
- **Payroll lock**: once a month is locked for payroll, its attendance rows can't be changed until a payroll editor unlocks them.

## Storage paths

```
avatars/{company_id}/{employee_id}/{uuid}-{filename}            public read
documents/{company_id}/{employee_id}/{uuid}-{filename}          owner or documents.* rights
documents/{company_id}/{employee_id}/expenses/{uuid}-{file}     + expenses.view approvers
documents/{company_id}/{employee_id}/leave/{uuid}-{file}        + leave.view approvers
```

## Validate locally

```bash
npm run test:sql
```
