-- Minimal locking fixture for scripts/employee-cover-switch-concurrency-test.mjs.
-- Only for its isolated scratch cluster. Production RLS and the full local
-- schema are exercised separately in employee_cover_switch_transactions_test.sql.
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$
  select current_setting('request.jwt.claim.sub')::uuid
$$;
create table public.profiles (id uuid primary key, auth_user_id uuid);
create function public.current_profile_id() returns uuid language sql as $$
  select id from public.profiles where auth_user_id = auth.uid()
$$;
create table public.department_memberships (department_id uuid, profile_id uuid);
create table public.staff_profiles (
  id uuid primary key, department_id uuid, profile_id uuid, auth_user_id uuid, is_active boolean
);
create table public.departments (id uuid primary key, active_schedule_version_id uuid);
create table public.schedule_versions (id uuid primary key, department_id uuid, status text);
create table public.schedule_entries (
  id uuid primary key, department_id uuid, schedule_version_id uuid, staff_profile_id uuid,
  entry_status text, shift_date date, shift_type text, shift_start time, shift_end time, is_shift_lead boolean
);
create table public.user_schedule_overrides (
  id uuid primary key default gen_random_uuid(), department_id uuid, staff_profile_id uuid,
  base_schedule_entry_id uuid references public.schedule_entries(id), override_type text, is_active boolean default true,
  shift_date date, shift_type text, shift_start time, shift_end time, note text
);
create unique index live_addition on public.user_schedule_overrides
  (department_id, staff_profile_id, shift_date, shift_type, shift_start, shift_end)
  where is_active and override_type='add_self';

create type public.shift_request_type as enum ('coverage_requested','switch_requested','wants_off');
create type public.shift_request_offer_type as enum ('coverage','switch');
create type public.coverage_offer_status as enum ('offered','accepted','declined','cancelled');
create table public.shift_requests (
  id uuid primary key default gen_random_uuid(), department_id uuid, staff_profile_id uuid,
  request_type public.shift_request_type, status text default 'active', schedule_entry_id uuid,
  user_schedule_override_id uuid references public.user_schedule_overrides(id), created_by uuid, note text,
  updated_at timestamptz default now(), cancelled_at timestamptz, resolved_at timestamptz
);
create unique index live_request on public.shift_requests
  (user_schedule_override_id, staff_profile_id, request_type) where status='active';
create table public.shift_request_offers (
  id uuid primary key default gen_random_uuid(), department_id uuid,
  shift_request_id uuid references public.shift_requests(id), offer_type public.shift_request_offer_type,
  status public.coverage_offer_status default 'offered', offered_by_staff_profile_id uuid, responded_at timestamptz,
  offered_schedule_entry_id uuid, offered_override_id uuid, offered_date date, offered_shift_type text,
  offered_shift_start time, offered_shift_end time, note text
);
create unique index live_coverage on public.shift_request_offers
  (shift_request_id, offered_by_staff_profile_id, offer_type) where status='offered' and offer_type='coverage';

insert into public.departments values (md5('dept')::uuid, md5('version')::uuid);
insert into public.schedule_versions values (md5('version')::uuid, md5('dept')::uuid, 'published');
insert into public.profiles select md5('user'||n)::uuid, md5('user'||n)::uuid from generate_series(1,3) as n;
insert into public.staff_profiles select id, md5('dept')::uuid, id, auth_user_id, true from public.profiles;
insert into public.department_memberships select department_id, profile_id from public.staff_profiles;
