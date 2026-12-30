-- =====================================================================
-- KLM HRMS — 0010 extra working marked as paid
--
-- extra_work_payments: Payroll → Extra working shows the time each employee
-- punched out after the shift ended. Ticking "Paid" stores one row per
-- employee and month with the minutes and amount at that time.
-- =====================================================================

create table if not exists public.extra_work_payments (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default app.current_company_id() references public.companies(id) on delete cascade,
  employee_id   uuid not null references public.employees(id) on delete cascade,
  month         date not null check (extract(day from month) = 1),
  minutes       integer not null default 0 check (minutes >= 0),
  amount        numeric(14,2) not null default 0 check (amount >= 0),
  paid_on       date not null,
  remarks       text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (employee_id, month)
);

create index if not exists extra_work_payments_company_month on public.extra_work_payments (company_id, month);

-- Payroll people with access to the employee read / write; employees see their own.
select app.apply_employee_policies('extra_work_payments', 'payroll', false, false, false, false);

drop trigger if exists set_updated_at on public.extra_work_payments;
create trigger set_updated_at before update on public.extra_work_payments
  for each row execute function app.tg_set_updated_at();

drop trigger if exists audit_row on public.extra_work_payments;
create trigger audit_row after insert or update or delete on public.extra_work_payments
  for each row execute function app.tg_audit();
