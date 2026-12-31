"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/paginated-query";
import { fetchCoworkerTitles } from "./load-active-schedule";
import type { CoworkerTitleRow } from "./supabase-schedule";

export type EmploymentType = "full_time" | "per_diem";
export type HomeAssignment = "day_shift" | "night_shift" | "pft" | "pulmonary_rehab" | "rt_aide" | "flexible";
export type OperationsRole = "none" | "aide" | "command_center" | "director" | "leadership" | "icu_command_center";
export type PreferredContactMethod = "phone" | "email" | "app";
export type DirectoryFilter =
  | "all"
  | "full_time"
  | "per_diem"
  | "day_shift"
  | "night_shift"
  | "pft"
  | "pulmonary_rehab"
  | "rt_aide"
  | "flexible"
  | "active"
  | "inactive";

export type StaffProfile = {
  id: string;
  department_id: string;
  display_name: string;
  employment_type: EmploymentType;
  home_assignment: HomeAssignment;
  operations_role: OperationsRole;
  phone_number: string | null;
  email: string | null;
  preferred_contact_method: PreferredContactMethod | null;
  is_active: boolean;
  account_claimed_at: string | null;
};


type DirectorySnapshot = { profiles: StaffProfile[]; error: string };
const emptyProfiles: StaffProfile[] = [];

// Owned by the employee session, never persisted. Switching tabs keeps only a
// short-lived directory. Contact data is never merged into the schedule.
export function useStaffDirectory(
  { departmentId, staffProfileId }: AuthenticatedUserContext,
  active: boolean,
  sharedTitles: CoworkerTitleRow[] | undefined,
  refreshShared: () => Promise<void>,
  scheduleReadFailed = false
) {
  const [directoryFilter, setDirectoryFilter] = useState<DirectoryFilter>("all");
  const [snapshot, setSnapshot] = useState<DirectorySnapshot | null>(null);
  const [localTitles, setLocalTitles] = useState<CoworkerTitleRow[] | null>();
  const [revision, setRevision] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [limit, setLimit] = useState(100);
  const validUntil = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const showing = active && !hidden;

  useEffect(() => {
    const clear = () => {
      validUntil.current = 0;
      setSnapshot(null);
      setLocalTitles(undefined);
      setRevision(n => n + 1);
    };
    const onVisibility = () => {
      const hide = document.visibilityState === "hidden";
      setHidden(hide);
      if (hide) clear();
    };
    // A failed schedule verification can indicate lost department access.
    // Drop any prior directory before a later visit can reuse its contacts.
    if (document.visibilityState === "hidden") onVisibility();
    else if (scheduleReadFailed) clear();
    window.addEventListener("washington-schedule:contact-updated", clear);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("washington-schedule:contact-updated", clear);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [scheduleReadFailed]);

  useEffect(() => {
    if (!showing || document.visibilityState === "hidden" || validUntil.current > Date.now()) return;
    const controller = new AbortController();
    const supabase = createClient();
    void fetchAllPages((from, to) => supabase.from("employee_staff_directory")
      .select("id,department_id,display_name,employment_type,home_assignment,operations_role,phone_number,email,preferred_contact_method,is_active,account_claimed_at")
      .eq("department_id", departmentId).order("display_name").order("id")
      .range(from, to).abortSignal(controller.signal)
    ).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      const profiles = ((data ?? []) as StaffProfile[]).map(row => row.account_claimed_at
        ? row : { ...row, phone_number: null, email: null, preferred_contact_method: null });
      validUntil.current = Date.now() + (error ? 5_000 : 60_000);
      setSnapshot({ profiles, error: error ? "Unable to load Staff Directory." : "" });
    });
    return () => controller.abort();
  }, [showing, departmentId, revision]);

  useEffect(() => {
    if (!snapshot || (!validUntil.current && showing)) return;
    // Keep the original expiry across quick returns, even if other tabs refresh.
    const timer = window.setTimeout(() => {
      validUntil.current = 0;
      if (!showing) setSnapshot(null);
      setRevision(n => n + 1);
      setLocalTitles(undefined);
      if (showing && sharedTitles && !snapshot.error) void refreshShared();
    }, Math.max(0, validUntil.current - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshot, showing, refreshShared, sharedTitles]);

  // Direct Staff deep links have no schedule snapshot to seed this read.
  useEffect(() => {
    if (!showing || document.visibilityState === "hidden" || sharedTitles || localTitles !== undefined || !staffProfileId) return;
    const controller = new AbortController();
    void fetchCoworkerTitles(createClient(), departmentId, staffProfileId, controller.signal)
      .then(({ data, error }) => {
        if (!controller.signal.aborted) setLocalTitles(error ? null : data as CoworkerTitleRow[]);
      });
    return () => controller.abort();
  }, [showing, sharedTitles, localTitles, departmentId, staffProfileId, revision]);

  const refreshTitles = useCallback(async () => {
    if (!sharedTitles) {
      setLocalTitles(undefined);
      return;
    }
    setRefreshing(true);
    try { await refreshShared(); }
    finally { setRefreshing(false); }
  }, [sharedTitles, refreshShared]);

  const titles = refreshing ? undefined : sharedTitles ?? localTitles;
  return {
    profiles: snapshot?.profiles ?? emptyProfiles, loading: active && !snapshot,
    error: snapshot?.error || (titles === null ? "Coworker titles could not be loaded." : ""),
    directoryFilter, setDirectoryFilter, titles, refreshTitles, limit, setLimit
  };
}

export type DirectoryData = ReturnType<typeof useStaffDirectory>;
