-- =====================================================================
-- KLM HRMS — 0005 storage buckets & policies
--
-- Object path convention (both buckets):
--   {company_id}/{employee_id}/{uuid}-{filename}
-- Optional module sub-folder for attachments that non-document roles
-- must be able to read:
--   {company_id}/{employee_id}/expenses/{uuid}-{filename}   (receipts)
--   {company_id}/{employee_id}/leave/{uuid}-{filename}      (leave proof)
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatars',   'avatars',   true,  5242880,  array['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  ('documents', 'documents', false, 10485760, null)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- documents bucket rule. p_action: view | add | delete
create or replace function app.document_object_allowed(p_name text, p_action text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parts  text[] := string_to_array(p_name, '/');
  v_emp    text;
  v_kind   text;
  v_emp_id uuid;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3 then
    return false; -- must be {company}/{employee}/{file}
  end if;
  if v_parts[1] is distinct from app.current_company_id()::text then
    return false;
  end if;

  v_emp := v_parts[2];
  if v_emp = app.current_employee_id()::text then
    return true; -- own folder
  end if;

  if app.has_perm('documents', p_action) then
    return true;
  end if;

  -- Module attachments: approvers of expenses / leave may read them.
  v_kind := case when array_length(v_parts, 1) >= 4 then v_parts[3] end;
  if p_action = 'view' and v_kind in ('expenses', 'leave') and app.has_perm(v_kind, 'view') then
    begin
      v_emp_id := v_emp::uuid;
    exception when others then
      return false;
    end;
    return app.can_access_employee(v_emp_id);
  end if;

  return false;
end;
$$;

-- avatars bucket write rule
create or replace function app.avatar_object_allowed(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
begin
  if coalesce(array_length(v_parts, 1), 0) < 2 then
    return false;
  end if;
  if v_parts[1] is distinct from app.current_company_id()::text then
    return false;
  end if;
  return app.has_perm('employees', 'edit')
      or app.has_perm('employees', 'add')
      or (array_length(v_parts, 1) >= 3 and v_parts[2] = app.current_employee_id()::text);
end;
$$;

grant execute on function app.document_object_allowed(text, text) to authenticated, service_role;
grant execute on function app.avatar_object_allowed(text) to authenticated, service_role;

drop policy if exists hrms_documents_select on storage.objects;
drop policy if exists hrms_documents_insert on storage.objects;
drop policy if exists hrms_documents_update on storage.objects;
drop policy if exists hrms_documents_delete on storage.objects;
drop policy if exists hrms_avatars_select   on storage.objects;
drop policy if exists hrms_avatars_insert   on storage.objects;
drop policy if exists hrms_avatars_update   on storage.objects;
drop policy if exists hrms_avatars_delete   on storage.objects;

-- documents (private)
create policy hrms_documents_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_company_id())::text
    and app.document_object_allowed(name, 'view')
  );

create policy hrms_documents_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_company_id())::text
    and app.document_object_allowed(name, 'add')
  );

create policy hrms_documents_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_company_id())::text
    and app.document_object_allowed(name, 'add')
  )
  with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_company_id())::text
    and app.document_object_allowed(name, 'add')
  );

create policy hrms_documents_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_company_id())::text
    and app.document_object_allowed(name, 'delete')
  );

-- avatars (public read)
create policy hrms_avatars_select on storage.objects
  for select
  using (bucket_id = 'avatars');

create policy hrms_avatars_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and app.avatar_object_allowed(name));

create policy hrms_avatars_update on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and app.avatar_object_allowed(name))
  with check (bucket_id = 'avatars' and app.avatar_object_allowed(name));

create policy hrms_avatars_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and app.avatar_object_allowed(name));
