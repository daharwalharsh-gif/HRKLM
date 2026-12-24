-- =====================================================================
-- KLM HRMS — 0004 Row Level Security
-- Company isolation on every table + role/permission/scope rules.
-- The local (browser) data mode emulates exactly these rules.
--
-- Pattern for employee-linked tables (app.apply_employee_policies):
--   SELECT  own row
--           OR (module.view AND can_access_employee)
--           OR (manager_visible AND is_manager_of)
--   INSERT  (module.add AND can_access_employee) OR (self_insert AND own)
--   UPDATE  ((module.edit OR module.approve) AND can_access_employee)
--           OR (self_update AND own) OR (manager_visible AND is_manager_of)
--   DELETE  (module.delete AND can_access_employee) OR (self_delete AND own)
-- all AND-ed with company_id = app.current_company_id().
-- Constant sub-expressions are wrapped in (select …) so Postgres
-- evaluates them once per statement (initPlan), not once per row.
-- =====================================================================

create or replace function app.drop_policies(p_table text)
returns void
language plpgsql
as $$
declare
  p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = p_table loop
    execute format('drop policy if exists %I on public.%I', p.policyname, p_table);
  end loop;
end;
$$;

create or replace function app.apply_employee_policies(
  p_table                 text,
  p_module                text,
  p_self_insert           boolean,
  p_self_update           boolean,
  p_self_delete           boolean,
  p_manager_visible       boolean,
  p_self_select_condition text default null
)
returns void
language plpgsql
as $$
declare
  v_company  text := 'company_id = (select app.current_company_id())';
  v_self     text := 'employee_id = (select app.current_employee_id())';
  v_self_sel text;
  v_mgr      text := case when p_manager_visible then ' or app.is_manager_of(employee_id)' else '' end;
  v_update   text;
begin
  v_self_sel := case
                  when p_self_select_condition is null then v_self
                  else '(' || v_self || ' and ' || p_self_select_condition || ')'
                end;

  execute format('alter table public.%I enable row level security', p_table);
  perform app.drop_policies(p_table);

  execute format(
    'create policy %I on public.%I for select to authenticated using (%s and (%s or ((select app.has_perm(%L, %L)) and app.can_access_employee(employee_id))%s))',
    p_table || '_select', p_table, v_company, v_self_sel, p_module, 'view', v_mgr);

  execute format(
    'create policy %I on public.%I for insert to authenticated with check (%s and (((select app.has_perm(%L, %L)) and app.can_access_employee(employee_id))%s))',
    p_table || '_insert', p_table, v_company, p_module, 'add',
    case when p_self_insert then ' or ' || v_self else '' end);

  v_update := format(
    '%s and ((((select app.has_perm(%L, %L)) or (select app.has_perm(%L, %L))) and app.can_access_employee(employee_id))%s%s)',
    v_company, p_module, 'edit', p_module, 'approve',
    case when p_self_update then ' or ' || v_self else '' end, v_mgr);

  execute format(
    'create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
    p_table || '_update', p_table, v_update, v_update);

  execute format(
    'create policy %I on public.%I for delete to authenticated using (%s and (((select app.has_perm(%L, %L)) and app.can_access_employee(employee_id))%s))',
    p_table || '_delete', p_table, v_company, p_module, 'delete',
    case when p_self_delete then ' or ' || v_self else '' end);
end;
$$;

-- Organisation master tables: readable by every member, writable by module rights.
create or replace function app.apply_master_policies(p_table text, p_module text)
returns void
language plpgsql
as $$
declare
  v_company text := 'company_id = (select app.current_company_id())';
begin
  execute format('alter table public.%I enable row level security', p_table);
  perform app.drop_policies(p_table);

  execute format('create policy %I on public.%I for select to authenticated using (%s)',
    p_table || '_select', p_table, v_company);
  execute format('create policy %I on public.%I for insert to authenticated with check (%s and (select app.has_perm(%L, %L)))',
    p_table || '_insert', p_table, v_company, p_module, 'add');
  execute format('create policy %I on public.%I for update to authenticated using (%s and (select app.has_perm(%L, %L))) with check (%s and (select app.has_perm(%L, %L)))',
    p_table || '_update', p_table, v_company, p_module, 'edit', v_company, p_module, 'edit');
  execute format('create policy %I on public.%I for delete to authenticated using (%s and (select app.has_perm(%L, %L)))',
    p_table || '_delete', p_table, v_company, p_module, 'delete');
end;
$$;

