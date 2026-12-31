"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type Dispatch, type SetStateAction, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { CalendarDays, LogOut, Settings, ShieldCheck } from "lucide-react";
import { BottomNavigation, type TabId } from "@/components/BottomNavigation";
import { CurrentShiftStatusSummary } from "@/components/CurrentShiftStatusSummary";
import { DayScheduleCard, type AvailabilityTarget, type ScheduleShiftFilter } from "@/components/DayScheduleCard";
import { DepartmentAnnouncementBoard } from "@/components/DepartmentAnnouncement";
import { GossipBoard } from "@/components/GossipBoard";
import { NotificationCenter } from "@/components/NotificationCenter";
import { StaffDirectory } from "@/components/StaffDirectory";
import { useStaffDirectory } from "@/lib/schedule/use-staff-directory";
import { getProfileDashboardShortcut } from "@/lib/admin/navigation";
import { canViewIcuCommandCenter } from "@/lib/auth/access";
import { createClient } from "@/lib/supabase/client";
import { useActiveSchedule } from "@/lib/schedule/use-active-schedule";
import { signOutAndRedirect } from "@/lib/auth/client-session";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { dayNameFromDate, firstStaffProfile, formatShiftTime, type ActiveSchedule } from "@/lib/schedule/supabase-schedule";
import { addDaysToIsoDate, todayInTimezone } from "@/lib/schedule/schedule-dates";
import type { ScheduleChanged } from "@/lib/schedule/use-shift-action";
import { fallbackSchedule } from "@/data/mockSchedule";

const MySettings = dynamic(() => import("@/components/MySettings").then(mod => mod.MySettings), {
  loading: () => <p role="status" className="fixed inset-x-0 bottom-24 z-50 mx-auto w-fit rounded-xl bg-white p-3 shadow-soft">Loading settings...</p>
});

const scheduleFilterOptions: Array<{ id: ScheduleShiftFilter; label: string }> = [
  { id: "day", label: "Day" },
  { id: "night", label: "Night" },
  { id: "all", label: "All" }
];

type AppClientProps = {
  initialTab?: TabId;
  authContext: AuthenticatedUserContext;
  developmentFallback?: boolean;
};

