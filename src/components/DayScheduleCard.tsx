import { memo, useMemo } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StaffTypeBadge } from "@/components/StaffTypeBadge";
import { StatusChip } from "@/components/StatusChip";
import type { ScheduleDay, ScheduleEntry, ShiftPost } from "@/data/mockSchedule";
import { standardShiftTimes } from "@/lib/schedule/supabase-schedule";

export type ScheduleShiftFilter = "all" | "day" | "night";
export type AvailabilityTarget = {
  shift_date: string;
  shift_type: string;
  shift_start: string;
  shift_end: string;
};

type DayScheduleCardProps = {
  day: ScheduleDay;
  expanded: boolean;
  shiftFilter: ScheduleShiftFilter;
  shiftNotes?: Record<string, string>;
  availabilityByShift?: Record<string, string>;
  availabilitySaving?: boolean;
  onToggleAvailability?: (target: AvailabilityTarget, activeOverrideId?: string) => void;
  onToggle?: () => void;
  onToggleDay?: (day: string) => void;
};

function hasCoverageRequest(entry: ScheduleEntry, coverageRequestEntries: ScheduleEntry[]) {
  return coverageRequestEntries.some(
    (item) => item.staffName === entry.staffName && item.shiftTime === entry.shiftTime
  );
}

function getShiftCategory(item: { shiftTime: string; shiftCategory?: "day" | "night" }) {
  if (item.shiftCategory) {
    return item.shiftCategory;
  }

  return item.shiftTime.startsWith("18:") || item.shiftTime.startsWith("19:") ? "night" : "day";
}

function isCountableRtStaffEntry(entry: ScheduleEntry) {
  const operationalRole = entry.operationsRole ?? "none";
  const isRtEmploymentType = entry.staffType === "Full-time" || entry.staffType === "Per diem";

  return isRtEmploymentType && operationalRole === "none";
}

function countsByShift(entries: ScheduleEntry[], rtOnly: boolean) {
  const counts = { day: 0, night: 0, all: 0 };
  for (const entry of entries) {
    if (rtOnly && !isCountableRtStaffEntry(entry)) continue;
    counts[getShiftCategory(entry)] += 1;
    counts.all += 1;
  }
  return counts;
}