-- ---------------------------------------------------------------------
-- Employee-linked tables
--                                  table                 module         self_ins self_upd self_del mgr_visible
-- ---------------------------------------------------------------------
select app.apply_employee_policies('attendance',          'attendance',  true,  true,  false, true);
select app.apply_employee_policies('leave_requests',      'leave',       true,  true,  false, true);
select app.apply_employee_policies('leave_balances',      'leave',       false, false, false, true);
select app.apply_employee_policies('leave_register',      'leave',       false, false, false, true);
select app.apply_employee_policies('tasks',               'tasks',       false, true,  false, true);
select app.apply_employee_policies('performance',         'performance', false, true,  false, true);
select app.apply_employee_policies('expenses',            'expenses',    true,  true,  true,  true);
select app.apply_employee_policies('exit_requests',       'exit',        true,  true,  false, true);
select app.apply_employee_policies('documents',           'documents',   true,  false, true,  false);
select app.apply_employee_policies('helpdesk_tickets',    'helpdesk',    true,  true,  false, false);
select app.apply_employee_policies('employee_financials', 'payroll',     false, false, false, false);
select app.apply_employee_policies('salary_structures',   'payroll',     false, false, false, false);
-- Employees only see their own payslips once payroll is approved.
select app.apply_employee_policies('payslips',            'payroll',     false, false, false, false, $c$status in ('approved','paid')$c$);

-- Leave approvers write the leave days into attendance (source = 'leave').
create policy attendance_leave_sync_insert on public.attendance
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
    and source = 'leave'
  );

create policy attendance_leave_sync_update on public.attendance
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
    and source = 'leave'
  );

-- Leave approvers maintain balances; onboarding initialises them.
create policy leave_balances_approver_insert on public.leave_balances
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
  );

create policy leave_balances_approver_update on public.leave_balances
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'approve'))
    and app.can_access_employee(employee_id)
  );

create policy leave_balances_onboarding_insert on public.leave_balances
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'add'))
    and app.employee_in_company(employee_id)
  );

-- EL encashment is also run by payroll (the encashed days are paid with salary).
create policy leave_balances_encash_update on public.leave_balances
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('payroll', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('payroll', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  );

-- The EL register is kept by leave editors with company or department reach. Managers and
-- employees only read it (select policy above): no manager / self writes.
drop policy leave_register_insert on public.leave_register;
drop policy leave_register_update on public.leave_register;
drop policy leave_register_delete on public.leave_register;
create policy leave_register_insert on public.leave_register
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  );
create policy leave_register_update on public.leave_register
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  );
create policy leave_register_delete on public.leave_register
  for delete to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('leave', 'edit'))
    and (select app.current_role_scope()) in ('company', 'department')
    and app.can_access_employee(employee_id)
  );

-- Onboarding / employee edit writes statutory + salary data.
-- NOTE: SELECT stays payroll.view (or self), so these writers must not
-- ask for the row back (use return=minimal, i.e. no .select()).
create policy employee_financials_onboarding_insert on public.employee_financials
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'add'))
    and app.employee_in_company(employee_id)
  );

create policy employee_financials_onboarding_update on public.employee_financials
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
    and app.employee_in_company(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
    and app.employee_in_company(employee_id)
  );

create policy salary_structures_onboarding_insert on public.salary_structures
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'add'))
    and app.employee_in_company(employee_id)
  );

create policy salary_structures_onboarding_update on public.salary_structures
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
    and app.employee_in_company(employee_id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
    and app.employee_in_company(employee_id)
  );

-- ---------------------------------------------------------------------
-- employees (the master record)
-- The SELECT rule reads department/manager from the row itself (not via
-- can_access_employee) so INSERT … RETURNING works for the new row.
-- ---------------------------------------------------------------------
alter table public.employees enable row level security;
select app.drop_policies('employees');

create policy employees_select on public.employees
  for select to authenticated
  using (
    company_id = (select app.current_company_id())
    and (
         id = (select app.current_employee_id())
      or (reporting_manager_id is not null and reporting_manager_id = (select app.current_employee_id()))
      or (
            (select app.has_perm('employees', 'view'))
        and (
               (select app.current_role_scope()) = 'company'
            or ((select app.current_role_scope()) = 'department'
                and department_id is not null
                and department_id = (select app.current_department_id()))
        )
      )
    )
  );

create policy employees_insert on public.employees
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'add'))
  );

create policy employees_update on public.employees
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
    and app.can_access_employee(id)
  )
  with check (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'edit'))
  );

create policy employees_delete on public.employees
  for delete to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('employees', 'delete'))
    and app.can_access_employee(id)
  );

-- ---------------------------------------------------------------------
-- assets (custodian employee_id is nullable)
-- ---------------------------------------------------------------------
alter table public.assets enable row level security;
select app.drop_policies('assets');

create policy assets_select on public.assets
  for select to authenticated
  using (
    company_id = (select app.current_company_id())
    and (
         (select app.has_perm('assets', 'view'))
      or (employee_id is not null and employee_id = (select app.current_employee_id()))
    )
  );

create policy assets_insert on public.assets
  for insert to authenticated
  with check (company_id = (select app.current_company_id()) and (select app.has_perm('assets', 'add')));

create policy assets_update on public.assets
  for update to authenticated
  using (company_id = (select app.current_company_id()) and (select app.has_perm('assets', 'edit')))
  with check (company_id = (select app.current_company_id()) and (select app.has_perm('assets', 'edit')));

create policy assets_delete on public.assets
  for delete to authenticated
  using (company_id = (select app.current_company_id()) and (select app.has_perm('assets', 'delete')));

