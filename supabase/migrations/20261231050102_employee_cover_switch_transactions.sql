-- One transaction per employee action. Existing table permissions and RLS
-- policies remain intact for older clients. The private routines need to lock
-- another employee's request and invalidate sibling offers, operations that
-- ordinary row policies intentionally do not allow as direct updates.
create schema employee_cover;
revoke all on schema employee_cover from public, anon, authenticated;
grant usage on schema employee_cover to authenticated;

-- Remember successful intents across timeouts, including a later cancellation
-- or resolution. Do not store copies of staff notes or contacts in receipts.
create table employee_cover.receipts (
  actor_id uuid not null references public.staff_profiles(id) on delete cascade,
  intent uuid not null,
  fingerprint bytea not null,
  result_ids uuid[] not null,
  created boolean not null,
  primary key (actor_id, intent)
);
alter table employee_cover.receipts enable row level security;
revoke all on employee_cover.receipts from public, anon, authenticated;

create function employee_cover.actor(dept uuid)
returns uuid
language plpgsql set search_path = pg_catalog as $$
declare
  actor_id uuid;
begin
  select s.id into actor_id
  from public.staff_profiles s
  join public.department_memberships m on m.department_id = s.department_id and m.profile_id = s.profile_id
  join public.profiles p on p.id = s.profile_id
  where s.department_id = dept and p.auth_user_id = auth.uid() and s.is_active
    and (s.auth_user_id is null or s.auth_user_id = auth.uid())
  for share of s, m, p;
  if actor_id is null then
    raise exception 'Active staff membership required' using errcode = '42501';
  end if;
  return actor_id;
end;
$$;

create function employee_cover.version_id(dept uuid)
returns uuid
language plpgsql set search_path = pg_catalog as $$
declare
  published uuid;
begin
  select v.id into published
  from public.departments d
  join public.schedule_versions v on v.department_id = d.id and v.id = d.active_schedule_version_id
  where d.id = dept and v.status = 'published'
  for share of d, v;
  if published is null then
    raise exception 'No published schedule' using errcode = 'P0001';
  end if;
  return published;
end;
$$;

-- A switch can use an effective scheduled assignment, an active addition,
-- or all four manual fields. Availability is not an assigned shift.
create function employee_cover.shift_day(
  dept uuid, version_id uuid, staff_id uuid, entry_id uuid, override_id uuid,
  manual_date date default null, manual_type text default null,
  manual_start time default null, manual_end time default null
) returns date
language plpgsql set search_path = pg_catalog as $$
declare
  shift_day date;
begin
  if num_nonnulls(entry_id, override_id, manual_date) <> 1
     or num_nonnulls(manual_date, manual_type, manual_start, manual_end) not in (0, 4) then
    raise exception 'Expected one shift' using errcode = '22023';
  end if;
  if manual_date is not null then
    if not isfinite(manual_date) or manual_type not in
      ('day_shift','night_shift','pft','pulmonary_rehab','rt_aide','flexible') then
      raise exception 'Invalid manual shift' using errcode = '22023';
    end if;
    return manual_date;
  elsif entry_id is not null then
    select e.shift_date into shift_day
    from public.schedule_entries e
    where e.id = entry_id and e.schedule_version_id = version_id and e.department_id = dept
      and e.staff_profile_id = staff_id and e.entry_status = 'scheduled'
      and not exists (
        select 1 from public.user_schedule_overrides o
        where o.base_schedule_entry_id = e.id and o.staff_profile_id = staff_id
          and o.department_id = dept and o.override_type = 'remove_self' and o.is_active
      )
    for share of e;
  else
    select o.shift_date into shift_day
    from public.user_schedule_overrides o
    where o.id = override_id and o.department_id = dept and o.staff_profile_id = staff_id
      and o.override_type = 'add_self' and o.is_active
    for share of o;
  end if;
  if shift_day is null then
    raise exception 'Shift is no longer available' using errcode = '42501';
  end if;
  return shift_day;
