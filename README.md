# KLM HRMS

An enterprise HRMS built around one idea: **HR adds an employee directly, and everything else hangs off that employee's ID.** Attendance, leave, payroll, documents, tasks, expenses, assets, helpdesk, performance and exit all link to `employee_id`.

There is deliberately **no recruitment, candidate or interview module and no candidate tables**. Direct creation is the only way an employee enters the system.

Stack: React 19 + TypeScript, Vite, Tailwind CSS v4, shadcn/ui, Lucide, Recharts, TanStack Query, Supabase (PostgreSQL, Auth, Storage, Edge Functions).

---

## Quick start (demo mode, no backend needed)

```bash
npm install
npm run dev          # http://localhost:5173
```

Without Supabase credentials the app runs on a **built-in demo backend**. That backend keeps its data in the browser's IndexedDB and imitates the database: ID numbering, triggers, row-level security, audit log. It is seeded with 38 fictional employees and 3 months of attendance and payroll. All demo logins use the password **`Demo@123`**, and the login page has one-click buttons for each:

| Login | Role | What to try |
|---|---|---|
| `director@klm.demo` | Super Admin | Everything, including Users & Roles, Settings, Audit |
| `admin@klm.demo` | Company Admin | Administration without an employee record |
| `hr@klm.demo` | HR Admin | Add / import employees, approve leave, letters |
| `hrexec@klm.demo` | HR Executive | Onboarding without salary visibility |
| `payroll@klm.demo` | Payroll Manager | Payroll runs, payslips, salary structures |
| `finance@klm.demo` | Finance Executive | Expenses, payroll view |
| `manager@klm.demo` | Department Manager | Department team, first-level approvals |
| `teamlead@klm.demo` | Team Leader | Direct reports only |
| `employee@klm.demo` | Employee | Self-service portal |

Settings → Data can reset the demo, start an empty company, or back up and restore the demo database.

## Going live on Hostinger (Node.js + MySQL) — current production setup

The app ships with its own server (`server/`): Express serves the built front end and an `/api` that runs the same rules as the database layer (permissions per role, company isolation, self-service guards, numbering, audit log) on top of the plan's **MySQL / MariaDB** database. Uploaded documents are stored on the hosting disk in `~/klm-hrms-files`, outside the app folder, so redeploys never touch them.

Hostinger build settings (Websites → the site → Node.js):

| Setting | Value |
|---|---|
| Framework | Express |
| Node.js | 22 |
| Build command | `npm run build:hostinger` (front end in API mode + server bundle) |
| Entry file | `server-dist/index.mjs` |
| Source | GitHub `main` branch: every push redeploys |

Environment variables (Node.js → Environment variables):

| Variable | Purpose |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Written by Hostinger when the database is created for the website |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Used once, on the very first start, to create the administrator login. Change that password after signing in |
| `SESSION_SECRET` | Optional. Generated and kept in the database when absent |
| `FILES_DIR` | Optional. Where uploads go (default `~/klm-hrms-files`) |

On first start the server creates its tables, then an empty KLM company with roles, permissions, departments, designations, shifts, leave types, holidays and workflows, plus the administrator login. Add employees through **Employee Management → Import Excel** (your employee master) and **Leave → EL Register → Import register**.

Security notes: passwords are stored as scrypt hashes; the session is an HttpOnly cookie that becomes invalid when the password changes; every state-changing request needs an `x-klm-hrms` header, so other sites cannot forge requests; uploaded HTML/SVG/Office files are always served as sandboxed downloads.

Run the same thing locally against any MySQL / MariaDB:

```bash
npm run build:hostinger
DB_HOST=127.0.0.1 DB_PORT=3306 DB_USER=… DB_PASSWORD=… DB_NAME=klm_hrms \
ADMIN_EMAIL=admin@klm.local ADMIN_PASSWORD='choose-a-strong-one' npm start   # http://localhost:3000
```

## Going live (Supabase, alternative)

1. Follow [supabase/README.md](supabase/README.md): create the project, apply the 5 migrations, deploy the `admin-users` Edge Function, then create the company from the app's first-run screen.
2. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
3. Build and host the static frontend:
   ```bash
   npm run build      # outputs dist/
   ```
   Any static host works. `vercel.json` (Vercel) and `public/_redirects` (Netlify) already route every path to `index.html`, so deep links such as `/employees/…` work. On other hosts, add the equivalent SPA fallback.

## Bringing in your existing employee master

Employee Management → **Import Excel** reads the current KLM employee master as-is. It recognises:

- Emp ID, Employee Name, Father/Husband Name, DOB, DOJ
- PRAMENENT ADD, DEPARTMENT, SUB DEPARTMENT, DESIGNATION
- AADHAR NO, PAN NUMBER, SALARY TYPE (SALARY / PCS), SALARY, BASIC +VDA RATE, HRA, OTHER AL
- SB Account No., IFSC CODE, BANK NAME, UAN No, ESIC No, Gratuity
- Working Status

Unrecognised columns (e.g. warning-letter columns) are kept as custom fields. The wizard shows the column mapping, lets you fix it, then validates every row (bad dates, malformed PAN/Aadhaar, duplicate IDs) before anything is saved. It can create missing departments, designations and branches, update existing employees, and allocate leave balances.