-- ---------------------------------------------------------------------
-- Organisation masters
-- ---------------------------------------------------------------------
select app.apply_master_policies('branches',          'settings');
select app.apply_master_policies('departments',       'settings');
select app.apply_master_policies('designations',      'settings');
select app.apply_master_policies('holidays',          'settings');
select app.apply_master_policies('leave_types',       'settings');
select app.apply_master_policies('salary_components', 'settings');
select app.apply_master_policies('announcements',     'settings');
select app.apply_master_policies('shifts',            'shifts');
select app.apply_master_policies('workflows',         'workflows');
select app.apply_master_policies('roles',             'users');
select app.apply_master_policies('permissions',       'users');

-- companies: members read their own company; settings.edit updates it.
-- Creation goes through bootstrap_company(); no client delete.
alter table public.companies enable row level security;
select app.drop_policies('companies');

create policy companies_select on public.companies
  for select to authenticated
  using (id = (select app.current_company_id()));

create policy companies_update on public.companies
  for update to authenticated
  using (id = (select app.current_company_id()) and (select app.has_perm('settings', 'edit')))
  with check (id = (select app.current_company_id()) and (select app.has_perm('settings', 'edit')));

-- ---------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------
alter table public.users enable row level security;
select app.drop_policies('users');

create policy users_select on public.users
  for select to authenticated
  using (company_id = (select app.current_company_id()));

create policy users_insert on public.users
  for insert to authenticated
  with check (company_id = (select app.current_company_id()) and (select app.has_perm('users', 'add')));

-- Own row is updatable too (last_login_at / avatar); app.tg_users_guard
-- blocks role/company/employee/email/is_active changes on self-updates.
create policy users_update on public.users
  for update to authenticated
  using (
    company_id = (select app.current_company_id())
    and ((select app.has_perm('users', 'edit')) or id = (select auth.uid()))
  )
  with check (
    company_id = (select app.current_company_id())
    and ((select app.has_perm('users', 'edit')) or id = (select auth.uid()))
  );

create policy users_delete on public.users
  for delete to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.has_perm('users', 'delete'))
    and id <> (select auth.uid())
  );

-- ---------------------------------------------------------------------
-- payroll (run header)
-- Approved/paid runs are visible to every member (needed for payslips).
-- ---------------------------------------------------------------------
alter table public.payroll enable row level security;
select app.drop_policies('payroll');

create policy payroll_select on public.payroll
  for select to authenticated
  using (
    company_id = (select app.current_company_id())
    and ((select app.has_perm('payroll', 'view')) or status in ('approved', 'paid'))
  );

create policy payroll_insert on public.payroll
  for insert to authenticated
  with check (company_id = (select app.current_company_id()) and (select app.has_perm('payroll', 'add')));

create policy payroll_update on public.payroll
  for update to authenticated
  using (company_id = (select app.current_company_id()) and (select app.has_perm('payroll', 'edit')))
  with check (company_id = (select app.current_company_id()) and (select app.has_perm('payroll', 'edit')));

create policy payroll_delete on public.payroll
  for delete to authenticated
  using (company_id = (select app.current_company_id()) and (select app.has_perm('payroll', 'delete')));

-- ---------------------------------------------------------------------
-- notifications: private inbox per user
-- ---------------------------------------------------------------------
alter table public.notifications enable row level security;
select app.drop_policies('notifications');

create policy notifications_select on public.notifications
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy notifications_insert on public.notifications
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and app.user_in_company(user_id)
  );

create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy notifications_delete on public.notifications
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- audit_logs: append-only
-- Payroll-sensitive entities (salary, bank/statutory, payslips, payroll)
-- additionally require payroll.view unless the log is about yourself.
-- ---------------------------------------------------------------------
alter table public.audit_logs enable row level security;
select app.drop_policies('audit_logs');

create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using (
    company_id = (select app.current_company_id())
    and (
         (select app.has_perm('audit', 'view'))
      or (employee_id is not null and employee_id = (select app.current_employee_id()))
      or (
            employee_id is not null
        and (select app.has_perm('employees', 'view'))
        and app.can_access_employee(employee_id)
        and (
              entity not in ('employee_financials', 'salary_structures', 'payslips', 'payroll')
           or (select app.has_perm('payroll', 'view'))
        )
      )
    )
  );

create policy audit_logs_insert on public.audit_logs
  for insert to authenticated
  with check (
    company_id = (select app.current_company_id())
    and user_id = (select auth.uid())
  );

-- ---------------------------------------------------------------------
-- Safety net: every public table must have RLS enabled.
-- ---------------------------------------------------------------------
do $$
declare
  t record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  loop
    raise exception 'RLS is not enabled on public.%', t.relname;
  end loop;
end;
$$;

-- DDL helpers are for migrations only.
revoke execute on function app.drop_policies(text) from public, authenticated, anon;
revoke execute on function app.apply_employee_policies(text, text, boolean, boolean, boolean, boolean, text) from public, authenticated, anon;
revoke execute on function app.apply_master_policies(text, text) from public, authenticated, anon;
