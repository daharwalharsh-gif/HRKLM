-- =====================================================================
-- KLM HRMS — 0003 triggers
--   (a) updated_at maintenance
--   (b) employee code generation       EMP-0001 …
--   (c) helpdesk ticket numbers        HD-00001 …
--   (d) asset codes                    AST-0001 …
--   (e) attendance month-lock guard
--   (f) self-service guards (defence in depth on top of RLS)
--   (g) generic audit trail with masking of sensitive identifiers
-- =====================================================================

-- ---------------------------------------------------------------------
-- (a) updated_at
-- ---------------------------------------------------------------------
create or replace function app.tg_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare
  t record;
begin
  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'updated_at' and tb.table_type = 'BASE TABLE'
  loop
    execute format('drop trigger if exists set_updated_at on public.%I', t.table_name);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function app.tg_set_updated_at()', t.table_name);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- (b) Employee code: prefix || zero-padded counter, per company.
--     A supplied code is kept; the counter jumps past its numeric suffix.
-- ---------------------------------------------------------------------
create or replace function app.tg_employee_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prefix text;
  v_pad    integer;
  v_next   integer;
  v_digits text;
  v_num    bigint;
begin
  select c.employee_code_prefix, c.employee_code_padding, c.next_employee_number
    into v_prefix, v_pad, v_next
  from public.companies c
  where c.id = new.company_id
  for update;

  if not found then
    raise exception 'Unknown company for employee' using errcode = '23503';
  end if;

  if new.employee_code is null or btrim(new.employee_code) = '' then
    loop
      new.employee_code := coalesce(v_prefix, '') || lpad(v_next::text, greatest(coalesce(v_pad, 4), length(v_next::text)), '0');
      v_next := v_next + 1;
      exit when not exists (
        select 1 from public.employees e where e.company_id = new.company_id and e.employee_code = new.employee_code
      );
    end loop;
    update public.companies set next_employee_number = v_next where id = new.company_id;
  else
    new.employee_code := btrim(new.employee_code);
    v_digits := substring(new.employee_code from '(\d+)$');
    if v_digits is not null and length(v_digits) <= 9 then
      v_num := v_digits::bigint;
      if v_num >= v_next then
        update public.companies set next_employee_number = (v_num + 1)::integer where id = new.company_id;
      end if;
    end if;
  end if;

  return new;
end;
$$;

create trigger employees_generate_code
  before insert on public.employees
  for each row execute function app.tg_employee_code();

-- ---------------------------------------------------------------------
-- (c) Helpdesk ticket number  HD-00001
-- ---------------------------------------------------------------------
create or replace function app.tg_ticket_no()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next bigint;
begin
  if new.ticket_no is null or btrim(new.ticket_no) = '' then
    perform pg_advisory_xact_lock(hashtext('helpdesk_ticket_no:' || new.company_id::text));
    select coalesce(max(nullif(substring(t.ticket_no from '(\d+)$'), '')::bigint), 0) + 1
      into v_next
    from public.helpdesk_tickets t
    where t.company_id = new.company_id;
    new.ticket_no := 'HD-' || lpad(v_next::text, greatest(5, length(v_next::text)), '0');
  end if;
  return new;
end;
$$;

create trigger helpdesk_generate_ticket_no
  before insert on public.helpdesk_tickets
  for each row execute function app.tg_ticket_no();

-- ---------------------------------------------------------------------
-- (d) Asset code  AST-0001
-- ---------------------------------------------------------------------
create or replace function app.tg_asset_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next bigint;
begin
  if new.asset_code is null or btrim(new.asset_code) = '' then
    perform pg_advisory_xact_lock(hashtext('asset_code:' || new.company_id::text));
    select coalesce(max(nullif(substring(a.asset_code from '(\d+)$'), '')::bigint), 0) + 1
      into v_next
    from public.assets a
    where a.company_id = new.company_id and a.asset_code like 'AST-%';
    new.asset_code := 'AST-' || lpad(v_next::text, greatest(4, length(v_next::text)), '0');
  end if;
  return new;
end;
$$;

create trigger assets_generate_code
  before insert on public.assets
  for each row execute function app.tg_asset_code();

-- ---------------------------------------------------------------------
-- (e) Attendance lock guard
--   * a locked row cannot be changed/deleted, except an UPDATE that sets
--     is_locked = false by a user with payroll.edit (unlock);
--   * no new rows for a month whose payroll run has attendance_locked.
--   Server-side contexts without a JWT (service role / migrations) bypass.
-- ---------------------------------------------------------------------
create or replace function app.tg_attendance_lock_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.payroll p
      where p.company_id = new.company_id
        and p.month = date_trunc('month', new.date::timestamp)::date
        and p.attendance_locked
    ) then
      raise exception 'Attendance for % is locked for payroll', to_char(new.date, 'Mon YYYY') using errcode = '42501';
    end if;
    return new;
  end if;

  if old.is_locked then
    if tg_op = 'UPDATE' and new.is_locked = false and app.has_perm('payroll', 'edit') then
      return new;
    end if;
    raise exception 'Attendance for % is locked for payroll', to_char(old.date, 'DD Mon YYYY') using errcode = '42501';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger attendance_lock_guard
  before insert or update or delete on public.attendance
  for each row execute function app.tg_attendance_lock_guard();

