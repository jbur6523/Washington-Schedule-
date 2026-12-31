"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/client";
import { loadScheduleSnapshot, type ScheduleChange, type ScheduleSnapshot } from "./load-active-schedule";
import { adaptActiveSchedule } from "./supabase-schedule";

const emptySnapshot: ScheduleSnapshot = {
  activeSchedule: null, timezone: "America/Los_Angeles", error: ""
};
let subscriptionId = 0;
type Refresh = (change?: ScheduleChange) => Promise<void>;
type View = { includeHistory: boolean; historyStart?: string; personal: boolean; alerts: boolean; visible: boolean };
type Pending = ScheduleChange | "all";

const changeByTable: Record<string, Pending> = {
  departments: "all", schedule_versions: "all", schedule_entries: "all", shift_shortages: "shortages",
  user_schedule_overrides: "overrides", shift_requests: "requests", shift_request_offers: "offers",
  coworker_titles: "titles", staff_profiles: "all"
};

function needsHistory(snapshot: ScheduleSnapshot, start?: string) {
  return snapshot.windowStart !== null && (!snapshot.windowStart || !start || snapshot.windowStart > start);
}

function merge(current: Pending | undefined, next: Pending): Pending {
  if (!current || current === next) return next;
  if ([current, next].every(key => key === "requests" || key === "offers" || key === "overrides")) {
    // Refreshing overrides also reconciles active requests and personal offers.
    return current === "overrides" || next === "overrides" ? "overrides" : "requests";
  }
  return "all";
}

