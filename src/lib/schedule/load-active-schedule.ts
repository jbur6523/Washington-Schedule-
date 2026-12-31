import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, SUPABASE_PAGE_SIZE } from "@/lib/supabase/paginated-query";
import { timeZoneParts } from "@/lib/time/zoned-date-time";
import {
  adaptActiveSchedule, type ActiveSchedule, type CoworkerTitleRow,
  type ScheduleEntryRow, type ScheduleVersionRow, type ShiftShortageRow,
  type UserScheduleOverrideRow, type ShiftRequestRow, type ShiftRequestOfferRow
} from "./supabase-schedule";

export type ScheduleChange = "requests" | "offers" | "overrides" | "shortages" | "titles" | "personal" | "alerts" | "history";
export type ScheduleSnapshot = {
  activeSchedule: ActiveSchedule | null;
  timezone: string;
  error: string;
  coworkerTitles?: CoworkerTitleRow[];
  personalEntries?: ScheduleEntryRow[];
  // An inclusive lower bound. Null represents the entire active version.
  windowStart?: string | null;
  hasEarlier?: boolean;
  recentStart?: string;
};

// Keep yesterday for overnight shifts, including across DST boundaries.
export function recentScheduleStart(timezone: string, now = new Date()) {
  const { year, month, day } = timeZoneParts(now, timezone);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

const profile = "staff_profiles(id,display_name,employment_type,home_assignment,operations_role,is_active)";
const entryColumns = `id,schedule_version_id,department_id,staff_profile_id,shift_date,day_of_week,shift_type,shift_start,shift_end,entry_status,is_shift_lead,${profile}`;
const relatedShift = "schedule_entries(id,shift_date,day_of_week,shift_type,shift_start,shift_end,is_shift_lead,entry_status),user_schedule_overrides(id,shift_date,shift_type,shift_start,shift_end)";
const requestColumns = `id,department_id,schedule_entry_id,user_schedule_override_id,staff_profile_id,request_type,status,note,created_at,updated_at,${profile},${relatedShift}`;
const offerColumns = `id,department_id,shift_request_id,offer_type,offered_by_staff_profile_id,offered_schedule_entry_id,offered_override_id,offered_date,offered_shift_type,offered_shift_start,offered_shift_end,note,status,created_at,updated_at,responded_at,${profile},${relatedShift}`;
const versionColumns = "id,department_id,label,starts_on,ends_on,status,published_at,published_by,created_by,created_at,updated_at";

export async function fetchScheduleEntries(
  supabase: SupabaseClient, versionId: string, startDate: string | null, signal: AbortSignal,
  options: { before?: string; staffId?: string } = {}
) {
  const fetchEntries = (fromDate: string | null) => fetchAllPages((from, to) => {
    let query = supabase.from("schedule_entries").select(entryColumns).eq("schedule_version_id", versionId);
    if (fromDate) query = query.gte("shift_date", fromDate);
    if (options.before) query = query.lt("shift_date", options.before);
    if (options.staffId) query = query.eq("staff_profile_id", options.staffId);
    return query.order("shift_date").order("shift_start").order("id").range(from, to).abortSignal(signal);
  });
  const result = await fetchEntries(startDate);
  if (result.error || result.data?.length || !startDate || signal.aborted || options.before || options.staffId) return result;

  const latest = await supabase.from("schedule_entries").select("shift_date")
    .eq("schedule_version_id", versionId).order("shift_date", { ascending: false })
    .limit(1).abortSignal(signal).maybeSingle();
  if (latest.error) return { data: null, error: latest.error };
  return latest.data ? fetchEntries(latest.data.shift_date as string) : result;
}

export function fetchCoworkerTitles(supabase: SupabaseClient, departmentId: string, owner: string, signal: AbortSignal) {
  return fetchAllPages((from, to) => supabase.from("coworker_titles")
    .select("id,department_id,owner_staff_profile_id,target_staff_profile_id,title,title_key,custom_title,custom_icon,is_custom")
    .eq("department_id", departmentId).eq("owner_staff_profile_id", owner)
    .order("id").range(from, to).abortSignal(signal));
}

async function fetchMyOffers(supabase: SupabaseClient, departmentId: string, actor: string, signal: AbortSignal) {
  // Keep resolved/inactive linked requests for the sender. The recipient only
  // sees pending offers. Filtering the embedded request needs an inner join.
  const [sent, received] = await Promise.all([false, true].map(incoming =>
    fetchAllPages((from, to) => {
      const columns = `${offerColumns},shift_requests${incoming ? "!inner" : ""}(${requestColumns})`;
      const query = supabase.from("shift_request_offers").select(columns).eq("department_id", departmentId);
      return (incoming
        ? query.eq("shift_requests.staff_profile_id", actor).eq("status", "offered").neq("offered_by_staff_profile_id", actor)
        : query.eq("offered_by_staff_profile_id", actor).in("status", ["offered", "accepted", "declined"]))
        .order("created_at", { ascending: false }).order("id").range(from, to).abortSignal(signal);
    })
  ));
  return { data: [...(sent.data ?? []), ...(received.data ?? [])], error: sent.error ?? received.error };
}

function cached<T>(data: T[]) {
  return { data, error: null };
}

export async function loadScheduleSnapshot({
  supabase, departmentId, staffProfileId, includeHistory, signal, now = new Date(),
  previous, change, personal = false, alerts = false, historyStart
}: {
  supabase: SupabaseClient;
  departmentId: string;
  staffProfileId: string | null;
  includeHistory: boolean;
  signal: AbortSignal;
  now?: Date;
  previous?: ScheduleSnapshot;
  change?: ScheduleChange;
  personal?: boolean;
  alerts?: boolean;
  historyStart?: string;
}): Promise<ScheduleSnapshot> {
  const { data: department, error: departmentError } = await supabase.from("departments")
    .select(`active_schedule_version_id,timezone,version:schedule_versions!departments_active_schedule_version_id_fkey(${versionColumns})`)
    .eq("id", departmentId).abortSignal(signal).maybeSingle();
  const timezone = department?.timezone || "America/Los_Angeles";
  const fail = (error: string): ScheduleSnapshot => ({ activeSchedule: null, timezone, error });
  if (departmentError || !department) return fail("Permission denied or department schedule settings could not be loaded.");
  const id = department.active_schedule_version_id;
  if (!id) return fail("");
  const version = department.version as unknown as ScheduleVersionRow | null;
  if (!version || version.id !== id || version.department_id !== departmentId || version.status !== "published") {
    return fail("The active schedule version could not be loaded.");
  }

  const recentStart = recentScheduleStart(timezone, now);
  const desiredStart = includeHistory ? historyStart ?? null : recentStart;
  const prior = previous?.activeSchedule;
  const reusable = change && prior && prior.version.id === id && prior.version.updated_at === version.updated_at &&
    previous.timezone === timezone && previous.recentStart === recentStart ? prior : null;
  // Switching tabs does not shrink a verified range. Only a fresh read or
  // a new schedule generation can discard an already loaded historical page.
  const windowStart = reusable && (previous?.windowStart === null ||
    (previous?.windowStart && desiredStart && previous.windowStart < desiredStart))
    ? previous.windowStart : desiredStart;
  const needPersonal = Boolean(staffProfileId && (personal || (reusable && previous?.personalEntries)));
  const readOffers = needPersonal && (!reusable || !previous?.personalEntries ||
    change === "offers" || change === "requests" || change === "overrides" || change === "shortages");
  // Alerts need the employee's Short Shift responses, not their personal
  // schedule, request revisions or switch offers.
  const readCoverage = readOffers || (alerts && !reusable?.sentShortageIds) ||
    (Boolean(reusable?.sentShortageIds) && (change === "offers" || change === "shortages"));
  const earlier = reusable && previous?.windowStart && (!windowStart || windowStart < previous.windowStart)
    ? previous.windowStart : undefined;

  const [base, shortages, overrides, requests, titles, personalRows, offers, coverage, inactive, firstDate] = await Promise.all([
    reusable && !earlier ? cached(reusable.entries)
      : fetchScheduleEntries(supabase, id, windowStart, signal, { before: earlier }),
    !reusable || change === "shortages" ? fetchAllPages((from, to) => supabase.from("shift_shortages")
      .select("id,schedule_version_id,department_id,shift_date,shift_type,shift_start,shift_end,severity,status,message,created_by")
      .eq("schedule_version_id", id).eq("status", "active")
      .order("shift_date").order("shift_start").order("id").range(from, to).abortSignal(signal))
      : cached(reusable.shortages),
    !reusable || change === "overrides" ? fetchAllPages((from, to) => supabase.from("user_schedule_overrides")
      .select(`id,department_id,staff_profile_id,base_schedule_entry_id,override_type,shift_date,shift_type,shift_start,shift_end,note,is_active,created_at,updated_at,${profile}`)
      .eq("department_id", departmentId).eq("is_active", true)
      .order("shift_date").order("id").range(from, to).abortSignal(signal))
      : cached(reusable.overrides),
    !reusable || change === "requests" || change === "offers" || change === "overrides"
      ? fetchAllPages((from, to) => supabase.from("shift_requests").select(requestColumns)
        .eq("department_id", departmentId).eq("status", "active")
        .order("created_at", { ascending: false }).order("id").range(from, to).abortSignal(signal))
      : cached(reusable.requests),
    staffProfileId && (!reusable || change === "titles") ? fetchCoworkerTitles(supabase, departmentId, staffProfileId, signal)
      : cached(previous?.coworkerTitles ?? []),
    needPersonal && staffProfileId && (!reusable || !previous?.personalEntries)
      ? fetchScheduleEntries(supabase, id, null, signal, { staffId: staffProfileId })
      : cached(previous?.personalEntries ?? []),
    readOffers && staffProfileId ? fetchMyOffers(supabase, departmentId, staffProfileId, signal)
      : cached(reusable?.offers ?? []),
    readCoverage && staffProfileId ? fetchAllPages((from, to) => supabase.from("coverage_offers")
      .select("shift_shortage_id").eq("department_id", departmentId)
      .eq("offered_by_staff_profile_id", staffProfileId).eq("status", "offered")
      .not("shift_shortage_id", "is", null).order("id").range(from, to).abortSignal(signal))
      : cached([]),
    readOffers && staffProfileId ? fetchAllPages((from, to) => supabase.from("shift_requests")
      .select("id,updated_at").eq("department_id", departmentId)
      .eq("staff_profile_id", staffProfileId).neq("status", "active").order("id")
      .range(from, to).abortSignal(signal))
      : cached(Object.entries(reusable?.inactiveRevisions ?? {}).map(([id, updated_at]) => ({ id, updated_at }))),
    includeHistory && windowStart && (!reusable || earlier) ? supabase.from("schedule_entries").select("shift_date")
      .eq("schedule_version_id", id).lt("shift_date", windowStart)
      .order("shift_date", { ascending: false }).limit(1).abortSignal(signal).maybeSingle()
      : { data: null, error: null }
  ]);

  if ([base, shortages, overrides, requests, titles, personalRows, offers, coverage, inactive, firstDate].some(result => result.error)) {
    return fail("Schedule coordination data could not be loaded. Please try again.");
  }
  if (earlier || (base.data?.length ?? 0) >= SUPABASE_PAGE_SIZE || (personalRows.data?.length ?? 0) >= SUPABASE_PAGE_SIZE) {
    const check = await supabase.from("departments").select("active_schedule_version_id,timezone")
      .eq("id", departmentId).abortSignal(signal).maybeSingle();
    if (check.error || check.data?.active_schedule_version_id !== id || check.data?.timezone !== department.timezone) {
      return fail("The active schedule changed while loading. Please try again.");
    }
  }

  let entries = (base.data ?? []) as ScheduleEntryRow[];
  if (earlier && reusable) {
    // An expired version's single-day fallback may already be in this page.
    entries = [...entries, ...reusable.entries.filter(row => row.shift_date >= earlier)];
  }
  const coworkerTitles = (titles.data ?? []) as CoworkerTitleRow[];
  const schedule = adaptActiveSchedule(
    version, entries, (shortages.data ?? []) as ShiftShortageRow[], (overrides.data ?? []) as UserScheduleOverrideRow[],
    (requests.data ?? []) as ShiftRequestRow[], (offers.data ?? []) as ShiftRequestOfferRow[], coworkerTitles
  );
  // Revisions are only safe to reuse if the two parallel reads agree that
  // this request was already inactive when the employee opened the form.
  const activeIds = new Set(schedule.requests.map(row => row.id));
  schedule.inactiveRevisions = Object.fromEntries((inactive.data ?? [])
    .filter(row => !activeIds.has(row.id)).map(row => [row.id, row.updated_at]));
  schedule.sentShortageIds = readCoverage ? (coverage.data ?? []).map(row => row.shift_shortage_id) : reusable?.sentShortageIds;
  return {
    error: "", timezone, recentStart, windowStart, coworkerTitles,
    hasEarlier: reusable && !earlier ? previous?.hasEarlier :
      Boolean(windowStart && (firstDate.data || schedule.days.some(day => day.dateValue && day.dateValue < windowStart))),
    personalEntries: needPersonal ? (personalRows.data ?? []) as ScheduleEntryRow[] : undefined,
    activeSchedule: schedule
  };
}
