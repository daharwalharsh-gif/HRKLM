-- =====================================================================
-- KLM HRMS — 0008 advance pay
--
-- salary_advances: money paid to an employee ahead of salary. Each row is
-- deducted from the salary of deduct_month (first day of that month) and
-- shows under "Advance" on that month's salary sheet and payslip.
-- =====================================================================

create table if not exists public.salary_advances (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id   uuid not null references public.employees(id) on delete cascade,
  paid_on       date not null,
  amount        numeric(14,2) not null check (amount > 0),
  deduct_month  date not null check (extract(day from deduct_month) = 1),
  remarks       text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists salary_advances_company_month on public.salary_advances (company_id, deduct_month);
create index if not exists salary_advances_employee on public.salary_advances (employee_id);

-- Payroll people with access to the employee read / write; employees see their own advances.
select app.apply_employee_policies('salary_advances', 'payroll', false, false, false, false);

drop trigger if exists set_updated_at on public.salary_advances;
create trigger set_updated_at before update on public.salary_advances
  for each row execute function app.tg_set_updated_at();

drop trigger if exists audit_row on public.salary_advances;
create trigger audit_row after insert or update or delete on public.salary_advances
  for each row execute function app.tg_audit();
