begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;

create function pg_temp.post_alert() returns void language sql as $$
  insert into public.shift_shortages(id,department_id,schedule_version_id,shift_date,shift_type,shift_start,shift_end,severity,status,created_by)
  values (md5('mobile-only-test')::uuid,'30000000-0000-0000-0000-000000000002',
    '70000000-0000-0000-0000-000000000001','2027-01-19','day_shift','06:30','19:00','short','active',public.current_profile_id())
$$;

select plan(8);
set local role authenticated;
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';
select throws_ok('select pg_temp.post_alert()', '42501', null, 'admin cannot post a live alert');
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok('select pg_temp.post_alert()', '42501', null, 'staff cannot post a live alert');
reset role;
update public.department_memberships set role='lead' where profile_id='40000000-0000-0000-0000-000000000002'
  and department_id='30000000-0000-0000-0000-000000000002';
set local role authenticated;
select lives_ok('select pg_temp.post_alert()', 'lead can post a live alert');
reset role;
update public.department_memberships set role='staff' where profile_id='40000000-0000-0000-0000-000000000002'
  and department_id='30000000-0000-0000-0000-000000000002';
set local role authenticated;
select is((select count(*) from public.shift_shortages where id=md5('mobile-only-test')::uuid),1::bigint,'staff can read posted alerts');
select throws_ok($$insert into public.coverage_offers(department_id,shift_shortage_id,offered_by_staff_profile_id,status)
  values ('30000000-0000-0000-0000-000000000002',md5('mobile-only-test')::uuid,md5('local-staff-2')::uuid,'offered')$$,
  '42501',null,'staff cannot respond to an alert');
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select count(*) from public.shift_shortages where id=md5('mobile-only-test')::uuid),1::bigint,'admin can read posted alerts');
select is_empty($$update public.shift_shortages set status='resolved' where id=md5('mobile-only-test')::uuid returning id$$,'admin cannot resolve a live alert');
select is_empty($$delete from public.shift_shortages where id=md5('mobile-only-test')::uuid returning id$$,'admin cannot delete a live alert');
select * from finish();
rollback;