-- ---------------------------------------------------------------------
-- (f) Self-service guards
--   RLS lets employees write some of their own rows (apply leave, submit
--   expense, resign, rate themselves, update task status). RLS cannot
--   restrict columns, so these guards stop an employee from approving
--   their own requests through the API. Users whose role has company-wide
--   edit/approve rights on the module are not restricted.
--
--   tg_argv: [0] module
--            [1] protected columns that a self-service user may not change
--            [2] statuses a self-service UPDATE may move the row to
--            [3] statuses allowed on a self-service INSERT ('{}' = any)
--            [4] statuses in which a self-service user may edit, delete
--                or change the status of the row ('{}' = any)
-- ---------------------------------------------------------------------
create or replace function app.tg_self_service_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_module          text   := tg_argv[0];
  v_protected       text[] := tg_argv[1]::text[];
  v_update_statuses text[] := tg_argv[2]::text[];
  v_insert_statuses text[] := tg_argv[3]::text[];
  v_edit_statuses   text[] := tg_argv[4]::text[];
  v_row             jsonb;
  v_old             jsonb;
  v_new             jsonb;
  k                 text;
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;

  v_row := to_jsonb(coalesce(new, old));
  if (v_row ->> 'employee_id') is distinct from app.current_employee_id()::text then
    return coalesce(new, old); -- not acting on own record
  end if;

  if app.current_role_scope() = 'company'
     and (app.has_perm(v_module, 'approve') or app.has_perm(v_module, 'edit')) then
    return coalesce(new, old); -- HR / admins
  end if;

  if tg_op = 'INSERT' then
    if cardinality(v_insert_statuses) > 0 and not ((v_row ->> 'status') = any (v_insert_statuses)) then
      raise exception 'You cannot create this record with status "%"', v_row ->> 'status' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if cardinality(v_edit_statuses) > 0 and not ((v_row ->> 'status') = any (v_edit_statuses)) then
      raise exception 'This record can no longer be deleted (status "%")', v_row ->> 'status' using errcode = '42501';
    end if;
    return old;
  end if;

  -- UPDATE
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);

  foreach k in array v_protected loop
    if (v_old -> k) is distinct from (v_new -> k) then
      raise exception 'You are not allowed to change "%" on your own record', k using errcode = '42501';
    end if;
  end loop;

  -- Edits and status changes (cancel / withdraw / hand-off) only from an editable status,
  -- e.g. an employee cannot cancel leave that HR has already approved.
  if cardinality(v_edit_statuses) > 0 and not ((v_old ->> 'status') = any (v_edit_statuses)) then
    raise exception 'This record can no longer be changed (status "%")', v_old ->> 'status' using errcode = '42501';
  end if;

  if (v_old ->> 'status') is distinct from (v_new ->> 'status')
     and not ((v_new ->> 'status') = any (v_update_statuses)) then
    raise exception 'You cannot move your own record to status "%"', v_new ->> 'status' using errcode = '42501';
  end if;

  return new;
end;
$$;

-- Leave: employee may apply (pending / manager_approved when no manager)
-- and cancel; never approve or touch approval columns.
create trigger leave_requests_self_guard
  before insert or update on public.leave_requests
  for each row execute function app.tg_self_service_guard(
    'leave',
    '{employee_id,manager_id,manager_action_at,manager_remarks,hr_action_by,hr_action_at,hr_remarks}',
    '{cancelled}',
    '{pending,manager_approved}',
    '{pending,manager_approved}');

-- Expenses: submit as pending, edit/delete only while pending.
create trigger expenses_self_guard
  before insert or update or delete on public.expenses
  for each row execute function app.tg_self_service_guard(
    'expenses',
    '{employee_id,approver_id,approved_at,payroll_id,reimbursed_at}',
    '{}',
    '{pending}',
    '{pending}');

-- Exit: submit resignation, withdraw while still submitted; approvals/clearance/settlement are HR's.
create trigger exit_requests_self_guard
  before insert or update on public.exit_requests
  for each row execute function app.tg_self_service_guard(
    'exit',
    '{employee_id,exit_type,manager_approved_by,manager_approved_at,hr_approved_by,hr_approved_at,last_working_day,checklist,settlement,completed_at}',
    '{withdrawn}',
    '{submitted}',
    '{submitted}');

-- Performance: self rating + hand-off to manager review, only during self review.
create trigger performance_self_guard
  before update on public.performance
  for each row execute function app.tg_self_service_guard(
    'performance',
    '{employee_id,reviewer_id,cycle,period_start,period_end,manager_rating,final_rating,completed_at}',
    '{manager_review}',
    '{}',
    '{self_review}');

