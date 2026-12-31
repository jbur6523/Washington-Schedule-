-- Read as the caller so the existing staff_profiles policies still apply.
-- Suppress unclaimed contact details before PostgREST serializes them.
create view public.employee_staff_directory with (security_invoker = true) as
select id, department_id, display_name, employment_type, home_assignment,
       operations_role, is_active, account_claimed_at,
       case when account_claimed_at is not null then phone_number end as phone_number,
       case when account_claimed_at is not null then email end as email,
       case when account_claimed_at is not null then preferred_contact_method end as preferred_contact_method
from public.staff_profiles;

revoke all on public.employee_staff_directory from public, anon, authenticated;
grant select on public.employee_staff_directory to authenticated;
