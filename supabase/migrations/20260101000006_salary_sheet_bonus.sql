-- =====================================================================
-- KLM HRMS — 0006 salary sheet details on payslips, bonus register
--
-- payslips.calc keeps the inputs and results of the company salary-sheet
-- calculation (working days, EL, CL, holidays, advance, arrear, rates,
-- divisor, PF/ESI reasons) so every payslip can show how it was calculated.
--
-- bonus_register holds, per employee and financial year (April–March),
-- the paid days imported or typed for each month, per-employee wage
-- overrides, advance due and amounts already paid.
-- =====================================================================

alter table public.payslips add column if not exists calc jsonb;

create table if not exists public.bonus_register (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id  uuid not null references public.employees(id) on delete cascade,
  fy_start     integer not null check (fy_start between 2000 and 2100),   -- 2026 = April 2026 – March 2027
  days         jsonb not null default '{}'::jsonb,                          -- paid days by "YYYY-MM"
  first_rate   numeric(12,2) check (first_rate is null or first_rate > 0),     -- April–September wage override
  revised_rate numeric(12,2) check (revised_rate is null or revised_rate > 0), -- October–March wage override
  advance_due  numeric(14,2) not null default 0 check (advance_due >= 0),
  paid         numeric(14,2) not null default 0 check (paid >= 0),
  remarks      text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (employee_id, fy_start)
);

create index if not exists bonus_register_company_fy on public.bonus_register (company_id, fy_start);

-- Payroll people with access to the employee read / write; employees see their own row.
select app.apply_employee_policies('bonus_register', 'payroll', false, false, false, false);

drop trigger if exists set_updated_at on public.bonus_register;
create trigger set_updated_at before update on public.bonus_register
  for each row execute function app.tg_set_updated_at();

drop trigger if exists audit_row on public.bonus_register;
create trigger audit_row after insert or update or delete on public.bonus_register
  for each row execute function app.tg_audit();
