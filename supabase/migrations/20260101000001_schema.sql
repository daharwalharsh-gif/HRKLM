-- =====================================================================
-- KLM HRMS — 0001 schema
-- Direct employee onboarding HRMS (no recruitment / candidate tables).
-- Column names mirror src/data/types.ts exactly.
-- Multi-tenant: every company-owned table has company_id, defaulted from
-- the caller's users row so the client never has to send it.
-- =====================================================================

create extension if not exists pgcrypto;

create schema if not exists app;

-- ---------------------------------------------------------------------
-- Identity helpers needed by column defaults. Written in plpgsql so the
-- body is resolved at call time (the users table is created below).
-- ---------------------------------------------------------------------
create or replace function app.current_company_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (select u.company_id from public.users u where u.id = auth.uid());
end;
$$;

create or replace function app.current_employee_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (select u.employee_id from public.users u where u.id = auth.uid());
end;
$$;

-- =====================================================================
-- Organisation
-- =====================================================================

create table public.companies (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  legal_name            text,
  logo_url              text,
  email                 text,
  phone                 text,
  website               text,
  address               text,
  city                  text,
  state                 text,
  country               text default 'India',
  pincode               text,
  gstin                 text,
  pan                   text,
  tan                   text,
  currency              text not null default 'INR',
  timezone              text not null default 'Asia/Kolkata',
  employee_code_prefix  text not null default 'EMP-',
  employee_code_padding integer not null default 4 check (employee_code_padding between 1 and 12),
  next_employee_number  integer not null default 1 check (next_employee_number >= 1),
  settings              jsonb not null default '{
    "weekly_offs": [0],
    "financial_year_start_month": 4,
    "attendance": {
      "grace_minutes": 15,
      "half_day_hours": 4,
      "full_day_hours": 8,
      "allow_web_checkin": true,
      "unmarked_as": "absent"
    },
    "payroll": {
      "proration": "calendar_days",
      "pf_enabled": true,
      "pf_employee_rate": 12,
      "pf_employer_rate": 12,
      "pf_wage_ceiling": 15000,
      "esi_enabled": true,
      "esi_employee_rate": 0.75,
      "esi_employer_rate": 3.25,
      "esi_wage_ceiling": 21000,
      "pt_enabled": false,
      "pt_amount": 200,
      "pt_threshold": 15000,
      "pay_day": 7
    },
    "leave_policy": {
      "el_days_per_earned": 20,
      "el_min_days": 20,
      "el_hold_limit": 30,
      "el_encash_divisor": 26,
      "cl_per_year": 7
    }
  }'::jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create table public.branches (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name           text not null,
  code           text,
  address        text,
  city           text,
  state          text,
  is_head_office boolean not null default false,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table public.departments (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name             text not null,
  code             text,
  description      text,
  head_employee_id uuid, -- FK added after employees exists
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table public.designations (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name          text not null,
  level         integer,
  department_id uuid references public.departments(id) on delete set null,
  description   text,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.shifts (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name           text not null,
  code           text,
  start_time     time not null,
  end_time       time not null,
  break_minutes  integer not null default 0 check (break_minutes >= 0),
  grace_minutes  integer not null default 15 check (grace_minutes >= 0),
  half_day_hours numeric(5,2) not null default 4,
  full_day_hours numeric(5,2) not null default 8,
  is_night_shift boolean not null default false,
  weekly_offs    integer[],
  color          text,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- =====================================================================
-- Access control
-- =====================================================================

create table public.roles (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  key         text not null,
  name        text not null,
  description text,
  scope       text not null default 'self' check (scope in ('company','department','team','self')),
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, key)
);

create table public.permissions (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  role_id     uuid not null references public.roles(id) on delete cascade,
  module      text not null check (module in (
                'dashboard','employees','attendance','leave','shifts','payroll','performance','tasks','documents',
                'expenses','assets','helpdesk','exit','reports','workflows','users','settings','audit')),
  can_view    boolean not null default false,
  can_add     boolean not null default false,
  can_edit    boolean not null default false,
  can_delete  boolean not null default false,
  can_approve boolean not null default false,
  can_export  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (role_id, module)
);

-- users.id == auth.users.id
create table public.users (
  id            uuid primary key references auth.users(id) on delete cascade,
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  email         text not null,
  full_name     text not null,
  role_id       uuid not null references public.roles(id) on delete restrict,
  employee_id   uuid, -- FK added after employees exists
  avatar_url    text,
  is_active     boolean not null default true,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- =====================================================================
-- Employee master (central record)
-- =====================================================================

create table public.employees (
  id                         uuid primary key default gen_random_uuid(),
  company_id                 uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_code              text not null, -- generated by trigger when blank
  photo_url                  text,
  full_name                  text not null,
  father_name                text,
  mother_name                text,
  date_of_birth              date,
  gender                     text check (gender in ('male','female','other')),
  marital_status             text check (marital_status in ('single','married','divorced','widowed','not_disclosed')),
  personal_email             text,
  mobile                     text,
  emergency_contact_name     text,
  emergency_contact_phone    text,
  emergency_contact_relation text,
  blood_group                text,
  current_address            text,
  permanent_address          text,

  date_of_joining            date not null,
  department_id              uuid references public.departments(id) on delete set null,
  sub_department             text,
  designation_id             uuid references public.designations(id) on delete set null,
  branch_id                  uuid references public.branches(id) on delete set null,
  reporting_manager_id       uuid references public.employees(id) on delete set null,
  employment_type            text not null default 'full_time'
                               check (employment_type in ('full_time','part_time','contract','intern','trainee','consultant')),
  work_mode                  text not null default 'office' check (work_mode in ('office','remote','hybrid','field')),
  shift_id                   uuid references public.shifts(id) on delete set null,
  probation_months           integer check (probation_months >= 0),
  confirmation_date          date,
  status                     text not null default 'active'
                               check (status in ('active','probation','on_notice','inactive','resigned','terminated','absconding')),
  work_email                 text,
  employee_category          text,
  salary_type                text not null default 'monthly' check (salary_type in ('monthly','piece_rate','daily')),
  skill_level                text check (skill_level in ('skilled','semi_skilled','unskilled','highly_skilled')),
  gratuity_eligible          boolean not null default false,

  skills                     text[],
  qualifications             text,
  previous_experience        text,
  notes                      text,
  description                text,
  custom_fields              jsonb,

  login_enabled              boolean not null default false,
  user_id                    uuid references public.users(id) on delete set null,
  date_of_exit               date,
  exit_reason                text,
  created_by                 uuid default auth.uid() references public.users(id) on delete set null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  unique (company_id, employee_code),
  check (reporting_manager_id is null or reporting_manager_id <> id)
);

alter table public.users
  add constraint users_employee_id_fkey foreign key (employee_id) references public.employees(id) on delete set null;

alter table public.departments
  add constraint departments_head_employee_id_fkey foreign key (head_employee_id) references public.employees(id) on delete set null;

-- Restricted: statutory identifiers and bank details
create table public.employee_financials (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id         uuid not null unique references public.employees(id) on delete cascade,
  aadhaar_number      text,
  pan_number          text,
  uan_number          text,
  pf_number           text,
  esic_number         text,
  payment_mode        text not null default 'bank_transfer' check (payment_mode in ('bank_transfer','cash','cheque','upi')),
  bank_name           text,
  bank_account_number text,
  bank_ifsc           text,
  bank_branch         text,
  account_holder_name text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- Restricted: salary structure history (monthly amounts; ctc_annual is yearly)
create table public.salary_structures (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id       uuid not null references public.employees(id) on delete cascade,
  effective_from    date not null,
  ctc_annual        numeric(14,2) not null default 0,
  basic             numeric(14,2) not null default 0,
  hra               numeric(14,2) not null default 0,
  conveyance        numeric(14,2) not null default 0,
  special_allowance numeric(14,2) not null default 0,
  other_allowances  numeric(14,2) not null default 0,
  gross_monthly     numeric(14,2) not null default 0,
  pf_applicable     boolean not null default true,
  esi_applicable    boolean not null default true,
  pt_applicable     boolean not null default false,
  pf_employee       numeric(14,2) not null default 0,
  esi_employee      numeric(14,2) not null default 0,
  professional_tax  numeric(14,2) not null default 0,
  tds               numeric(14,2) not null default 0,
  net_monthly       numeric(14,2) not null default 0,
  employer_pf       numeric(14,2) not null default 0,
  employer_esi      numeric(14,2) not null default 0,
  is_current        boolean not null default true,
  remarks           text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- =====================================================================
-- Leave & attendance
-- =====================================================================

create table public.leave_types (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name              text not null,
  code              text not null,
  annual_quota      numeric(6,2) not null default 0 check (annual_quota >= 0),
  is_paid           boolean not null default true,
  carry_forward     boolean not null default false,
  max_carry_forward numeric(6,2),
  applicable_gender text not null default 'all' check (applicable_gender in ('all','male','female')),
  requires_document boolean not null default false,
  color             text,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table public.leave_balances (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id     uuid not null references public.employees(id) on delete cascade,
  leave_type_id   uuid not null references public.leave_types(id) on delete cascade,
  year            integer not null,
  allocated       numeric(6,2) not null default 0 check (allocated >= 0),
  used            numeric(6,2) not null default 0 check (used >= 0),
  -- Opening balance brought into the year. May be negative: EL enjoyed in advance
  -- (the EL register's opening EL) carries into the next year as a deficit.
  carried_forward numeric(6,2) not null default 0,
  -- EL days paid out by encashment (already taken off carried_forward).
  encashed        numeric(6,2) not null default 0 check (encashed >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (employee_id, leave_type_id, year)
);

create table public.leave_requests (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id       uuid not null references public.employees(id) on delete cascade,
  leave_type_id     uuid not null references public.leave_types(id) on delete restrict,
  from_date         date not null,
  to_date           date not null,
  half_day          boolean not null default false,
  days              numeric(6,2) not null check (days >= 0),
  reason            text,
  status            text not null default 'pending'
                      check (status in ('pending','manager_approved','approved','rejected','cancelled')),
  manager_id        uuid references public.employees(id) on delete set null, -- approving manager (employees.id)
  manager_action_at timestamptz,
  manager_remarks   text,
  hr_action_by      uuid references public.users(id) on delete set null,
  hr_action_at      timestamptz,
  hr_remarks        text,
  attachment_path   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (to_date >= from_date)
);

-- EL register (the company's leave sheet): one row per employee and month. A stored month
-- overrides the figures computed from attendance and approved leave for that month.
create table public.leave_register (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  year        integer not null check (year between 2000 and 2100),
  month       integer not null check (month between 1 and 12),
  worked_days numeric(5,1) not null default 0 check (worked_days between 0 and 31),  -- WD (half day = 0.5)
  used_el     numeric(5,1) not null default 0 check (used_el between 0 and 31),
  used_cl     numeric(5,1) not null default 0 check (used_cl between 0 and 31),
  paid_days   numeric(5,1) check (paid_days is null or paid_days >= 0),  -- as entered; null = WD + EL + CL
  source      text not null default 'manual' check (source in ('import','manual')),
  remarks     text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (employee_id, year, month)
);

create table public.attendance (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id      uuid not null references public.employees(id) on delete cascade,
  date             date not null,
  check_in         timestamptz,
  check_out        timestamptz,
  work_minutes     integer,
  late_minutes     integer,
  overtime_minutes integer,
  status           text not null default 'present'
                     check (status in ('present','absent','half_day','on_leave','holiday','week_off')),
  source           text not null default 'web' check (source in ('web','manual','import','leave','biometric')),
  leave_request_id uuid references public.leave_requests(id) on delete set null,
  is_locked        boolean not null default false,
  remarks          text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (employee_id, date)
);

create table public.holidays (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name        text not null,
  date        date not null,
  type        text not null default 'company' check (type in ('national','festival','optional','company')),
  branch_id   uuid references public.branches(id) on delete set null,
  description text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, date, name)
);

-- =====================================================================
-- Payroll
-- =====================================================================

create table public.salary_components (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  name         text not null,
  code         text not null,
  type         text not null check (type in ('earning','deduction')),
  calculation  text not null default 'fixed' check (calculation in ('fixed','percent_of_basic','percent_of_gross')),
  value        numeric(14,2) not null default 0,
  is_statutory boolean not null default false,
  is_system    boolean not null default false,
  taxable      boolean not null default true,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Monthly payroll run header
create table public.payroll (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  month               date not null check (extract(day from month) = 1), -- first day of month
  status              text not null default 'draft' check (status in ('draft','processed','approved','paid')),
  attendance_locked   boolean not null default false,
  locked_at           timestamptz,
  processed_at        timestamptz,
  approved_by         uuid,
  approved_at         timestamptz,
  paid_at             timestamptz,
  employee_count      integer not null default 0,
  total_gross         numeric(14,2) not null default 0,
  total_deductions    numeric(14,2) not null default 0,
  total_net           numeric(14,2) not null default 0,
  total_employer_cost numeric(14,2) not null default 0,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (company_id, month)
);

create table public.payslips (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id      uuid not null references public.employees(id) on delete cascade,
  payroll_id       uuid not null references public.payroll(id) on delete cascade,
  month            date not null,
  days_in_month    numeric(5,2) not null default 0,
  payable_days     numeric(5,2) not null default 0,
  present_days     numeric(5,2) not null default 0,
  paid_leave_days  numeric(5,2) not null default 0,
  lop_days         numeric(5,2) not null default 0,
  earnings         jsonb not null default '[]'::jsonb,
  deductions       jsonb not null default '[]'::jsonb,
  gross_earnings   numeric(14,2) not null default 0,
  total_deductions numeric(14,2) not null default 0,
  net_pay          numeric(14,2) not null default 0,
  employer_pf      numeric(14,2) not null default 0,
  employer_esi     numeric(14,2) not null default 0,
  status           text not null default 'draft' check (status in ('draft','processed','approved','paid')),
  remarks          text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (payroll_id, employee_id)
);

-- =====================================================================
-- Lifecycle modules
-- =====================================================================

create table public.documents (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  category    text not null default 'other' check (category in (
                'aadhaar','pan','photo','education','experience','address_proof','bank_proof',
                'offer_letter','appointment_letter','other')),
  title       text not null,
  file_path   text not null,
  file_name   text not null,
  mime_type   text,
  size_bytes  bigint,
  verified    boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  expiry_date date,
  notes       text,
  uploaded_by uuid default auth.uid() references public.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.performance (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id    uuid not null references public.employees(id) on delete cascade,
  reviewer_id    uuid references public.employees(id) on delete set null, -- employees.id
  cycle          text not null,
  period_start   date not null,
  period_end     date not null,
  goals          jsonb not null default '[]'::jsonb,
  self_rating    numeric(4,2),
  manager_rating numeric(4,2),
  final_rating   numeric(4,2),
  strengths      text,
  improvements   text,
  comments       text,
  status         text not null default 'draft' check (status in ('draft','self_review','manager_review','completed')),
  completed_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (period_end >= period_start)
);

create table public.tasks (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id  uuid not null references public.employees(id) on delete cascade, -- assignee
  title        text not null,
  description  text,
  priority     text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  status       text not null default 'todo' check (status in ('todo','in_progress','review','done','cancelled')),
  due_date     date,
  assigned_by  uuid default auth.uid() references public.users(id) on delete set null,
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table public.expenses (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id   uuid not null references public.employees(id) on delete cascade,
  title         text not null,
  category      text not null,
  expense_date  date not null,
  amount        numeric(14,2) not null check (amount >= 0),
  description   text,
  receipt_path  text,
  status        text not null default 'pending' check (status in ('pending','approved','rejected','reimbursed')),
  approver_id   uuid references public.users(id) on delete set null,
  approved_at   timestamptz,
  remarks       text,
  payroll_id    uuid references public.payroll(id) on delete set null,
  reimbursed_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.assets (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id   uuid references public.employees(id) on delete set null, -- current custodian
  asset_code    text not null, -- generated by trigger when blank
  name          text not null,
  category      text not null,
  brand         text,
  model         text,
  serial_number text,
  purchase_date date,
  purchase_cost numeric(14,2),
  condition     text not null default 'good' check (condition in ('new','good','fair','damaged')),
  status        text not null default 'available' check (status in ('available','assigned','under_repair','retired','lost')),
  assigned_date date,
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (company_id, asset_code)
);

create table public.helpdesk_tickets (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade, -- raised by
  ticket_no   text not null, -- generated by trigger when blank
  category    text not null,
  subject     text not null,
  description text,
  priority    text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  status      text not null default 'open' check (status in ('open','in_progress','resolved','closed')),
  assigned_to uuid references public.users(id) on delete set null,
  resolution  text,
  resolved_at timestamptz,
  comments    jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, ticket_no)
);

create table public.exit_requests (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id         uuid not null references public.employees(id) on delete cascade,
  exit_type           text not null default 'resignation'
                        check (exit_type in ('resignation','termination','retirement','absconding','contract_end')),
  resignation_date    date not null,
  reason              text,
  notice_period_days  integer not null default 30 check (notice_period_days >= 0),
  requested_last_day  date,
  last_working_day    date,
  status              text not null default 'submitted' check (status in (
                        'submitted','manager_approved','hr_approved','notice_period','clearance',
                        'settlement','completed','rejected','withdrawn')),
  manager_approved_by uuid,
  manager_approved_at timestamptz,
  hr_approved_by      uuid,
  hr_approved_at      timestamptz,
  checklist           jsonb not null default '[]'::jsonb,
  settlement          jsonb,
  exit_interview      text,
  completed_at        timestamptz,
  remarks             text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- =====================================================================
-- Platform
-- =====================================================================

create table public.workflows (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  key         text not null check (key in ('employee_creation','attendance','leave','payroll','exit')),
  name        text not null,
  description text,
  steps       jsonb not null default '[]'::jsonb, -- array of step labels
  settings    jsonb not null default '{}'::jsonb,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, key)
);

create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  user_id    uuid not null references public.users(id) on delete cascade,
  title      text not null,
  message    text,
  type       text not null default 'info' check (type in ('info','success','warning','error')),
  link       text,
  is_read    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Immutable trail. No FK on user_id / employee_id so history survives deletes.
create table public.audit_logs (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  user_id     uuid,
  actor_name  text,
  action      text not null,
  entity      text not null,
  entity_id   uuid,
  employee_id uuid,
  summary     text,
  old_data    jsonb,
  new_data    jsonb,
  created_at  timestamptz not null default now()
);

create table public.announcements (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  title         text not null,
  body          text not null,
  priority      text not null default 'normal' check (priority in ('normal','important','urgent')),
  department_id uuid references public.departments(id) on delete set null,
  is_pinned     boolean not null default false,
  published_at  timestamptz not null default now(),
  expires_at    date,
  created_by    uuid default auth.uid() references public.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- =====================================================================
-- Indexes
-- =====================================================================

-- company scoping / FK indexes
create index branches_company_idx            on public.branches (company_id);
create index departments_company_idx         on public.departments (company_id);
create index designations_company_idx        on public.designations (company_id);
create index designations_department_idx     on public.designations (department_id);
create index shifts_company_idx              on public.shifts (company_id);
create index permissions_company_idx         on public.permissions (company_id);
create index users_company_idx               on public.users (company_id);
create index users_role_idx                  on public.users (role_id);
create index users_employee_idx              on public.users (employee_id);

create index employees_company_status_idx    on public.employees (company_id, status);
create index employees_department_idx        on public.employees (department_id);
create index employees_designation_idx       on public.employees (designation_id);
create index employees_branch_idx            on public.employees (branch_id);
create index employees_manager_idx           on public.employees (reporting_manager_id);
create index employees_shift_idx             on public.employees (shift_id);
create index employees_user_idx              on public.employees (user_id);
create index employees_name_idx              on public.employees (company_id, full_name);

create index employee_financials_company_idx on public.employee_financials (company_id);
create index salary_structures_employee_idx  on public.salary_structures (employee_id, effective_from desc);
create index salary_structures_company_idx   on public.salary_structures (company_id);

create index attendance_company_date_idx     on public.attendance (company_id, date);
create index attendance_employee_date_idx    on public.attendance (employee_id, date);
create index attendance_company_status_idx   on public.attendance (company_id, status);
create index attendance_leave_request_idx    on public.attendance (leave_request_id);

create index leave_types_company_idx         on public.leave_types (company_id);
create index leave_balances_company_idx      on public.leave_balances (company_id, year);
create index leave_balances_type_idx         on public.leave_balances (leave_type_id);
create index leave_requests_company_status_idx on public.leave_requests (company_id, status);
create index leave_requests_employee_idx     on public.leave_requests (employee_id, from_date);
create index leave_requests_type_idx         on public.leave_requests (leave_type_id);
create index leave_requests_manager_idx      on public.leave_requests (manager_id);
create index leave_register_company_idx      on public.leave_register (company_id, year, month);

create index holidays_company_date_idx       on public.holidays (company_id, date);
create index salary_components_company_idx   on public.salary_components (company_id);

create index payroll_company_status_idx      on public.payroll (company_id, status);
create index payslips_employee_idx           on public.payslips (employee_id, month);
create index payslips_company_status_idx     on public.payslips (company_id, status);

create index documents_employee_idx          on public.documents (employee_id);
create index documents_company_category_idx  on public.documents (company_id, category);

create index performance_employee_idx        on public.performance (employee_id);
create index performance_company_status_idx  on public.performance (company_id, status);
create index performance_reviewer_idx        on public.performance (reviewer_id);

create index tasks_employee_idx              on public.tasks (employee_id);
create index tasks_company_status_idx        on public.tasks (company_id, status);

create index expenses_employee_idx           on public.expenses (employee_id);
create index expenses_company_status_idx     on public.expenses (company_id, status);
create index expenses_payroll_idx            on public.expenses (payroll_id);

create index assets_employee_idx             on public.assets (employee_id);
create index assets_company_status_idx       on public.assets (company_id, status);

create index helpdesk_employee_idx           on public.helpdesk_tickets (employee_id);
create index helpdesk_company_status_idx     on public.helpdesk_tickets (company_id, status);
create index helpdesk_assigned_idx           on public.helpdesk_tickets (assigned_to);

create index exit_requests_employee_idx      on public.exit_requests (employee_id);
create index exit_requests_company_status_idx on public.exit_requests (company_id, status);

create index workflows_company_idx           on public.workflows (company_id);
create index notifications_user_read_idx     on public.notifications (user_id, is_read);
create index notifications_company_idx       on public.notifications (company_id);
create index audit_logs_company_created_idx  on public.audit_logs (company_id, created_at desc);
create index audit_logs_employee_idx         on public.audit_logs (employee_id);
create index audit_logs_entity_idx           on public.audit_logs (entity, entity_id);
create index announcements_company_idx       on public.announcements (company_id, published_at desc);