end;
$$;

create function employee_cover.post_shift_requests(
  target_department_id uuid, expected_version_id uuid, request_types text[],
  target_entry_id uuid, target_override_id uuid, manual_date date, manual_type text,
  manual_start time, manual_end time, request_note text, retry_key uuid,
  expected_inactive jsonb default '{}'::jsonb
) returns uuid[]
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := employee_cover.actor(target_department_id);
  version_id uuid := employee_cover.version_id(target_department_id);
  signature bytea;
  receipt employee_cover.receipts%rowtype;
  clean_note text := nullif(btrim(request_note), '');
  kind public.shift_request_type;
  target public.shift_requests%rowtype;
  ids uuid[] := '{}';
begin
  if version_id is distinct from expected_version_id then
    raise exception 'Schedule has changed' using errcode = 'P0001';
  end if;
  if retry_key is null or jsonb_typeof(expected_inactive) is distinct from 'object'
     or coalesce(cardinality(request_types), 0) not between 1 and 2
     or char_length(clean_note) > 140 or exists (
       select 1 from unnest(request_types) t
       where t is null or t not in ('coverage_requested','switch_requested','wants_off')
     ) or (cardinality(request_types) = 2 and not request_types @> array['coverage_requested','switch_requested']) then
    raise exception 'Invalid shift request' using errcode = '22023';
  end if;

  -- Serialize posts for this actor, including manual targets not yet in the DB.
  perform pg_advisory_xact_lock(hashtextextended('employee-cover:' || actor::text, 0));
  signature := sha256(convert_to(jsonb_build_array('post', target_department_id, version_id, request_types,
    target_entry_id, target_override_id, manual_date, manual_type, manual_start, manual_end, clean_note,
    expected_inactive)::text, 'UTF8'));
  select * into receipt from employee_cover.receipts where actor_id = actor and intent = retry_key;
  if found then
    if signature <> receipt.fingerprint then
      raise exception 'Retry key was already used' using errcode = '22023';
    end if;
    if (select count(*) from public.shift_requests
        where id = any(receipt.result_ids) and status = 'active'
          and staff_profile_id = actor and department_id = target_department_id)
       <> cardinality(receipt.result_ids) then
      raise exception 'Request has changed' using errcode = 'P0001';
    end if;
    return receipt.result_ids;
  end if;

  if num_nonnulls(manual_date, manual_type, manual_start, manual_end) > 0 then
    perform employee_cover.shift_day(target_department_id, version_id, actor, target_entry_id,
      target_override_id, manual_date, manual_type, manual_start, manual_end);
    -- Reuse an exact effective shift, including the lead hours shown in the UI.
    select e.id into target_entry_id
    from public.schedule_entries e
    where e.department_id = target_department_id and e.schedule_version_id = version_id
      and e.staff_profile_id = actor and e.entry_status = 'scheduled'
      and e.shift_date = manual_date and e.shift_type = manual_type
      and (case when e.is_shift_lead and e.shift_type = 'day_shift' then time '05:30'
                when e.is_shift_lead and e.shift_type = 'night_shift' then time '19:30'
                else e.shift_start end) = manual_start
      and (case when e.is_shift_lead and e.shift_type = 'day_shift' then time '18:00'
                when e.is_shift_lead and e.shift_type = 'night_shift' then time '06:00'
                else e.shift_end end) = manual_end
      and not exists (
        select 1 from public.user_schedule_overrides o
        where o.base_schedule_entry_id = e.id and o.staff_profile_id = actor and o.department_id = target_department_id
          and o.override_type = 'remove_self' and o.is_active
      )
    order by e.id limit 1;

    if target_entry_id is null then
      insert into public.user_schedule_overrides (
        department_id, staff_profile_id, override_type, shift_date, shift_type, shift_start, shift_end, note
      ) values (target_department_id, actor, 'add_self', manual_date, manual_type, manual_start, manual_end, clean_note)
      on conflict (department_id, staff_profile_id, shift_date, shift_type, shift_start, shift_end)
        where is_active and override_type = 'add_self' do nothing
      returning id into target_override_id;
      if not found then
        select o.id into strict target_override_id from public.user_schedule_overrides o
        where o.department_id = target_department_id and o.staff_profile_id = actor
          and o.is_active and o.override_type = 'add_self' and o.shift_date = manual_date
          and o.shift_type = manual_type and o.shift_start = manual_start and o.shift_end = manual_end
        for share of o;
      end if;
    end if;
  end if;

  -- Use the same parent-before-assignment order as offer decisions. A new
  -- remove_self needs a foreign-key KEY SHARE lock on this entry. Wait for
  -- any such insertion, then check effectiveness in a separate statement.
  if target_entry_id is not null then
    perform r.id from public.shift_requests r
    where r.department_id = target_department_id and r.staff_profile_id = actor
      and r.schedule_entry_id = target_entry_id and r.request_type::text = any(request_types)
    order by r.id for update;
    perform e.id from public.schedule_entries e
    where e.department_id = target_department_id and e.schedule_version_id = version_id
      and e.staff_profile_id = actor and e.id = target_entry_id for update;
  end if;
  perform employee_cover.shift_day(target_department_id, version_id, actor, target_entry_id, target_override_id);

  foreach kind in array request_types::public.shift_request_type[] loop
    select r.* into target from public.shift_requests r
    where r.department_id = target_department_id and r.staff_profile_id = actor and r.request_type = kind
      and (r.schedule_entry_id = target_entry_id or r.user_schedule_override_id = target_override_id)
    order by (r.status = 'active') desc, r.updated_at desc, r.id
    limit 1 for update;
    if not found then
      insert into public.shift_requests (
        department_id, staff_profile_id, request_type, schedule_entry_id, user_schedule_override_id, note, created_by
      ) values (target_department_id, actor, kind, target_entry_id, target_override_id, clean_note, public.current_profile_id())
      returning * into target;
    elsif target.status <> 'active' then
      -- A new retry key is not evidence that the poster saw a cancellation
      -- or a resolution in another tab. Require the exact locked revision.
      if jsonb_typeof(expected_inactive -> target.id::text) is distinct from 'string'
         or (expected_inactive ->> target.id::text)::timestamptz is distinct from target.updated_at then
        raise exception 'Request has changed' using errcode = 'P0001';
      end if;
      -- Reopening the parent must never revive previously outstanding offers.
      update public.shift_request_offers set status = 'cancelled'
      where shift_request_id = target.id and department_id = target_department_id and status = 'offered';
      update public.shift_requests
      set status = 'active', note = clean_note, cancelled_at = null, resolved_at = null
      where id = target.id;
    end if;
    ids := array_append(ids, target.id);
  end loop;
  insert into employee_cover.receipts values (actor, retry_key, signature, ids, true);
  return ids;