export function useActiveSchedule({
  authContext, includeHistory, historyStart, personal = false, alerts = false, visible = true, developmentFallback = false
}: {
  authContext: AuthenticatedUserContext;
  includeHistory: boolean;
  historyStart?: string;
  personal?: boolean;
  alerts?: boolean;
  visible?: boolean;
  developmentFallback?: boolean;
}) {
  const { authUserId, profileId, departmentId, staffProfileId, role, operationsRole } = authContext;
  const scope = JSON.stringify([authUserId, profileId, departmentId, staffProfileId, role, operationsRole, developmentFallback]);
  const [loaded, setLoaded] = useState<{ scope: string; snapshot: ScheduleSnapshot } | null>(null);
  const refreshRef = useRef<Refresh>(async () => {});
  const refresh = useCallback<Refresh>(change => refreshRef.current(change), []);
  const viewRef = useRef<(view: View) => void>(() => {});

  useEffect(() => {
    if (developmentFallback) return;
    const supabase = createClient();
    let view: View = { includeHistory: false, personal: false, alerts: false, visible: false };
    let disposed = false;
    let controller = new AbortController();
    let snapshot: ScheduleSnapshot | undefined;
    let pending: Pending | undefined;
    let inFlight: Promise<void> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let event: Pending | undefined;
    let checkedAt = 0;

    // One serialized writer for the verified session. An edit during a read
    // gets a trailing pass, which the initiating action also awaits.
    const run: Refresh = (change) => {
      if (disposed) return Promise.resolve();
      pending = merge(pending, change ?? "all");
      if (inFlight) return inFlight;
      const current = controller;
      inFlight = (async () => {
        while (pending && !current.signal.aborted) {
          const reason: Pending = pending;
          pending = undefined;
          const requested = view;
          let result: ScheduleSnapshot;
          try {
            result = await loadScheduleSnapshot({
              supabase, departmentId, staffProfileId, ...requested, previous: snapshot,
              change: reason === "all" ? undefined : reason, signal: current.signal
            });
          } catch {
            result = { ...emptySnapshot, error: "Schedule could not be loaded. Please try again." };
          }
          if (current.signal.aborted) return;
          snapshot = result;
          if (reason === "all") checkedAt = Date.now();
          // A full refresh may have begun on Schedule while a cached personal
          // or historical view was already available. Fulfil the latest view
          // even if that read discarded its earlier, now-obsolete cache.
          if (view.visible && result.activeSchedule && requested !== view) {
            if (view.alerts && staffProfileId && !result.activeSchedule.sentShortageIds) pending = merge(pending, "alerts");
            if (view.personal && staffProfileId && !result.personalEntries) pending = merge(pending, "personal");
            if (view.includeHistory && needsHistory(result, view.historyStart)) pending = merge(pending, "history");
          }
          setLoaded({ scope, snapshot });
        }
      })().finally(() => { if (current === controller) inFlight = null; });
      return inFlight;
    };
    refreshRef.current = (kind) => {
      // A realtime echo already received before a successful mutation's
      // reconciliation is covered by the same read. Later edits must trail it.
      const reason = merge(event, kind ?? "all");
      event = undefined;
      clearTimeout(refreshTimer);
      return run(reason === "all" ? undefined : reason);
    };

    const updateView = (next: View) => {
      const old = view;
      view = next;
      if (!next.visible) return;
      const historyChanged = next.includeHistory &&
        (!old.includeHistory || next.historyStart !== old.historyStart);
      if (inFlight && !snapshot && historyChanged) {
        controller.abort();
        controller = new AbortController();
        inFlight = null;
        pending = undefined;
      }
      if (!old.visible && (!snapshot || event || Date.now() - checkedAt >= 60_000)) {
        const missed = event;
        event = undefined;
        if (!inFlight || missed || next.personal || historyChanged) void run();
      } else if (historyChanged && (!snapshot || needsHistory(snapshot, next.historyStart))) {
        void run("history");
      } else if (next.alerts && !old.alerts && !snapshot?.activeSchedule?.sentShortageIds) {
        void run("alerts");
      } else if (next.personal && !old.personal && !snapshot?.personalEntries) {
        void run("personal");
      }
    };
    viewRef.current = updateView;

    const scheduleRefresh = (kind?: Pending) => {
      if (kind) event = merge(event, kind);
      if (document.visibilityState === "hidden" || !view.visible) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (document.visibilityState === "hidden" || !view.visible) return;
        const reason = event;
        event = undefined;
        if (reason || !inFlight) void run(reason === "all" ? undefined : reason);
      }, 250);
    };
    const onReturn = () => {
      if (view.visible && document.visibilityState !== "hidden" && (!inFlight || event)) scheduleRefresh("all");
    };
    const interval = setInterval(onReturn, 60_000);
    let channel = supabase.channel(`schedule-coordination-${departmentId}-${++subscriptionId}`);
    for (const [table, change] of Object.entries(changeByTable)) {
      channel = channel.on("postgres_changes", {
        event: "*", schema: "public", table,
        filter: `${table === "departments" ? "id" : "department_id"}=eq.${departmentId}`
      }, () => scheduleRefresh(change));
    }
    let subscribed = false;
    channel.subscribe(status => {
      if (disposed || status !== "SUBSCRIBED") return;
      if (subscribed) scheduleRefresh("all");
      subscribed = true;
    });
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);

    return () => {
      disposed = true;
      controller.abort();
      refreshRef.current = async () => {};
      viewRef.current = () => {};
      clearTimeout(refreshTimer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      void supabase.removeChannel(channel);
    };
  }, [departmentId, staffProfileId, developmentFallback, scope]);

  useEffect(() => {
    viewRef.current({ includeHistory, historyStart, personal, alerts, visible });
  }, [includeHistory, historyStart, personal, alerts, visible, scope]);

  const snapshot = loaded?.scope === scope ? loaded.snapshot : emptySnapshot;
  const ownSchedule = useMemo(() => {
    const base = snapshot.activeSchedule;
    if (!personal || !base || !snapshot.personalEntries) return null;
    const own = adaptActiveSchedule(base.version, snapshot.personalEntries, base.shortages, base.overrides,
      base.requests, base.offers, snapshot.coworkerTitles);
    own.sentShortageIds = base.sentShortageIds;
    own.inactiveRevisions = base.inactiveRevisions;
    return own;
  }, [personal, snapshot]);

  return {
    state: {
      ...snapshot,
      loading: !developmentFallback && loaded?.scope !== scope,
      historyLoading: includeHistory && !!snapshot.activeSchedule && needsHistory(snapshot, historyStart),
      personalLoading: personal && !developmentFallback && !!staffProfileId && !!snapshot.activeSchedule && !ownSchedule,
      ownSchedule
    },
    refresh
  };
}