function StaffScheduleRow({
  entry,
  variant,
  coverageRequested,
  posts,
  note
}: {
  entry: ScheduleEntry;
  variant: "scheduled" | "available";
  coverageRequested?: boolean;
  posts?: ShiftPost[];
  note?: string;
}) {
  const isAide = entry.operationsRole === "aide";
  const background =
    isAide
      ? "border-pink-100 bg-pink-50/90"
      : variant === "scheduled"
      ? "border-sky-100 bg-sky-50/90"
      : "border-emerald-100 bg-emerald-50/90";
  const showChips = coverageRequested || Boolean(posts?.length) || variant === "available" || entry.selfAdded;

  return (
    <div className={`rounded-2xl border px-3 py-2 ${background}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1 text-sm font-extrabold leading-5 text-hospital-ink">
            {entry.isShiftLead && (
              <span
                title="Shift Lead"
                aria-label="Shift Lead"
                className="inline-grid h-5 w-5 place-items-center rounded-full bg-amber-50 text-[12px] leading-none shadow-sm"
              >
                👑
              </span>
            )}
            <span>{entry.staffName}</span>
            {entry.coworkerTitles?.map((title) => (
              <span
                key={title.title}
                title={title.label}
                aria-label={title.label}
                className="inline-grid h-5 w-5 place-items-center rounded-full bg-white/75 text-[11px] leading-none shadow-sm"
              >
                {title.icon}
              </span>
            ))}
          </p>
          <p className="mt-0.5 text-xs font-semibold text-slate-500">{entry.shiftTime}</p>
        </div>
        <StaffTypeBadge staffType={entry.staffType} compact isAide={isAide} />
      </div>

      {showChips && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {variant === "available" && <StatusChip status="Available" compact />}
          {entry.selfAdded && <StatusChip status="Self-added" compact />}
          {coverageRequested && <StatusChip status="Coverage Requested" compact />}
          {posts?.map((post) => (
            <StatusChip
              key={post.id}
              status={post.status}
              intensity={post.coverageIntensity}
              compact
            />
          ))}
        </div>
      )}

      {posts?.map((post) => (
        <p key={`${post.id}-note`} className="mt-1 text-xs font-semibold leading-4 text-slate-600">
          {post.description}
        </p>
      ))}

      {coverageRequested && (
        <p className="mt-1 text-xs font-semibold leading-4 text-slate-600">
          Coverage requested for this shift.
        </p>
      )}

      {note && (
        <p className="mt-2 rounded-xl bg-white/70 px-2.5 py-2 text-xs font-semibold leading-4 text-slate-600">
          {note}
        </p>
      )}
    </div>
  );
}

function ShiftAlertRow({ post }: { post: ShiftPost }) {
  return (
    <div
      className={`rounded-2xl border px-3 py-2 ${
        post.coverageIntensity === "critical"
          ? "border-red-200 bg-red-50"
          : "border-amber-200 bg-amber-50"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip status="Short Shift" intensity={post.coverageIntensity} compact />
        <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
          {post.shiftTime}
        </span>
      </div>
      <p className="mt-1 text-xs font-bold leading-4 text-slate-700">{post.description}</p>
    </div>
  );
}

function ShiftGroup({
  day,
  title,
  shiftCategory,
  scheduledRtCount,
  availableRtCount,
  shiftNotes,
  availabilityByShift,
  availabilitySaving,
  onToggleAvailability
}: {
  day: ScheduleDay;
  title: string;
  shiftCategory: "day" | "night";
  scheduledRtCount: number;
  availableRtCount: number;
  shiftNotes?: Record<string, string>;
  availabilityByShift?: Record<string, string>;
  availabilitySaving?: boolean;
  onToggleAvailability?: (target: AvailabilityTarget, activeOverrideId?: string) => void;
}) {
  const scheduled = day.scheduled.filter((entry) => getShiftCategory(entry) === shiftCategory);
  const available = day.available.filter((entry) => getShiftCategory(entry) === shiftCategory);
  const shiftPosts = day.shiftPosts.filter((post) => getShiftCategory(post) === shiftCategory);
  const shiftAlerts = shiftPosts.filter((post) => post.scope === "shift" && post.status === "Short Shift");
  // Keep the original shift target even when the displayed Lead has different hours.
  const availabilityTarget = getAvailabilityTarget(day, shiftCategory, [...scheduled, ...available]);
  const activeAvailabilityOverrideId = availabilityTarget
    ? availabilityByShift?.[availabilityKey(availabilityTarget)]
    : undefined;
  scheduled.sort((a, b) => Number(Boolean(b.isShiftLead)) - Number(Boolean(a.isShiftLead)));

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-extrabold text-slate-800">{title}</h4>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-500">
          {scheduledRtCount} scheduled / {availableRtCount} available
        </span>
      </div>

      {shiftAlerts.map((post) => (
        <ShiftAlertRow key={post.id} post={post} />
      ))}

      <div className="space-y-2">
        {scheduled.map((entry) => {
          const coverageRequested = hasCoverageRequest(entry, day.coverageRequests);
          const employeePosts = shiftPosts.filter(
            (post) =>
              post.scope === "employee" &&
              (post.targetStaffProfileId
                ? post.targetStaffProfileId === entry.staffProfileId
                : post.targetStaffName === entry.staffName) &&
              (post.status === "Switch Requested" || post.status === "Coverage Requested" || post.status === "Wants Off")
          );
          const note = shiftNotes?.[`${entry.staffName}-${day.day}-${entry.shiftTime}`];

          return (
            <StaffScheduleRow
              key={entry.id ?? `${entry.staffName}-${entry.shiftTime}-scheduled`}
              entry={entry}
              variant="scheduled"
              coverageRequested={coverageRequested}
              posts={employeePosts}
              note={note}
            />
          );
        })}

        {available.map((entry) => (
          <StaffScheduleRow
            key={`${entry.id}-available`}
            entry={entry}
            variant="available"
          />
        ))}
      </div>

      {availabilityTarget && onToggleAvailability && (
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-2.5">
          <button
            type="button"
            onClick={() => onToggleAvailability(availabilityTarget, activeAvailabilityOverrideId)}
            disabled={availabilitySaving}
            className={`min-h-10 w-full rounded-2xl px-3 text-sm font-extrabold disabled:cursor-not-allowed disabled:opacity-60 ${
              activeAvailabilityOverrideId
                ? "border border-emerald-200 bg-white text-emerald-700"
                : "bg-emerald-600 text-white shadow-sm shadow-emerald-900/10"
            }`}
          >
            {activeAvailabilityOverrideId ? "Remove My Availability" : "Add Myself Available"}
          </button>
          <p className="mt-2 px-1 text-xs font-bold leading-4 text-emerald-900">
            Self-reported availability.
          </p>
        </div>
      )}
    </section>
  );
}

function availabilityKey(target: AvailabilityTarget) {
  return `${target.shift_date}|${target.shift_type}|${target.shift_start.slice(0, 5)}|${target.shift_end.slice(0, 5)}`;
}

function getAvailabilityTarget(
  day: ScheduleDay,
  shiftCategory: "day" | "night",
  entries: ScheduleEntry[]
): AvailabilityTarget | null {
  const entry = entries.find(
    (item) => item.shiftDate && item.shiftType && item.shiftStart && item.shiftEnd
  );

  if (entry?.shiftDate && entry.shiftType && entry.shiftStart && entry.shiftEnd) {
    return {
      shift_date: entry.shiftDate,
      shift_type: entry.shiftType,
      shift_start: entry.shiftStart,
      shift_end: entry.shiftEnd
    };
  }

  if (!day.dateValue) {
    return null;
  }

  return shiftCategory === "night"
    ? {
        shift_date: day.dateValue,
        shift_type: "night_shift",
        shift_start: standardShiftTimes.night_shift?.shift_start ?? "18:30",
        shift_end: standardShiftTimes.night_shift?.shift_end ?? "07:00"
      }
    : {
        shift_date: day.dateValue,
        shift_type: "day_shift",
        shift_start: standardShiftTimes.day_shift?.shift_start ?? "06:30",
        shift_end: standardShiftTimes.day_shift?.shift_end ?? "19:00"
      };
}

function getDayAlertPosts(posts: ShiftPost[]) {
  const alertKeys = new Set<string>();

  return posts.filter((post) => {
    const key = post.status === "Short Shift" ? `${post.status}-${post.coverageIntensity}` : post.status;

    if (alertKeys.has(key)) {
      return false;
    }

    alertKeys.add(key);
    return true;
  });
}

function shouldShowShift(
  shiftFilter: ScheduleShiftFilter,
  item: { shiftTime: string; shiftCategory?: "day" | "night" }
) {
  if (shiftFilter === "all") {
    return true;
  }

  return getShiftCategory(item) === shiftFilter;
}

export const DayScheduleCard = memo(function DayScheduleCard({
  day,
  expanded,
  shiftFilter,
  shiftNotes,
  availabilityByShift,
  availabilitySaving,
  onToggleAvailability,
  onToggle,
  onToggleDay
}: DayScheduleCardProps) {
  const counts = useMemo(() => ({
    scheduled: countsByShift(day.scheduled, true),
    available: countsByShift(day.available, true),
    coverage: countsByShift(day.coverageRequests, false)
  }), [day]);
  const alertPosts = useMemo(
    () => getDayAlertPosts(day.shiftPosts.filter((post) => shouldShowShift(shiftFilter, post))),
    [day.shiftPosts, shiftFilter]
  );
  const shiftSubtitle =
    shiftFilter === "all"
      ? "Day + Night"
      : shiftFilter === "day"
        ? "Day Shift 06:30-19:00"
        : "Night Shift 18:30-07:00";

  return (
    <article className="overflow-hidden rounded-2xl border border-white bg-white/95 shadow-soft">
      <button
        type="button"
        onClick={onToggleDay ? () => onToggleDay(day.day) : onToggle}
        className="flex w-full items-start justify-between gap-3 p-4 text-left"
        aria-expanded={expanded}
      >
        <div className="min-w-0">
          <h2 className="text-xl font-black text-hospital-ink">{day.day}</h2>
          <p className="mt-0.5 text-xs font-extrabold uppercase tracking-wide text-cyan-700">
            {shiftSubtitle}
          </p>
          <p className="mt-1 text-sm font-semibold leading-5 text-slate-500">
            {counts.scheduled[shiftFilter]} scheduled - {counts.available[shiftFilter]} available -{" "}
            {counts.coverage[shiftFilter]} coverage requested
          </p>
          <span className="mt-2 inline-flex text-xs font-extrabold text-cyan-700">
            {expanded ? "View less" : "View more"}
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-slate-600">
            {expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
          </span>
          <div className="flex max-w-28 flex-wrap justify-end gap-1">
            {alertPosts.map((post) => (
              <StatusChip
                key={`${post.id}-${post.status}`}
                status={post.status}
                intensity={post.coverageIntensity}
                compact
              />
            ))}
          </div>
        </div>
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-slate-100 p-3.5">
          {shiftFilter !== "night" && (
            <ShiftGroup
              day={day}
              title="Day Shift 06:30-19:00"
              shiftCategory="day"
              scheduledRtCount={counts.scheduled.day}
              availableRtCount={counts.available.day}
              shiftNotes={shiftNotes}
              availabilityByShift={availabilityByShift}
              availabilitySaving={availabilitySaving}
              onToggleAvailability={onToggleAvailability}
            />
          )}
          {shiftFilter !== "day" && (
            <ShiftGroup
              day={day}
              title="Night Shift 18:30-07:00"
              shiftCategory="night"
              scheduledRtCount={counts.scheduled.night}
              availableRtCount={counts.available.night}
              shiftNotes={shiftNotes}
              availabilityByShift={availabilityByShift}
              availabilitySaving={availabilitySaving}
              onToggleAvailability={onToggleAvailability}
            />
          )}
        </div>
      )}
    </article>
  );
});