end;
$$;

create function employee_cover.cancel_shift_request(target_request_id uuid, expected_updated_at timestamptz)
returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  dept uuid;
  actor uuid;
begin
  select department_id into dept from public.shift_requests where id = target_request_id;
  actor := employee_cover.actor(dept);
  update public.shift_requests set status = 'cancelled', cancelled_at = clock_timestamp()
  where id = target_request_id and department_id = dept and staff_profile_id = actor
    and status = 'active' and updated_at = expected_updated_at;
  if not found then
    raise exception 'Request is no longer cancellable' using errcode = '42501';
  end if;
  update public.shift_request_offers set status = 'cancelled'
  where shift_request_id = target_request_id and department_id = dept and status = 'offered';
  return target_request_id;
end;
$$;

-- Invoke both at submission and under the decision locks. The existing UI
-- groups by department calendar date, Sunday through Saturday, not ISO week.
create function employee_cover.check_offer(
  request_row public.shift_requests, offer_row public.shift_request_offers
) returns void
language plpgsql set search_path = pg_catalog as $$
declare
  dept uuid := request_row.department_id;
  version_id uuid := employee_cover.version_id(dept);
  participants integer;
  requested date;
  offered date;
begin
  if request_row.status <> 'active' or offer_row.status <> 'offered'
     or offer_row.department_id is distinct from dept or offer_row.shift_request_id is distinct from request_row.id
     or offer_row.offered_by_staff_profile_id = request_row.staff_profile_id then
    raise exception 'Offer is not permitted' using errcode = '42501';
  end if;
  -- Hold both memberships and account links through the decision. A user
  -- may have become inactive between making the offer and accepting it.
  perform s.id from public.staff_profiles s
  join public.department_memberships m on m.department_id = s.department_id and m.profile_id = s.profile_id
  join public.profiles p on p.id = s.profile_id
  where s.department_id = dept and s.is_active
    and s.id in (request_row.staff_profile_id, offer_row.offered_by_staff_profile_id)
    and (s.auth_user_id is null or s.auth_user_id = p.auth_user_id)
  order by s.id for share of s, m, p;
  get diagnostics participants = row_count;
  if participants <> 2 then
    raise exception 'Offer is not permitted' using errcode = '42501';
  end if;
  -- Lock both base assignments in deterministic order before checking for
  -- removals, even when two different requests refer to opposite shifts.
  perform e.id from public.schedule_entries e
  where e.department_id = dept and e.schedule_version_id = version_id
    and ((e.id = request_row.schedule_entry_id and e.staff_profile_id = request_row.staff_profile_id)
      or (e.id = offer_row.offered_schedule_entry_id and e.staff_profile_id = offer_row.offered_by_staff_profile_id))
  order by e.id for update;
  requested := employee_cover.shift_day(dept, version_id, request_row.staff_profile_id,
    request_row.schedule_entry_id, request_row.user_schedule_override_id);
  if offer_row.offer_type = 'coverage' and request_row.request_type in ('coverage_requested', 'wants_off') then
    if num_nonnulls(offer_row.offered_schedule_entry_id, offer_row.offered_override_id,
      offer_row.offered_date, offer_row.offered_shift_type, offer_row.offered_shift_start, offer_row.offered_shift_end) > 0 then
      raise exception 'Coverage cannot include a switch target' using errcode = '22023';
    end if;
  elsif offer_row.offer_type = 'switch' and request_row.request_type = 'switch_requested' then
    offered := employee_cover.shift_day(dept, version_id, offer_row.offered_by_staff_profile_id,
      offer_row.offered_schedule_entry_id, offer_row.offered_override_id, offer_row.offered_date,
      offer_row.offered_shift_type, offer_row.offered_shift_start, offer_row.offered_shift_end);
    if requested - extract(dow from requested)::int <> offered - extract(dow from offered)::int then
      raise exception 'Switch must be in the same Sunday to Saturday week' using errcode = '22023';
    end if;
  else
    raise exception 'Offer type does not match the request' using errcode = '22023';
  end if;