-- Attendance self check-in/out: only today's (±1 day for night shifts)
-- web record; cannot touch lock / leave linkage.
create or replace function app.tg_attendance_self_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date;
begin
  if auth.uid() is null or new.employee_id is distinct from app.current_employee_id() then
    return new;
  end if;
  if app.current_role_scope() = 'company'
     and (app.has_perm('attendance', 'edit') or app.has_perm('attendance', 'add')) then
    return new;
  end if;
  select (now() at time zone coalesce(c.timezone, 'Asia/Kolkata'))::date into v_today
  from public.companies c where c.id = new.company_id;

  if new.date not between v_today - 1 and v_today + 1 then
    raise exception 'You can only record your own attendance for today' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and new.source not in ('web') then
    raise exception 'Self check-in must use source "web"' using errcode = '42501';
  end if;
  if new.is_locked then
    raise exception 'You cannot lock attendance' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (
       new.date is distinct from old.date
    or new.employee_id is distinct from old.employee_id
    or new.leave_request_id is distinct from old.leave_request_id
    or new.source is distinct from old.source) then
    raise exception 'You are not allowed to change these attendance fields' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger attendance_self_guard
  before insert or update on public.attendance
  for each row execute function app.tg_attendance_self_guard();

-- users: a user may update their own row (last_login_at, avatar, name)
-- but never their role, company, employee link, e-mail or active flag.
-- Also keep role/employee references inside the same company.
create or replace function app.tg_users_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.roles r where r.id = new.role_id and r.company_id = new.company_id) then
    raise exception 'Role does not belong to this company' using errcode = '23503';
  end if;
  if new.employee_id is not null
     and not exists (select 1 from public.employees e where e.id = new.employee_id and e.company_id = new.company_id) then
    raise exception 'Employee does not belong to this company' using errcode = '23503';
  end if;

  if tg_op = 'UPDATE' and auth.uid() is not null and new.id = auth.uid() and not app.has_perm('users', 'edit') then
    if new.role_id is distinct from old.role_id
       or new.company_id is distinct from old.company_id
       or new.employee_id is distinct from old.employee_id
       or new.email is distinct from old.email
       or new.is_active is distinct from old.is_active then
      raise exception 'You can only update your own name, avatar and last login' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger users_guard
  before insert or update on public.users
  for each row execute function app.tg_users_guard();

-- ---------------------------------------------------------------------
-- (g) Generic audit trail
-- ---------------------------------------------------------------------
create or replace function app.tg_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old     jsonb;
  v_new     jsonb;
  v_row     jsonb;
  v_company uuid;
  v_entity  uuid;
  v_emp     uuid;
  v_actor   uuid := auth.uid();
  v_name    text;
  v_ignore  text[] := array['updated_at', 'next_employee_number', 'last_login_at'];
begin
  if coalesce(current_setting('app.skip_audit', true), '') = 'on' then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_old := to_jsonb(old);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new := to_jsonb(new);
  end if;

  if tg_op = 'UPDATE' and (v_old - v_ignore) = (v_new - v_ignore) then
    return null; -- nothing meaningful changed
  end if;

  v_row := coalesce(v_new, v_old);
  v_entity := nullif(v_row ->> 'id', '')::uuid;

  if tg_table_name = 'companies' then
    v_company := v_entity;
  else
    v_company := nullif(v_row ->> 'company_id', '')::uuid;
  end if;

  if tg_table_name = 'employees' then
    v_emp := v_entity;
  elsif v_row ? 'employee_id' then
    v_emp := nullif(v_row ->> 'employee_id', '')::uuid;
  end if;

  -- Company being deleted (cascade) -> nothing to attach the log to.
  if v_company is null or not exists (select 1 from public.companies c where c.id = v_company) then
    return null;
  end if;

  if v_actor is not null then
    select u.full_name into v_name from public.users u where u.id = v_actor;
  end if;

  insert into public.audit_logs (company_id, user_id, actor_name, action, entity, entity_id, employee_id, summary, old_data, new_data)
  values (
    v_company,
    v_actor,
    v_name,
    case tg_op when 'INSERT' then 'create' when 'UPDATE' then 'update' else 'delete' end,
    tg_table_name,
    v_entity,
    v_emp,
    null,
    app.mask_sensitive(v_old),
    app.mask_sensitive(v_new)
  );

  return null;
end;
$$;

do $$
declare
  t record;
begin
  for t in
    select tb.table_name
    from information_schema.tables tb
    where tb.table_schema = 'public'
      and tb.table_type = 'BASE TABLE'
      and tb.table_name not in ('notifications', 'audit_logs')
  loop
    execute format('drop trigger if exists audit_row on public.%I', t.table_name);
    execute format('create trigger audit_row after insert or update or delete on public.%I for each row execute function app.tg_audit()', t.table_name);
  end loop;
end;
$$;

grant execute on all functions in schema app to authenticated, service_role;
