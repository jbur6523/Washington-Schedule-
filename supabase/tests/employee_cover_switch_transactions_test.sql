begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;

-- Seed IDs from supabase/seed.sql. The trigger simulates a failure after
-- the manual addition and the first half of a Both post have already run.
create function pg_temp.reject_second_request() returns trigger language plpgsql as $$
begin
  if new.request_type = 'switch_requested' and new.note = 'force failure' then
    raise exception 'second insert failed';
  end if;
  return new;
end;
$$;
create trigger cover_switch_test_failure before insert on public.shift_requests
  for each row execute function pg_temp.reject_second_request();

create function pg_temp.post_both(intent uuid, note text default 'test both', revisions jsonb default '{}') returns uuid[]
language sql as $$
  select public.post_shift_requests(
    '30000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000001',
    array['coverage_requested','switch_requested'], null, null,
    '2027-01-17', 'night_shift', '18:30', '07:00', note, intent, revisions
  );
$$;

create function pg_temp.offer(request_id uuid, kind text, intent uuid, switch_day date default null)
returns jsonb language sql as $$
  select public.submit_shift_offer(request_id, (select updated_at from public.shift_requests where id = request_id),
    kind, null, null, switch_day,
    case when switch_day is not null then 'day_shift' end,
    case when switch_day is not null then time '06:30' end,
    case when switch_day is not null then time '19:00' end, null, intent);
$$;

select plan(46);
select ok(not has_function_privilege('anon',
  'public.post_shift_requests(uuid,uuid,text[],uuid,uuid,date,text,time,time,text,uuid,jsonb)','EXECUTE')
  and not has_function_privilege('anon',
  'public.submit_shift_offer(uuid,timestamptz,text,uuid,uuid,date,text,time,time,text,uuid)','EXECUTE')
  and not has_function_privilege('anon','public.cancel_shift_request(uuid,timestamptz)','EXECUTE')
  and not has_function_privilege('anon','public.respond_to_shift_request_offer(uuid,text)','EXECUTE'),
  'anonymous callers cannot execute employee mutations');
select ok(not has_table_privilege('authenticated', 'employee_cover.receipts','SELECT')
  and not has_function_privilege('authenticated','employee_cover.actor(uuid)','EXECUTE'),
  'helpers and idempotency receipts remain private');

set local role authenticated;
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$select pg_temp.post_both(gen_random_uuid(), 'force failure')$$,
  'P0001', 'second insert failed', 'an interrupted Both operation fails');
select is((select count(*) from public.user_schedule_overrides where note = 'force failure'), 0::bigint,
  'failed manual post leaves no new shift');
select is((select count(*) from public.shift_requests where note = 'force failure'), 0::bigint,
  'failed Both post leaves no partial request');
select throws_ok($$select public.post_shift_requests(
  '30000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000002',
  array['coverage_requested'],md5('target-entry-2')::uuid,null,null,null,null,null,null,gen_random_uuid())$$,
  'P0001','Schedule has changed','stale versions fail closed');
select throws_ok($$select public.post_shift_requests(
  '30000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000001',
  array['switch_requested'],md5('target-entry-1')::uuid,null,null,null,null,null,null,gen_random_uuid())$$,
  '42501','Shift is no longer available','an employee cannot post another person''s shift');
select throws_ok($$select public.post_shift_requests(
  '30000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000001',
  array['switch_requested'],null,'90000000-0000-0000-0000-000000000001',null,null,null,null,null,gen_random_uuid())$$,
  '42501','Shift is no longer available','availability cannot be used as an assigned shift');
create temp table scenario as select pg_temp.post_both(md5('post')::uuid) as ids;
select is((select cardinality(ids) from scenario), 2, 'Both creates two request types');
select is(pg_temp.post_both(md5('post')::uuid), (select ids from scenario), 'same retry key returns original IDs');
select is(pg_temp.post_both(gen_random_uuid()), (select ids from scenario), 'independent duplicate reuses both active requests');
select is((select count(*) from public.user_schedule_overrides where note = 'test both'), 1::bigint,
  'one manual shift backs both request types');
select throws_ok($$select pg_temp.post_both(md5('post')::uuid, 'changed payload')$$,
  '22023','Retry key was already used','one intent cannot be used for a different operation');
select throws_ok($$select pg_temp.offer(ids[1], 'coverage', gen_random_uuid()) from scenario$$,
  '42501','Offer is not permitted','own offers are forbidden');

set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$select pg_temp.offer(ids[1], 'coverage', gen_random_uuid()) from scenario$$,
  '42501','Active staff membership required','cross-department offers are forbidden');

set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';
select throws_ok($$select public.cancel_shift_request(ids[1], now()) from scenario$$,
  '42501','Request is no longer cancellable','even another privileged user cannot act as the owner here');
select throws_ok($$select public.submit_shift_offer(ids[1],now() - interval '1 second','coverage',
    null,null,null,null,null,null,null,gen_random_uuid()) from scenario$$,
  'P0001','Request has changed','a stale request revision cannot take an offer');
select throws_ok($$select pg_temp.offer(ids[2], 'coverage', gen_random_uuid()) from scenario$$,
  '22023','Offer type does not match the request','coverage cannot be offered for a switch-only request');
select throws_ok($$select pg_temp.offer(ids[2], 'switch', gen_random_uuid(), '2027-01-24') from scenario$$,
  '22023','Switch must be in the same Sunday to Saturday week','next Sunday is outside the week');
select throws_ok($$select public.submit_shift_offer(ids[2],now(),'switch',
    md5('target-entry-2')::uuid,null,null,null,null,null,null,gen_random_uuid()) from scenario$$,
  '42501','Shift is no longer available','switch cannot use another employee''s shift');