end;
$$;

create function employee_cover.submit_shift_offer(
  target_request_id uuid, expected_updated_at timestamptz, offer_kind text,
  target_entry_id uuid, target_override_id uuid, manual_date date, manual_type text,
  manual_start time, manual_end time, offer_note text, retry_key uuid
) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid;
  signature bytea;
  receipt employee_cover.receipts%rowtype;
  parent public.shift_requests%rowtype;
  proposed public.shift_request_offers%rowtype;
  existing public.shift_request_offers%rowtype;
  was_created boolean;
begin
  if retry_key is null or char_length(btrim(offer_note)) > 140 then
    raise exception 'Invalid offer' using errcode = '22023';
  end if;
  select * into parent from public.shift_requests where id = target_request_id for update;
  actor := employee_cover.actor(parent.department_id);
  if parent.status <> 'active' or parent.updated_at is distinct from expected_updated_at then
    raise exception 'Request has changed' using errcode = 'P0001';
  end if;
  proposed.department_id := parent.department_id;
  proposed.shift_request_id := target_request_id;
  proposed.offer_type := offer_kind::public.shift_request_offer_type;
  proposed.offered_by_staff_profile_id := actor;
  proposed.offered_schedule_entry_id := target_entry_id;
  proposed.offered_override_id := target_override_id;
  proposed.offered_date := manual_date;
  proposed.offered_shift_type := manual_type;
  proposed.offered_shift_start := manual_start;
  proposed.offered_shift_end := manual_end;
  proposed.note := nullif(btrim(offer_note), '');
  proposed.status := 'offered';
  perform employee_cover.check_offer(parent, proposed);

  signature := sha256(convert_to(jsonb_build_array('offer', proposed, extract(epoch from expected_updated_at))::text, 'UTF8'));
  select * into receipt from employee_cover.receipts where actor_id = actor and intent = retry_key;
  if found then
    if signature <> receipt.fingerprint then
      raise exception 'Retry key was already used' using errcode = '22023';
    end if;
    if not exists (select 1 from public.shift_request_offers
      where id = receipt.result_ids[1] and shift_request_id = parent.id and status = 'offered'
        and department_id = parent.department_id and offered_by_staff_profile_id = actor) then
      raise exception 'Offer is no longer pending' using errcode = 'P0001';
    end if;
    return jsonb_build_object('id', receipt.result_ids[1], 'created', receipt.created);
  end if;

  -- The board offers one action per person and kind on a request.
  select * into existing from public.shift_request_offers
  where shift_request_id = parent.id and department_id = parent.department_id and status = 'offered'
    and offered_by_staff_profile_id = actor and offer_type = proposed.offer_type
  order by id limit 1 for update;
  was_created := not found;
  if was_created then
    insert into public.shift_request_offers (
      department_id, shift_request_id, offer_type, offered_by_staff_profile_id,
      offered_schedule_entry_id, offered_override_id, offered_date, offered_shift_type,
      offered_shift_start, offered_shift_end, note
    ) values (
      parent.department_id, parent.id, proposed.offer_type, actor,
      target_entry_id, target_override_id, manual_date, manual_type,
      manual_start, manual_end, proposed.note
    ) returning id into proposed.id;
  else
    if row(existing.offered_schedule_entry_id, existing.offered_override_id, existing.offered_date,
           existing.offered_shift_type, existing.offered_shift_start, existing.offered_shift_end, existing.note)
       is distinct from row(target_entry_id, target_override_id, manual_date, manual_type, manual_start, manual_end, proposed.note) then
      raise exception 'An offer is already pending' using errcode = '23505';
    end if;
    proposed.id := existing.id;
  end if;
  insert into employee_cover.receipts values (actor, retry_key, signature, array[proposed.id], was_created);
  return jsonb_build_object('id', proposed.id, 'created', was_created);