function Header({
  authContext,
  developmentFallback,
  onNavigate,
  onOpenSettings
}: {
  authContext: AuthenticatedUserContext;
  developmentFallback?: boolean;
  onNavigate: (tab: TabId) => void;
  onOpenSettings: () => void;
}) {
  const handleSignOut = async () => {
    await signOutAndRedirect();
  };
  const dashboardShortcut = getProfileDashboardShortcut(authContext);

  return (
    <header className="border-b border-white/70 bg-white/85 px-4 pb-4 pt-5 sm:px-5">
      <div className="mx-auto max-w-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-black tracking-normal text-hospital-ink sm:text-3xl">
                WHHS RT Schedule
              </h1>
            </div>
            <p className="mt-1 text-sm font-bold text-hospital-muted">
              Respiratory Department Staffing
            </p>
            <p className="mt-1 text-xs font-bold text-slate-500">
              Not the official hospital schedule.
            </p>
            <p className="mt-2 text-xs font-extrabold uppercase tracking-wide text-slate-400">
              {authContext.displayName} - {authContext.departmentName} - {authContext.role}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <NotificationCenter
              authContext={authContext}
              developmentFallback={developmentFallback}
              onNavigate={onNavigate}
            />
            {!developmentFallback && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex min-h-9 items-center gap-1 rounded-full border border-slate-200 bg-white px-3 text-xs font-extrabold text-slate-600"
              >
                <Settings size={14} />
                My Settings
              </button>
            )}
            {!developmentFallback && (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex min-h-9 items-center gap-1 rounded-full border border-slate-200 bg-white px-3 text-xs font-extrabold text-slate-600"
              >
                <LogOut size={14} />
                Sign out
              </button>
            )}
            {dashboardShortcut && (
              <Link
                href={dashboardShortcut.href}
                className="inline-flex min-h-9 items-center gap-1 rounded-full border border-cyan-200 bg-cyan-50 px-3 text-xs font-extrabold text-cyan-700"
              >
                <ShieldCheck size={14} />
                {dashboardShortcut.label}
              </Link>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

function AuthNotice({
  authContext,
  developmentFallback
}: {
  authContext: AuthenticatedUserContext;
  developmentFallback?: boolean;
}) {
  if (developmentFallback) {
    return (
      <section className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold leading-6 text-amber-900">
        Schedule data is unavailable because the app configuration is incomplete.
      </section>
    );
  }

  if (authContext.hasLinkedStaffProfile) {
    return null;
  }

  return (
    <section className="mb-3 rounded-2xl border border-cyan-100 bg-white/90 px-4 py-3 text-sm font-bold leading-6 text-cyan-900">
      Your account is assigned to this department, but your staff profile has not been linked yet. Some staff-specific actions may be limited.
    </section>
  );
}

function ScheduleViewSummaryCard({
  shiftFilter,
  onChange,
  children
}: {
  shiftFilter: ScheduleShiftFilter;
  onChange: (filter: ScheduleShiftFilter) => void;
  children?: ReactNode;
}) {
  return (
    <section className="rounded-3xl border border-slate-100 bg-white p-2 shadow-[0_0_0_1px_rgba(15,23,42,0.06),0_0_18px_rgba(139,92,246,0.22),0_14px_30px_rgba(15,23,42,0.14)] ring-1 ring-white">
      <div className="rounded-[1.2rem] border border-violet-200/80 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 p-2 shadow-[0_0_14px_rgba(139,92,246,0.16)]">
        <p className="px-1 pb-1.5 text-xs font-black uppercase tracking-normal text-violet-800">
          Shift View
        </p>
        <div className="grid grid-cols-3 rounded-full border-2 border-violet-300 bg-white/90 p-1 shadow-[0_0_16px_rgba(139,92,246,0.25)]">
          {scheduleFilterOptions.map((option) => {
            const active = option.id === shiftFilter;

            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onChange(option.id)}
                className={`min-h-9 rounded-full border px-3 text-sm font-black leading-none transition active:scale-[0.98] ${
                  active
                    ? "border-violet-900 bg-violet-700 text-white shadow-lg shadow-violet-900/35 ring-2 ring-violet-200"
                    : "border-transparent bg-white text-slate-700 shadow-sm hover:border-violet-200 hover:bg-violet-50 hover:text-violet-800"
                }`}
                aria-pressed={active}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {children}
      </div>
    </section>
  );
}

function shiftNoteKey(staffName: string, day: string, shiftTime: string) {
  return `${staffName}-${day}-${shiftTime}`;
}

type ScheduleView = { filter: ScheduleShiftFilter; selected: string; expanded: boolean };

function ScheduleScreen({
  authContext,
  loading,
  error,
  schedule,
  timezone,
  developmentFallback,
  onChanged,
  onViewMySchedule,
  view, setView, showPastDays, historyStart, historyLoading, hasEarlier, onEarlier,
  onShowPastDaysChange
}: {
  authContext: AuthenticatedUserContext;
  loading: boolean;
  error: string;
  schedule: ActiveSchedule | null;
  timezone: string;
  developmentFallback?: boolean;
  onChanged: ScheduleChanged;
  view: ScheduleView;
  setView: Dispatch<SetStateAction<ScheduleView>>;
  historyStart?: string;
  historyLoading: boolean;
  hasEarlier?: boolean;
  onEarlier: () => void;
  onViewMySchedule: () => void;
  showPastDays: boolean;
  onShowPastDaysChange: (show: boolean) => void;
}) {
  const [availabilitySaving, setAvailabilitySaving] = useState(false);
  const [availabilityMessage, setAvailabilityMessage] = useState("");
  const [availabilityError, setAvailabilityError] = useState("");
  const [todayValue, setTodayValue] = useState(() => todayInTimezone(timezone));
  const days = useMemo(
    () => (developmentFallback ? fallbackSchedule : schedule?.days ?? []),
    [developmentFallback, schedule]
  );
  const visibleDays = useMemo(() => {
    if (showPastDays) {
      return historyStart ? days.filter(day => !day.dateValue || day.dateValue >= historyStart) : days;
    }

    const upcoming = days.filter((day) => !day.dateValue || day.dateValue >= todayValue);

    if (upcoming.length > 0) {
      return upcoming;
    }

    return days.length > 0 ? [days[days.length - 1]] : [];
  }, [days, showPastDays, historyStart, todayValue]);
  const defaultDay = useMemo(() => {
    const today = days.find((day) => day.dateValue === todayValue);

    if (today && (showPastDays || visibleDays.some((day) => day.day === today.day))) {
      return today.day;
    }

    const upcoming = days.find((day) => day.dateValue && day.dateValue > todayValue);

    if (upcoming && visibleDays.some((day) => day.day === upcoming.day)) {
      return upcoming.day;
    }

    return visibleDays[0]?.day ?? days.at(-1)?.day ?? "";
  }, [days, showPastDays, todayValue, visibleDays]);
  const shiftNotes = useMemo(() => {
    const notes: Record<string, string> = {};
    schedule?.overrides
      .filter(
        (override) =>
          override.is_active &&
          (override.override_type === "add_self" || override.override_type === "add_available") &&
          override.note
      )
      .forEach((override) => {
        const staffProfile = firstStaffProfile(override.staff_profiles);
        const day = `${dayNameFromDate(override.shift_date)} ${new Date(`${override.shift_date}T12:00:00Z`).toLocaleDateString("en-US", {
          month: "numeric",
          day: "numeric",
          timeZone: "UTC"
        })}`;
        notes[shiftNoteKey(staffProfile?.display_name ?? "", day, formatShiftTime(override.shift_start, override.shift_end))] =
          override.note ?? "";
      });
    return notes;
  }, [schedule]);
  const availabilityByShift = useMemo(() => {
    const availability: Record<string, string> = {};

    if (!schedule || !authContext.staffProfileId) {
      return availability;
    }

    schedule.overrides
      .filter(
        (override) =>
          override.is_active &&
          override.override_type === "add_available" &&
          override.staff_profile_id === authContext.staffProfileId
      )
      .forEach((override) => {
        availability[
          `${override.shift_date}|${override.shift_type}|${override.shift_start.slice(0, 5)}|${override.shift_end.slice(0, 5)}`
        ] = override.id;
      });

    return availability;
  }, [authContext.staffProfileId, schedule]);
  const shiftFilter = view.filter;
  const selectedDay = view.selected && visibleDays.some(day => day.day === view.selected) ? view.selected : defaultDay;
  const expandedDay = view.expanded || (view.selected && view.selected !== selectedDay) ? selectedDay : "";
  const onToggleDay = useCallback((day: string) => {
    setView(current => ({
      ...current, selected: day, expanded: (current.selected || defaultDay) !== day || !current.expanded
    }));
  }, [defaultDay, setView]);
  useEffect(() => {
    const updateToday = () => setTodayValue(todayInTimezone(timezone));
    updateToday();
    const interval = window.setInterval(updateToday, 60 * 1000);

    return () => window.clearInterval(interval);
  }, [timezone]);
  const availabilityLock = useRef(false);
  const toggleAvailability = useCallback(async (target: AvailabilityTarget, activeOverrideId?: string) => {
    if (availabilityLock.current) return;
    if (developmentFallback) {
      setAvailabilityError("Live availability changes are unavailable until the app configuration is complete.");
      return;
    }

    if (!authContext.staffProfileId) {
      setAvailabilityError("Your account is not linked to a staff profile yet.");
      return;
    }

    if (!authContext.departmentId) {
      setAvailabilityError("Your department could not be loaded. Please sign out and back in.");
      return;
    }

    availabilityLock.current = true;
    setAvailabilitySaving(true);
    setAvailabilityError("");
    setAvailabilityMessage("");

    try {
      const supabase = createClient();
      const result = activeOverrideId
        ? await supabase.from("user_schedule_overrides").update({ is_active: false })
            .eq("id", activeOverrideId).eq("staff_profile_id", authContext.staffProfileId)
            .eq("department_id", authContext.departmentId).eq("is_active", true)
            .eq("override_type", "add_available").select("id").single()
        : await supabase.from("user_schedule_overrides").insert({
            department_id: authContext.departmentId, staff_profile_id: authContext.staffProfileId,
            base_schedule_entry_id: null, override_type: "add_available",
            shift_date: target.shift_date, shift_type: target.shift_type, shift_start: target.shift_start,
            shift_end: target.shift_end, note: null, is_active: true
          });
      if (result.error) {
        setAvailabilityError(activeOverrideId ? "Unable to remove your availability." :
          result.error.message.includes("add_available") ? "Availability requires the latest Supabase migration before it can be saved."
            : "Unable to add availability. You may already be available for this shift.");
      } else {
        setAvailabilityMessage(activeOverrideId ? "Your availability was removed." : "You're marked available for this shift.");
      }
      await onChanged("overrides");
    } catch {
      setAvailabilityError("Unable to confirm availability. Refresh your schedule before retrying.");
    } finally {
      availabilityLock.current = false;
      setAvailabilitySaving(false);
    }
  }, [authContext.departmentId, authContext.staffProfileId, developmentFallback, onChanged]);

  const announcementBoard = (
    <DepartmentAnnouncementBoard
      key="schedule-announcement"
      departmentId={authContext.departmentId}
      timezone={timezone}
      enabled={!developmentFallback}
    />
  );

  if (loading) {
    return (
      <div className="space-y-3">
        {announcementBoard}
        <section className="rounded-3xl border border-white bg-white/95 p-4 shadow-soft">
          <p className="text-sm font-bold text-slate-500">Loading schedule...</p>
        </section>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-3">
        {announcementBoard}
        <section className="rounded-3xl border border-rose-100 bg-rose-50 p-4 shadow-soft">
          <h2 className="text-lg font-black text-rose-950">Failed to load schedule</h2>
          <p className="mt-2 text-sm font-bold leading-6 text-rose-800">{error}</p>
        </section>
      </div>
    );
  }

  if (!developmentFallback && !schedule) {
    return (
      <div className="space-y-3">
        {announcementBoard}
        <section className="rounded-3xl border border-white bg-white/95 p-4 shadow-soft">
          <h2 className="text-xl font-black text-hospital-ink">No published schedule is active yet.</h2>
          <p className="mt-2 text-sm font-bold leading-6 text-slate-500">
            An admin needs to create and publish a schedule version before staff can view the baseline schedule.
          </p>
          {authContext.role === "admin" && (
            <Link
              href="/admin/schedule-versions"
              className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-2xl bg-cyan-700 px-4 text-sm font-extrabold text-white"
            >
              Create Schedule Version
            </Link>
          )}
        </section>
      </div>
    );
  }

  const earlierButton = showPastDays && (historyLoading || hasEarlier) && (
    <button type="button" disabled={historyLoading} onClick={onEarlier}
      className="min-h-11 w-full rounded-xl bg-white font-bold text-cyan-800 shadow-sm">
      {historyLoading ? "Loading earlier days..." : "Load earlier days"}
    </button>
  );

  if (visibleDays.length === 0) {
    return (
      <div className="space-y-3">
        {announcementBoard}
        <section className="rounded-3xl border border-white bg-white/95 p-4 shadow-soft">
          <h2 className="text-xl font-black text-hospital-ink">No schedule entries.</h2>
          <p className="mt-2 text-sm font-bold leading-6 text-slate-500">
            {showPastDays ? "There are no shifts in the loaded date range." : "There are no recent or upcoming shifts to display."}
          </p>
          <button
            type="button"
            onClick={() => onShowPastDaysChange(!showPastDays)}
            className="mt-3 min-h-11 text-sm font-extrabold text-cyan-700"
          >
            {showPastDays ? "Hide past days" : "Show past days"}
          </button>
          {earlierButton}
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <ScheduleViewSummaryCard
        shiftFilter={shiftFilter}
        onChange={(filter) => {
          setView({ filter, selected: selectedDay, expanded: false });
        }}
      >
        <button
          type="button"
          onClick={onViewMySchedule}
          className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-violet-300 bg-white px-4 py-2 text-sm font-extrabold text-violet-800 shadow-sm transition hover:bg-violet-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 active:scale-[0.98]"
        >
          <CalendarDays size={18} aria-hidden="true" />
          View my schedule
        </button>
        {!developmentFallback && (
          <CurrentShiftStatusSummary authContext={authContext} timezone={timezone} />
        )}
      </ScheduleViewSummaryCard>
      {announcementBoard}
      {availabilityError && (
        <p className="rounded-2xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-700">
          {availabilityError}
        </p>
      )}
      {availabilityMessage && (
        <p className="rounded-2xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-700">
          {availabilityMessage}
        </p>
      )}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 px-1 text-xs font-extrabold">
          <button
            type="button"
            onClick={() => onShowPastDaysChange(!showPastDays)}
            className="text-slate-500"
          >
            {showPastDays ? "Hide past days" : "Show past days"}
          </button>
          {authContext.role === "admin" && !developmentFallback && (
            <Link href="/admin/schedule-versions" className="shrink-0 text-cyan-700">
              Manage versions
            </Link>
          )}
        </div>
        {earlierButton}
        {visibleDays.map((day) => (
          <DayScheduleCard
            key={day.dateValue ?? day.day}
            day={day}
            expanded={expandedDay === day.day}
            shiftFilter={shiftFilter}
            shiftNotes={shiftNotes}
            availabilityByShift={availabilityByShift}
            availabilitySaving={availabilitySaving}
            onToggleAvailability={toggleAvailability}
            onToggleDay={onToggleDay}
          />
        ))}
      </div>
    </div>
  );
}

export default function AppClient(props: AppClientProps) {
  const { authUserId, profileId, departmentId, staffProfileId, role, operationsRole } = props.authContext;
  // All employee data, contacts, drafts and tab-local state share this lifetime.
  const key = JSON.stringify([authUserId, profileId, departmentId, staffProfileId, role, operationsRole, props.developmentFallback]);
  return <EmployeeSession key={key} {...props} />;
}

function EmployeeSession({ authContext, developmentFallback, initialTab = "schedule" }: AppClientProps) {
  const [activeTab, setActiveTab] = useState<TabId>(initialTab);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showPastDays, setShowPastDays] = useState(false);
  const [historyStart, setHistoryStart] = useState<string>();
  const [scheduleView, setScheduleView] = useState<ScheduleView>({ filter: "day", selected: "", expanded: true });
  const personal = activeTab === "manage-schedule" || activeTab === "shift-board" || activeTab === "time-card";
  const { state: scheduleState, refresh: loadActiveSchedule } = useActiveSchedule({
    authContext, includeHistory: showPastDays && activeTab === "schedule", historyStart, developmentFallback,
    personal, visible: activeTab === "schedule" || personal
  });
  const refreshTitles = useCallback(() => loadActiveSchedule("titles"), [loadActiveSchedule]);
  const directory = useStaffDirectory(authContext, activeTab === "staff" && !developmentFallback,
    scheduleState.coworkerTitles, refreshTitles, Boolean(scheduleState.error));

  // The menu and both personal views share one chunk. Keep its resolved
  // components for this session so even the first cached tap renders directly.
  const [screens, setScreens] = useState<typeof import("@/components/EmployeeShiftScreens")>();
  const [chunkFailed, setChunkFailed] = useState(false);
  useEffect(() => {
    if (!personal || screens || chunkFailed) return;
    let disposed = false;
    void import("@/components/EmployeeShiftScreens").then(
      module => { if (!disposed) setScreens(module); },
      () => { if (!disposed) setChunkFailed(true); }
    );
    return () => { disposed = true; };
  }, [personal, screens, chunkFailed]);

  const positions = useRef<Partial<Record<TabId, number>>>({});
  const restore = useRef(false);
  const navigate = useCallback((tab: TabId) => {
    if (tab === activeTab) return;
    positions.current[activeTab] = window.scrollY;
    restore.current = true;
    setActiveTab(tab);
  }, [activeTab]);
  const waiting = activeTab === "staff" ? directory.loading :
    activeTab === "schedule" ? scheduleState.loading || scheduleState.historyLoading :
    activeTab === "manage-schedule" || activeTab === "shift-board"
      ? (!screens && !chunkFailed) || scheduleState.loading || scheduleState.personalLoading : false;
  useLayoutEffect(() => {
    if (!restore.current || waiting) return;
    restore.current = false;
    window.scrollTo(0, positions.current[activeTab] ?? 0);
  }, [activeTab, waiting]);

  useEffect(() => {
    if (developmentFallback) return;
    const { data } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (session && session.user.id !== authContext.authUserId)) {
        window.location.replace("/");
      }
    });
    return () => data.subscription.unsubscribe();
  }, [authContext.authUserId, developmentFallback]);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      const timer = window.setTimeout(() => {
        void navigator.serviceWorker.register("/sw.js");
      }, 0);

      return () => window.clearTimeout(timer);
    }

    return undefined;
  }, []);

  return (
    <>
      <main className="min-h-screen pb-28">
        <Header
          authContext={authContext}
          developmentFallback={developmentFallback}
          onNavigate={navigate}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        <div className="mx-auto max-w-xl px-4 pb-5 pt-3 sm:px-5">
          <AuthNotice authContext={authContext} developmentFallback={developmentFallback} />
          {scheduleState.error && (activeTab === "schedule" || activeTab === "manage-schedule" || activeTab === "shift-board") && (
            <button
              type="button"
              onClick={() => { void loadActiveSchedule(); }}
              className="mb-3 min-h-11 rounded-full border border-cyan-100 bg-cyan-50 px-4 text-sm font-extrabold text-cyan-700"
            >
              Retry schedule
            </button>
          )}
          {activeTab === "schedule" && (
            <ScheduleScreen
              authContext={authContext}
              loading={scheduleState.loading}
              error={scheduleState.error}
              schedule={scheduleState.activeSchedule}
              timezone={scheduleState.timezone}
              developmentFallback={developmentFallback}
              onChanged={loadActiveSchedule}
              onViewMySchedule={() => navigate("manage-schedule")}
              view={scheduleView}
              setView={setScheduleView}
              showPastDays={showPastDays}
              historyStart={scheduleState.windowStart ?? undefined}
              historyLoading={scheduleState.historyLoading}
              hasEarlier={scheduleState.hasEarlier}
              onEarlier={() => {
                if (historyStart) setHistoryStart(addDaysToIsoDate(historyStart, -14));
              }}
              onShowPastDaysChange={show => {
                if (show && !historyStart) {
                  const today = todayInTimezone(scheduleState.timezone);
                  const lastDay = scheduleState.activeSchedule?.days.at(-1)?.dateValue;
                  setHistoryStart(addDaysToIsoDate(lastDay && lastDay < today ? lastDay : today, -14));
                }
                setShowPastDays(show);
              }}
            />
          )}
          {(activeTab === "manage-schedule" || activeTab === "shift-board") && !screens && (
            chunkFailed
              ? <button type="button" className="min-h-11 px-4 font-bold text-cyan-700" onClick={() => setChunkFailed(false)}>
                  Unable to load shifts. Retry
                </button>
              : <p role="status" className="p-4 text-sm font-bold text-slate-500">Loading shifts...</p>
          )}
          {activeTab === "manage-schedule" && screens && (
            <screens.ManageScheduleScreen
              authContext={authContext}
              loading={scheduleState.loading || scheduleState.personalLoading}
              error={scheduleState.error}
              schedule={scheduleState.ownSchedule}
              timezone={scheduleState.timezone}
              developmentFallback={developmentFallback}
              onChanged={loadActiveSchedule}
            />
          )}
          {activeTab === "time-card" && (
            <section className="rounded-3xl bg-white p-5 shadow-soft">
              <h2 className="text-2xl font-black text-hospital-ink">Time Card</h2>
              <div className="mt-5 grid gap-3">
                <button className="min-h-16 rounded-2xl bg-cyan-50 p-5 text-left font-extrabold text-cyan-800" onClick={() => navigate("shift-board")}>Cover Switch</button>
                <a className="min-h-16 rounded-2xl bg-cyan-50 p-5 font-extrabold text-cyan-800" href="/etime">Enter Exception</a>
              </div>
            </section>
          )}
          {activeTab === "shift-board" && screens && (
            <screens.ShiftBoardScreen
              authContext={authContext}
              schedule={scheduleState.ownSchedule}
              timezone={scheduleState.timezone}
              loading={scheduleState.loading || scheduleState.personalLoading}
              error={scheduleState.error}
              developmentFallback={developmentFallback}
              onChanged={loadActiveSchedule}
            />
          )}
          {activeTab === "gossip" && (
            <GossipBoard authContext={authContext} developmentFallback={developmentFallback} />
          )}
          {activeTab === "staff" && (
            <div className="space-y-4">
              <StaffDirectory authContext={authContext} developmentFallback={developmentFallback} directory={directory} />
            </div>
          )}
        </div>
      </main>
      {settingsOpen && (
        <MySettings
          authContext={authContext}
          developmentFallback={developmentFallback}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <BottomNavigation activeTab={activeTab} onTabChange={navigate} canAccessIcu={canViewIcuCommandCenter(authContext)} />
    </>
  );
}
