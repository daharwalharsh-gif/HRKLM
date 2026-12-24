-- =====================================================================
-- KLM HRMS — 0002 helper functions & RPCs
-- All app.* helpers are SECURITY DEFINER so they can read users / roles /
-- permissions / employees without being filtered by RLS themselves.
-- (app.current_company_id / app.current_employee_id live in 0001 because
--  column defaults need them.)
-- =====================================================================

create or replace function app.current_role_scope()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.scope
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = auth.uid();
$$;

create or replace function app.current_department_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select e.department_id
  from public.users u
  join public.employees e on e.id = u.employee_id
  where u.id = auth.uid();
$$;

-- Does the caller's role grant p_action on p_module? False for inactive users.
create or replace function app.has_perm(p_module text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case p_action
             when 'view'    then p.can_view
             when 'add'     then p.can_add
             when 'edit'    then p.can_edit
             when 'delete'  then p.can_delete
             when 'approve' then p.can_approve
             when 'export'  then p.can_export
             else false
           end
    from public.users u
    join public.permissions p on p.role_id = u.role_id and p.module = p_module
    where u.id = auth.uid()
      and u.is_active
  ), false);
$$;

-- Caller is the direct reporting manager of p_employee_id.
create or replace function app.is_manager_of(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.employees e
    where e.id = p_employee_id
      and e.reporting_manager_id is not null
      and e.reporting_manager_id = app.current_employee_id()
      and e.company_id = app.current_company_id()
  );
$$;

-- Employee exists and belongs to the caller's company.
create or replace function app.employee_in_company(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.employees e
    where e.id = p_employee_id and e.company_id = app.current_company_id()
  );
$$;

-- User exists and belongs to the caller's company.
create or replace function app.user_in_company(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.users u
    where u.id = p_user_id and u.company_id = app.current_company_id()
  );
$$;

-- Scope check: may the caller's role reach this employee at all?
--   self / direct report always; company scope = everyone in company;
--   department scope = same department as the caller's employee record.
create or replace function app.can_access_employee(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.employees e
    where e.id = p_employee_id
      and e.company_id = app.current_company_id()
      and (
            e.id = app.current_employee_id()
         or (e.reporting_manager_id is not null and e.reporting_manager_id = app.current_employee_id())
         or app.current_role_scope() = 'company'
         or (app.current_role_scope() = 'department'
             and e.department_id is not null
             and e.department_id = app.current_department_id())
      )
  );
$$;