end;
$$;

create function employee_cover.respond_to_shift_request_offer(target_offer_id uuid, response_status text)
returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  parent public.shift_requests%rowtype;
  candidate public.shift_request_offers%rowtype;
begin
  if response_status is null or response_status not in ('accepted', 'declined') then
    raise exception 'Invalid response' using errcode = '42501';
  end if;
  -- Always lock the parent before any offer. Two simultaneous decisions on
  -- siblings must not each hold an offer while waiting on the other one.
  select r.* into parent from public.shift_requests r
  join public.shift_request_offers o on o.shift_request_id = r.id and o.department_id = r.department_id
  where o.id = target_offer_id
  for update of r;
  if not found or parent.status <> 'active' or parent.staff_profile_id <> employee_cover.actor(parent.department_id) then
    raise exception 'Offer response is not permitted' using errcode = '42501';
  end if;

  select * into candidate from public.shift_request_offers
  where id = target_offer_id and department_id = parent.department_id
    and shift_request_id = parent.id and status = 'offered' for update;
  if not found then
    raise exception 'Offer is no longer pending' using errcode = '42501';
  end if;
  if response_status = 'accepted' then
    perform employee_cover.check_offer(parent, candidate);
  end if;

  update public.shift_request_offers
  set status = response_status::public.coverage_offer_status, responded_at = clock_timestamp()
  where id = target_offer_id;
  if response_status = 'accepted' then
    update public.shift_requests set status = 'resolved', resolved_at = clock_timestamp(), cancelled_at = null
    where id = parent.id;
    update public.shift_request_offers set status = 'cancelled'
    where shift_request_id = parent.id and department_id = parent.department_id
      and status = 'offered' and id <> target_offer_id;
  end if;
  return target_offer_id;
