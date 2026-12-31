-- =====================================================================
-- KLM HRMS — 0012 payslips paid in the full & final settlement
--
-- payslips.paid_in_fnf: the payslip's net pay went into the employee's F&F
-- (pending salary) and was paid there when the exit was completed. The run's
-- bank transfer statement leaves it out so it is not paid twice.
-- =====================================================================

alter table public.payslips add column if not exists paid_in_fnf boolean not null default false;
