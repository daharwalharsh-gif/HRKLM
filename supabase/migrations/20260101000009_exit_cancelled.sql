-- =====================================================================
-- KLM HRMS — 0009 HR can cancel an exit that is under way
--
-- exit_requests.status gains 'cancelled': HR stops an exit at any step
-- before it is completed, so a new exit can be started again.
-- =====================================================================

alter table public.exit_requests drop constraint if exists exit_requests_status_check;
alter table public.exit_requests add constraint exit_requests_status_check check (status in (
  'submitted','manager_approved','hr_approved','notice_period','clearance',
  'settlement','completed','rejected','withdrawn','cancelled'));