end;
$$;

-- Only the same four fully validated operations are callable. No employee
-- can read receipts directly, impersonate a staff ID or invoke a helper.
revoke all on all functions in schema employee_cover from public, anon, authenticated;

create or replace function public.post_shift_requests(
  target_department_id uuid, expected_version_id uuid, request_types text[],
  target_entry_id uuid, target_override_id uuid, manual_date date, manual_type text,
  manual_start time, manual_end time, request_note text, retry_key uuid,
  expected_inactive jsonb default '{}'::jsonb
) returns uuid[]
language sql security invoker set search_path = pg_catalog as $$
  select employee_cover.post_shift_requests($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);
$$;
revoke all on function public.post_shift_requests(uuid, uuid, text[], uuid, uuid, date, text, time, time, text, uuid, jsonb) from public, anon;
grant execute on function employee_cover.post_shift_requests(uuid, uuid, text[], uuid, uuid, date, text, time, time, text, uuid, jsonb) to authenticated;
grant execute on function public.post_shift_requests(uuid, uuid, text[], uuid, uuid, date, text, time, time, text, uuid, jsonb) to authenticated;

create or replace function public.cancel_shift_request(
  target_request_id uuid, expected_updated_at timestamptz
) returns uuid
language sql security invoker set search_path = pg_catalog as $$
  select employee_cover.cancel_shift_request($1, $2);
$$;
revoke all on function public.cancel_shift_request(uuid, timestamptz) from public, anon;
grant execute on function employee_cover.cancel_shift_request(uuid, timestamptz) to authenticated;
grant execute on function public.cancel_shift_request(uuid, timestamptz) to authenticated;

create or replace function public.submit_shift_offer(
  target_request_id uuid, expected_updated_at timestamptz, offer_kind text,
  target_entry_id uuid, target_override_id uuid, manual_date date, manual_type text,
  manual_start time, manual_end time, offer_note text, retry_key uuid
) returns jsonb
language sql security invoker set search_path = pg_catalog as $$
  select employee_cover.submit_shift_offer($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);
$$;
revoke all on function public.submit_shift_offer(uuid, timestamptz, text, uuid, uuid, date, text, time, time, text, uuid) from public, anon;
grant execute on function employee_cover.submit_shift_offer(uuid, timestamptz, text, uuid, uuid, date, text, time, time, text, uuid) to authenticated;
grant execute on function public.submit_shift_offer(uuid, timestamptz, text, uuid, uuid, date, text, time, time, text, uuid) to authenticated;

create or replace function public.respond_to_shift_request_offer(
  target_offer_id uuid, response_status text
) returns uuid
language sql security invoker set search_path = pg_catalog as $$
  select employee_cover.respond_to_shift_request_offer($1, $2);
$$;
revoke all on function public.respond_to_shift_request_offer(uuid, text) from public, anon;
grant execute on function employee_cover.respond_to_shift_request_offer(uuid, text) to authenticated;
grant execute on function public.respond_to_shift_request_offer(uuid, text) to authenticated;