-- Matrix helper used by bootstrap: matrix is "all" or {module: "all" | [actions]}
create or replace function app.matrix_allows(p_matrix jsonb, p_module text, p_action text)
returns boolean
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_matrix) = 'string' and (p_matrix #>> '{}') = 'all' then true
    when jsonb_typeof(p_matrix -> p_module) = 'string' and (p_matrix ->> p_module) = 'all' then true
    when jsonb_typeof(p_matrix -> p_module) = 'array' then (p_matrix -> p_module) ? p_action
    else false
  end;
$$;

-- Mask statutory / bank identifiers inside audit JSON: keep last 4 chars.
create or replace function app.mask_sensitive(p jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  k text;
begin
  if p is null then
    return null;
  end if;
  foreach k in array array['aadhaar_number','pan_number','bank_account_number','uan_number','esic_number','pf_number'] loop
    if p ? k and jsonb_typeof(p -> k) = 'string' then
      p := jsonb_set(p, array[k], to_jsonb('XXXX' || right(p ->> k, 4)));
    end if;
  end loop;
  return p;
end;
$$;

-- =====================================================================
-- Public RPCs
-- =====================================================================

-- Lightweight, non-sensitive directory of the caller's company. Lets every
-- user (including plain employees) resolve names/photos for managers,
-- assignees, approvers etc. without exposing the full employee record.
create or replace function public.employee_directory()
returns table (
  id                   uuid,
  employee_code        text,
  full_name            text,
  photo_url            text,
  department_id        uuid,
  designation_id       uuid,
  branch_id            uuid,
  reporting_manager_id uuid,
  shift_id             uuid,
  status               text,
  user_id              uuid,
  gender               text,
  date_of_joining      date,
  birth_day            text,
  work_email           text
)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.employee_code, e.full_name, e.photo_url, e.department_id, e.designation_id, e.branch_id,
         e.reporting_manager_id, e.shift_id, e.status, e.user_id, e.gender, e.date_of_joining,
         to_char(e.date_of_birth, 'MM-DD'), e.work_email
  from public.employees e
  where e.company_id = app.current_company_id()
  order by e.full_name;
$$;

-- Self-service profile update: only whitelisted personal fields of the
-- caller's own employee record. Any other keys in p_patch are ignored.
create or replace function public.update_my_profile(p_patch jsonb)
returns setof public.employees
language plpgsql
security definer
set search_path = public
as $$
declare
  v_emp uuid := app.current_employee_id();
begin
  if v_emp is null then
    raise exception 'No employee profile is linked to this login' using errcode = '42501';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Patch must be a JSON object' using errcode = '22023';
  end if;

  return query
  update public.employees e set
    mobile                     = case when p_patch ? 'mobile' then nullif(p_patch ->> 'mobile', '') else e.mobile end,
    personal_email             = case when p_patch ? 'personal_email' then nullif(p_patch ->> 'personal_email', '') else e.personal_email end,
    current_address            = case when p_patch ? 'current_address' then nullif(p_patch ->> 'current_address', '') else e.current_address end,
    permanent_address          = case when p_patch ? 'permanent_address' then nullif(p_patch ->> 'permanent_address', '') else e.permanent_address end,
    emergency_contact_name     = case when p_patch ? 'emergency_contact_name' then nullif(p_patch ->> 'emergency_contact_name', '') else e.emergency_contact_name end,
    emergency_contact_phone    = case when p_patch ? 'emergency_contact_phone' then nullif(p_patch ->> 'emergency_contact_phone', '') else e.emergency_contact_phone end,
    emergency_contact_relation = case when p_patch ? 'emergency_contact_relation' then nullif(p_patch ->> 'emergency_contact_relation', '') else e.emergency_contact_relation end,
    blood_group                = case when p_patch ? 'blood_group' then nullif(p_patch ->> 'blood_group', '') else e.blood_group end,
    marital_status             = case when p_patch ? 'marital_status' then nullif(p_patch ->> 'marital_status', '') else e.marital_status end,
    photo_url                  = case when p_patch ? 'photo_url' then nullif(p_patch ->> 'photo_url', '') else e.photo_url end,
    skills                     = case
                                   when p_patch ? 'skills' then
                                     case when jsonb_typeof(p_patch -> 'skills') = 'array'
                                          then array(select jsonb_array_elements_text(p_patch -> 'skills'))
                                          else null end
                                   else e.skills
                                 end,
    qualifications             = case when p_patch ? 'qualifications' then nullif(p_patch ->> 'qualifications', '') else e.qualifications end
  where e.id = v_emp
  returning e.*;
end;
$$;

-- First-run bootstrap: called once by a freshly signed-up user. Creates the
-- company with all system roles + permission matrix, workflows, default
-- leave types, salary components, a head-office branch and the caller's
-- Super Admin users row. Returns the new company id.
create or replace function public.bootstrap_company(p_company_name text, p_full_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_email    text;
  v_company  uuid;
  v_role     uuid;
  v_super    uuid;
  r          record;
  v_modules  text[] := array[
    'dashboard','employees','attendance','leave','shifts','payroll','performance','tasks','documents',
    'expenses','assets','helpdesk','exit','reports','workflows','users','settings','audit'];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.users where id = v_uid) then
    raise exception 'This account already belongs to a company' using errcode = '23505';
  end if;
  if coalesce(btrim(p_company_name), '') = '' then
    raise exception 'Company name is required' using errcode = '22023';
  end if;

  select email into v_email from auth.users where id = v_uid;

  -- Keep the audit trail readable: one summary row instead of ~200 inserts.
  perform set_config('app.skip_audit', 'on', true);

  insert into public.companies (name) values (btrim(p_company_name)) returning id into v_company;

  -- System roles (mirror ROLE_TEMPLATES in src/lib/constants.ts)
  for r in
    select * from (values
      ('super_admin', 'Super Admin', 'Unrestricted access to every module and setting.', 'company', '"all"'::jsonb),
      ('company_admin', 'Company Admin', 'Full administration of the company.', 'company', '"all"'::jsonb),
      ('hr_admin', 'HR Admin', 'Owns the employee lifecycle, onboarding, payroll inputs and HR policies.', 'company',
        '{"dashboard":"all","employees":"all","attendance":"all","leave":"all","shifts":"all","payroll":"all","performance":"all",
          "tasks":"all","documents":"all","expenses":"all","assets":"all","helpdesk":"all","exit":"all","reports":"all",
          "workflows":"all","users":"all","settings":"all","audit":["view","export"]}'::jsonb),
      ('hr_executive', 'HR Executive', 'Day-to-day HR operations without salary access.', 'company',
        '{"dashboard":["view"],"employees":["view","add","edit","export"],"attendance":["view","add","edit","export"],
          "leave":["view","add","edit","approve","export"],"shifts":["view","add","edit"],"performance":["view","add","edit"],
          "tasks":["view","add","edit"],"documents":["view","add","edit","export"],"expenses":["view"],"assets":["view","add","edit"],
          "helpdesk":["view","add","edit","approve"],"exit":["view","add","edit"],"reports":["view","export"]}'::jsonb),
      ('payroll_manager', 'Payroll Manager', 'Runs payroll, manages salary structures and statutory deductions.', 'company',
        '{"dashboard":["view"],"employees":["view","export"],"attendance":["view","edit","approve","export"],"leave":["view"],
          "payroll":"all","expenses":["view","approve","export"],"exit":["view","edit","approve"],"reports":["view","export"],
          "documents":["view"]}'::jsonb),
      ('finance_executive', 'Finance Executive', 'Expense reimbursements, finance clearance and payroll payouts.', 'company',
        '{"dashboard":["view"],"employees":["view"],"payroll":["view","export"],"expenses":"all","assets":["view","export"],
          "exit":["view","edit","approve"],"reports":["view","export"]}'::jsonb),
      ('department_manager', 'Department Manager', 'Manages employees of their department: approvals, tasks, reviews.', 'department',
        '{"dashboard":["view"],"employees":["view"],"attendance":["view","approve"],"leave":["view","approve"],
          "performance":["view","add","edit","approve"],"tasks":"all","expenses":["view","approve"],"exit":["view","approve"],
          "documents":["view"],"reports":["view"],"assets":["view"]}'::jsonb),
      ('team_leader', 'Team Leader', 'Leads direct reports: first-level approvals and task assignment.', 'team',
        '{"dashboard":["view"],"employees":["view"],"attendance":["view"],"leave":["view","approve"],
          "performance":["view","add","edit"],"tasks":["view","add","edit"],"expenses":["view","approve"]}'::jsonb),
      ('employee', 'Employee', 'Self-service portal: profile, attendance, leave, payslips, tasks, expenses and tickets.', 'self',
        '{}'::jsonb)
    ) as t(key, name, description, scope, matrix)
  loop
    insert into public.roles (company_id, key, name, description, scope, is_system)
    values (v_company, r.key, r.name, r.description, r.scope, true)
    returning id into v_role;

    if r.key = 'super_admin' then
      v_super := v_role;
    end if;

    insert into public.permissions (company_id, role_id, module, can_view, can_add, can_edit, can_delete, can_approve, can_export)
    select v_company, v_role, m.module,
           app.matrix_allows(r.matrix, m.module, 'view'),
           app.matrix_allows(r.matrix, m.module, 'add'),
           app.matrix_allows(r.matrix, m.module, 'edit'),
           app.matrix_allows(r.matrix, m.module, 'delete'),
           app.matrix_allows(r.matrix, m.module, 'approve'),
           app.matrix_allows(r.matrix, m.module, 'export')
    from unnest(v_modules) as m(module);
  end loop;

  -- Workflows (mirror WORKFLOW_DEFINITIONS)
  insert into public.workflows (company_id, key, name, description, steps, settings, is_active) values
    (v_company, 'employee_creation', 'Employee Creation',
     'Direct onboarding: HR adds the employee and the system wires them into every module.',
     '["HR Admin","Add Employee","Enter Details","Upload Documents","Save Employee","Generate Employee ID","Create Profile","Assign Login","Employee Activated"]'::jsonb,
     '{"auto_create_login":true,"init_leave_balances":true,"notify_manager":true,"notify_hr":true,"default_password":"Welcome@123"}'::jsonb, true),
    (v_company, 'attendance', 'Attendance',
     'Web check-in/out feeds working hours, monthly summaries and payroll.',
     '["Employee Login","Check In","Check Out","Working Hours Calculation","Attendance Record","Monthly Summary","Payroll Integration"]'::jsonb,
     '{"allow_web_checkin":true,"mark_late":true,"auto_half_day":true}'::jsonb, true),
    (v_company, 'leave', 'Leave',
     'Two-level approval with automatic balance and attendance updates.',
     '["Employee","Apply Leave","Manager Approval","HR Notification","Leave Balance Update","Attendance Calendar Update"]'::jsonb,
     '{"require_manager_approval":true,"require_hr_approval":true,"notify_hr":true,"update_attendance":true}'::jsonb, true),
    (v_company, 'payroll', 'Payroll',
     'Locked attendance drives payable days, earnings, deductions and payslips.',
     '["Attendance Lock","Fetch Employee Salary","Calculate Payable Days","Calculate Allowances","Calculate Deductions","Payroll Approval","Generate Payslip"]'::jsonb,
     '{"require_attendance_lock":true,"include_reimbursements":true,"notify_employees":true}'::jsonb, true),
    (v_company, 'exit', 'Exit',
     'Resignation to deactivation with clearances and full & final settlement.',
     '["Resignation","Manager Approval","HR Approval","Notice Period","Handover","Asset Clearance","Finance Clearance","Full & Final Settlement","Employee Deactivation"]'::jsonb,
     '{"require_manager_approval":true,"default_notice_days":30,"auto_deactivate_login":true}'::jsonb, true);

  -- Default leave types (mirror DEFAULT_LEAVE_TYPES)
  insert into public.leave_types (company_id, name, code, annual_quota, is_paid, carry_forward, max_carry_forward, applicable_gender, color) values
    (v_company, 'Casual Leave',      'CL',  7,   true,  false, 0,  'all',    '#2563eb'),
    (v_company, 'Sick Leave',        'SL',  7,   true,  false, 0,  'all',    '#16a34a'),
    (v_company, 'Earned Leave',      'EL',  15,  true,  true,  30, 'all',    '#7c3aed'),
    (v_company, 'Maternity Leave',   'ML',  182, true,  false, 0,  'female', '#db2777'),
    (v_company, 'Leave Without Pay', 'LWP', 0,   false, false, 0,  'all',    '#64748b');

  -- Default salary components (mirror DEFAULT_SALARY_COMPONENTS)
  insert into public.salary_components (company_id, name, code, type, calculation, value, is_statutory, is_system, taxable) values
    (v_company, 'Basic + VDA',               'BASIC',   'earning',   'fixed',            0,    false, true, true),
    (v_company, 'House Rent Allowance',      'HRA',     'earning',   'fixed',            0,    false, true, true),
    (v_company, 'Conveyance Allowance',      'CONV',    'earning',   'fixed',            0,    false, true, true),
    (v_company, 'Special Allowance',         'SPECIAL', 'earning',   'fixed',            0,    false, true, true),
    (v_company, 'Other Allowances',          'OTHER',   'earning',   'fixed',            0,    false, true, true),
    (v_company, 'Provident Fund (Employee)', 'PF',      'deduction', 'percent_of_basic', 12,   true,  true, false),
    (v_company, 'ESI (Employee)',            'ESI',     'deduction', 'percent_of_gross', 0.75, true,  true, false),
    (v_company, 'Professional Tax',          'PT',      'deduction', 'fixed',            200,  true,  true, false),
    (v_company, 'TDS',                       'TDS',     'deduction', 'fixed',            0,    true,  true, false);

  insert into public.branches (company_id, name, code, is_head_office, is_active)
  values (v_company, 'Head Office', 'HO', true, true);

  insert into public.users (id, company_id, email, full_name, role_id, is_active)
  values (v_uid, v_company, coalesce(v_email, ''), coalesce(nullif(btrim(p_full_name), ''), coalesce(v_email, 'Administrator')), v_super, true);

  perform set_config('app.skip_audit', 'off', true);

  insert into public.audit_logs (company_id, user_id, actor_name, action, entity, entity_id, summary)
  values (v_company, v_uid, coalesce(nullif(btrim(p_full_name), ''), v_email), 'create', 'companies', v_company,
          'Company created with default roles, permissions, workflows, leave types and salary components');

  return v_company;
end;
$$;

-- =====================================================================
-- Grants
-- =====================================================================
grant usage on schema app to authenticated, anon, service_role;
grant execute on all functions in schema app to authenticated, service_role;

revoke execute on function public.employee_directory() from public, anon;
revoke execute on function public.update_my_profile(jsonb) from public, anon;
revoke execute on function public.bootstrap_company(text, text) from public, anon;
grant execute on function public.employee_directory() to authenticated, service_role;
grant execute on function public.update_my_profile(jsonb) to authenticated, service_role;
grant execute on function public.bootstrap_company(text, text) to authenticated, service_role;
