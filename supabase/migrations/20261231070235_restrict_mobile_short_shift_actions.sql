-- Restrictive checks supplement existing department and ownership policies.
-- The shared lead predicate includes admins. Preserve draft/review editing
-- and the dedicated command station while restricting live mobile alerts.
-- For UPDATE the USING expression also checks the proposed row by default.

create policy "Limit shift_shortages insert for mobile alerts"
  on public.shift_shortages as restrictive for insert to authenticated
  with check (
    (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
    or public.user_is_command_center(department_id)
    or exists (
      select 1 from public.schedule_versions v
      where v.id = shift_shortages.schedule_version_id
        and v.department_id = shift_shortages.department_id and v.status in ('draft', 'review')
    )
  );

create policy "Limit shift_shortages update for mobile alerts"
  on public.shift_shortages as restrictive for update to authenticated
  using (
    (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
    or public.user_is_command_center(department_id)
    or exists (
      select 1 from public.schedule_versions v
      where v.id = shift_shortages.schedule_version_id
        and v.department_id = shift_shortages.department_id and v.status in ('draft', 'review')
    )
  );

create policy "Limit shift_shortages delete for mobile alerts"
  on public.shift_shortages as restrictive for delete to authenticated
  using (
    (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
    or public.user_is_command_center(department_id)
    or exists (
      select 1 from public.schedule_versions v
      where v.id = shift_shortages.schedule_version_id
        and v.department_id = shift_shortages.department_id and v.status in ('draft', 'review')
    )
  );

create policy "Limit coverage_offers insert for mobile alerts"
  on public.coverage_offers as restrictive for insert to authenticated
  with check (
    shift_shortage_id is null or (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
  );

create policy "Limit coverage_offers update for mobile alerts"
  on public.coverage_offers as restrictive for update to authenticated
  using (
    shift_shortage_id is null or (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
  );

create policy "Limit coverage_offers delete for mobile alerts"
  on public.coverage_offers as restrictive for delete to authenticated
  using (
    shift_shortage_id is null or (public.user_is_department_lead(department_id) and not public.user_is_department_admin(department_id))
  );
