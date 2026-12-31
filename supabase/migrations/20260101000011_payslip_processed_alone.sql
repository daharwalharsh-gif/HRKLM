-- =====================================================================
-- KLM HRMS — 0011 payslips processed on their own
--
-- payslips.processed_alone: HR ran payroll for this one employee (New payroll
-- run → Single employee, or Process one employee on the run). Processing all
-- employees later leaves these payslips exactly as they are.
-- =====================================================================

alter table public.payslips add column if not exists processed_alone boolean not null default false;