> Real employee files contain Aadhaar, PAN and bank numbers. Keep them in `data/`, which is git-ignored, and never commit them. The test `src/lib/import-real.test.ts` runs only when `data/employee-master.xlsx` exists locally, and it prints counts, never values.

## EL Register & EL Encashment (the company leave sheet)

Leave → **EL Register** follows the company's leave register sheet column for column:
- Card No, Name, Father/Husband, `<year> (Opening EL)`, DOJ, Salary type
- WD / USED EL / USED CL / Paid Day for every month
- Comp 240 days, ENJOYED EL, EL Bal from opening, TWD, EL EARN, BAL EL, BAL CL

The calculations are the sheet's own:

| Column | Rule (configurable in Settings → Leave → EL policy) |
|---|---|
| Paid Day | WD + USED EL + USED CL |
| TWD | sum of monthly WD (half day = 0.5) |
| EL EARN | `IF(TWD < 20, 0, ROUND(TWD / 20, 0))`, one EL per 20 worked days |
| BAL EL | Opening EL − ENJOYED EL + EL EARN (opening may be negative) |
| Comp 240 days | DOJ + 239 |
| BAL CL | 7 − USED CL |

**Where the monthly figures come from:**
- Months you import or override keep those figures.
- Other months are calculated from attendance and from approved EL/CL leave.

**Import and export:**
- **Import register** reads the existing sheet as-is: two header rows, merged month groups, Card No matched to Employee ID.
- **Export** writes the same layout back, with live formulas.

**Recalculate & sync:** writes Opening, Earned and Enjoyed EL into each employee's leave balance, so applying for leave checks against the same balance that BAL EL shows.

**EL Encashment** (Sheet2 layout):
- Excess = Opening EL − 30 (hold limit), paid at Gross ÷ 26 per day.
- **Encash & hold at 30** records the encashed days and holds the opening at 30.
- Amounts are shown only to payroll-authorised users. Encashment is not yet added to payslips; pay it as a payroll adjustment line.

The register was checked against the real 2026 sheet: EL EARN, BAL EL, TWD and ENJOYED EL match the sheet's formulas for all 189 rows. The local-only test `src/lib/el-import.test.ts` runs that comparison when `data/leave-register.xlsx` is present.

## What's inside

**18 modules:**
- **People:** Dashboard, Employee Management (list, filters, bulk actions, Excel/PDF), Attendance, Leave, Shifts, Payroll
- **Workplace:** Performance, Tasks, Documents, Expenses, Assets, HR Helpdesk, Exit
- **Insights & admin:** Reports & Analytics, Workflow Automation, Users & Roles, Company Settings, Audit Logs

**Employee profile:** 13 tabs, namely Overview, Personal, Employment, Attendance, Leave, Payroll & Payslips, Documents, Performance, Tasks, Expenses, Assets, Activity History and Exit Details. A tab can be linked directly with `?tab=`.

**Automated workflows:**
- **Employee creation:** ID, profile, salary, documents, leave balances, login, notifications.
- **Attendance:** web check-in/out, late, half-day and overtime rules. The month is locked for payroll.
- **Leave:** apply, manager approval, HR approval. Approval updates the balance and the attendance.
- **Payroll:** lock, process, adjust, approve, pay. PF, ESI, PT and TDS are calculated, with PDF payslips and a bank statement.
- **Exit:** resignation, approvals, notice period, clearance checklist, full & final settlement, letters.

**Employee portal** (`/me/*`):
- Profile and permitted edits
- Check-in/out, attendance history
- Leave, payslips
- Documents, tasks, expenses
- HR tickets, holidays & news
- Resignation

Salary and bank data are visible only to payroll-authorised users and to the employee themselves.

**Security:**
- **Roles:** 9 system roles with a per-module view/add/edit/delete/approve/export matrix. The matrix is editable under Users & Roles.
- **Database security:** row-level security on every table, isolated by company. Department, team and self scopes are enforced in Postgres.
- **Self-service guards:** employees cannot approve their own requests or alter approval columns.
- **Audit trail:** a full audit log, with sensitive values masked.

## Development

```bash
npm run dev          # dev server
npm run typecheck    # TypeScript
npm test             # unit tests (payroll, attendance, import mapping, RLS rules)
npm run test:sql     # applies the migrations to an in-process Postgres (PGlite) and runs 100+ RLS/trigger assertions
npm run test:e2e     # Playwright on a production build with the demo backend (uses installed Chrome)
npx playwright test -c playwright.api.config.ts   # same suite against the Node.js server + a MySQL/MariaDB test database (KLM_E2E_DB_* env)
npm run build        # production build
```

```
src/
  pages/            one folder per module; employees/ is the core (list, form, import, profile)
  services/         business workflows shared by both backends (employees, attendance, leave, payroll, exit, import…)
  lib/              pure logic: payroll maths, attendance rules, Excel/PDF, import mapping, formatting
  data/             DataSource contract, Supabase adapter, local demo backend (IndexedDB + RLS emulation + seed)
  components/       shadcn/ui + shared building blocks (DataTable, forms, charts, layout)
supabase/           migrations, Edge Function, deployment guide
e2e/                Playwright smoke + business-flow tests
server/             Hostinger server: Express API + MySQL store, reusing src/data/local/engine.ts
```

Business logic lives once in `src/services` and runs on either backend. The database enforces security, so a crafted API call cannot bypass the rules the UI applies.