create temp table sent as select
  pg_temp.offer(ids[1], 'coverage', md5('offer')::uuid) as coverage,
  pg_temp.offer(ids[2], 'switch', gen_random_uuid(), '2027-01-23') as swap from scenario;
select is((select swap->>'created' from sent), 'true', 'Saturday in the same week is valid');
select is((select pg_temp.offer(ids[1], 'coverage', md5('offer')::uuid) from scenario),
  (select coverage from sent), 'same-key retry returns the same offer for deduplicated notification');
select is((select pg_temp.offer(ids[1], 'coverage', gen_random_uuid())->>'created' from scenario), 'false',
  'duplicate offer under a new intent does not create a second offer');
select throws_ok($$select public.respond_to_shift_request_offer((coverage->>'id')::uuid,'accepted') from sent$$,
  '42501','Offer response is not permitted','the offerer cannot accept their own offer');

set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$select public.cancel_shift_request(ids[1], now() - interval '1 second') from scenario$$,
  '42501','Request is no longer cancellable','stale cancellation rejected');
select is((select public.cancel_shift_request(ids[1], now()) from scenario), (select ids[1] from scenario),
  'owner cancels current active request');
select is((select status::text from public.shift_request_offers, sent where id = (coverage->>'id')::uuid),
  'cancelled', 'cancellation closes pending offers');
select throws_ok($$select pg_temp.post_both(md5('post')::uuid)$$,
  'P0001','Request has changed','an ambiguous retry cannot undo a later cancellation');
select throws_ok($$select pg_temp.post_both(gen_random_uuid())$$,
  'P0001','Request has changed','an old tab with a fresh key cannot undo a cancellation');
select throws_ok($$select pg_temp.post_both(gen_random_uuid(), 'test both',
  jsonb_build_object(ids[1]::text, now() - interval '1 microsecond')) from scenario$$,
  'P0001','Request has changed','even a microsecond mismatch blocks stale reactivation');
select is((select pg_temp.post_both(gen_random_uuid(), 'test both', jsonb_build_object(r.id::text, r.updated_at))
  from public.shift_requests r, scenario where r.id=ids[1]), (select ids from scenario),
  'the observed inactive revision permits deliberate reopening');
select throws_ok($$select public.respond_to_shift_request_offer((coverage->>'id')::uuid,'accepted') from sent$$,
  '42501','Offer is no longer pending','repost cannot revive the old offer');
select is((select public.respond_to_shift_request_offer((swap->>'id')::uuid,'accepted') from sent),
  (select (swap->>'id')::uuid from sent), 'acceptance succeeds for the owner');
select is((select status::text from public.shift_requests, scenario where id=ids[2]),
  'resolved','acceptance resolves only its parent request');
select throws_ok($$select public.cancel_shift_request(ids[2], now()) from scenario$$,
  '42501','Request is no longer cancellable','cancel cannot overwrite a completed acceptance');
select throws_ok($$select pg_temp.post_both(gen_random_uuid())$$,
  'P0001','Request has changed','an old tab with a fresh key cannot undo a resolution');
select is((select status::text from public.shift_requests, scenario where id=ids[2]),
  'resolved','failed repost preserves the accepted decision');

-- Exercise the seeded assignment with another pending offer. Its acceptance
-- must close competing offers, without changing the actual scheduled staff.
create temp table from_assignment as select public.post_shift_requests(
  '30000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000001',
  array['coverage_requested','switch_requested'],md5('target-entry-2')::uuid,
  null,null,null,null,null,null,gen_random_uuid()) as ids;
select is((select ids[1] from from_assignment), 'a0000000-0000-0000-0000-000000000001'::uuid,
  'Both reuses a coverage request while filling in the missing switch');
set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000001","role":"authenticated"}';
create temp table more_offers as select
  pg_temp.offer(ids[1], 'coverage', gen_random_uuid()) as coverage,
  public.submit_shift_offer(ids[2],now(),'switch',md5('target-entry-1')::uuid,
    null,null,null,null,null,null,gen_random_uuid()) as swap from from_assignment;
select is((select swap->>'created' from more_offers), 'true', 'assigned same-week shift is valid');
insert into public.user_schedule_overrides (
  department_id,staff_profile_id,base_schedule_entry_id,override_type,shift_date,shift_type,shift_start,shift_end
) values ('30000000-0000-0000-0000-000000000002',md5('local-staff-1')::uuid,
  md5('target-entry-1')::uuid,'remove_self','2026-08-23','day_shift','05:30','18:00');

set local request.jwt.claims = '{"sub":"20000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$select public.respond_to_shift_request_offer((swap->>'id')::uuid,'accepted') from more_offers$$,
  '42501','Shift is no longer available','removed shift invalidates acceptance even after the offer was submitted');
select is((select public.respond_to_shift_request_offer((swap->>'id')::uuid,'declined') from more_offers),
  (select (swap->>'id')::uuid from more_offers), 'owner may decline an invalidated offer');
select is((select status::text from public.shift_requests, from_assignment where id=ids[2]),
  'active','declining leaves the switch open');
select is((select public.respond_to_shift_request_offer((coverage->>'id')::uuid,'accepted') from more_offers),
  (select (coverage->>'id')::uuid from more_offers), 'one competing offer wins');
select is((select status::text from public.shift_request_offers where id='b0000000-0000-0000-0000-000000000001'),
  'cancelled','acceptance cancels the other pending offer');
select throws_ok($$select public.respond_to_shift_request_offer('b0000000-0000-0000-0000-000000000001','accepted')$$,
  '42501','Offer response is not permitted','other offer cannot resolve an already resolved parent');
select is((select staff_profile_id from public.schedule_entries where id=md5('target-entry-2')::uuid),
  md5('local-staff-2')::uuid,'decisions leave the published roster unchanged');

select * from finish();
rollback;
