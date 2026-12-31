begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;
select plan(10);

-- Synthetic seed identities only. Include populated but unclaimed contact
-- fields so that the masking test cannot pass simply because the data is null.
update public.staff_profiles
set phone_number = '555-0100', email = 'claimed@example.invalid', preferred_contact_method = 'email'
where id = md5('local-staff-2')::uuid;
insert into public.staff_profiles (
  id, department_id, display_name, first_name, last_name, username, username_normalized,
  employment_type, home_assignment, directory_shift, assigned_role, is_active,
  phone_number, email, preferred_contact_method
) values (
  md5('directory-test-unclaimed')::uuid, '30000000-0000-0000-0000-000000000002',
  'Test Directory Inactive', 'Test', 'Inactive', 'testdirectoryinactive', 'testdirectoryinactive',
  'full_time', 'day_shift', 'day', 'staff', false,
  '555-0101', 'unclaimed@example.invalid', 'phone'
);

select ok(not has_table_privilege('anon', 'public.employee_staff_directory', 'SELECT'),
  'anonymous callers have no access');
select ok(has_table_privilege('authenticated', 'public.employee_staff_directory', 'SELECT')
  and not has_table_privilege('authenticated', 'public.employee_staff_directory', 'INSERT, UPDATE, DELETE'),
  'the directory projection is read-only for authenticated users');
select ok((select 'security_invoker=true' = any(reloptions) from pg_class
  where oid = 'public.employee_staff_directory'::regclass),
  'the view applies underlying staff policies as the caller');

set local role authenticated;
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}';
select ok(exists (
  select 1 from public.employee_staff_directory where id=md5('local-staff-2')::uuid and is_active
    and account_claimed_at is not null and phone_number = '555-0100'
    and email = 'claimed@example.invalid' and preferred_contact_method = 'email'
), 'claimed active profiles keep their authorized contact fields');
select ok(exists (
  select 1 from public.employee_staff_directory where id=md5('directory-test-unclaimed')::uuid
    and not is_active and account_claimed_at is null
    and phone_number is null and email is null and preferred_contact_method is null
), 'inactive profiles remain filterable and unclaimed contact fields are masked');
select set_eq('select id from public.employee_staff_directory', 'select id from public.staff_profiles',
  'directory rows match exactly what this employee may read');
select is((select count(*) from public.employee_staff_directory
  where department_id = '30000000-0000-0000-0000-000000000003'), 0::bigint,
  'unfiltered projection cannot expose a second department');

set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000003","role":"authenticated"}';
select ok(exists (select 1 from public.employee_staff_directory
  where id = '60000000-0000-0000-0000-000000000001'),
  'a second department can load its own directory');
select is((select count(*) from public.employee_staff_directory
  where department_id = '30000000-0000-0000-0000-000000000002'), 0::bigint,
  'membership in the second department does not expose the first');
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000999","role":"authenticated"}';
select is((select count(*) from public.employee_staff_directory), 0::bigint,
  'a valid authenticated role without any membership returns no profiles');

select * from finish();
rollback;
