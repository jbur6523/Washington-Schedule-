"use client";

import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { fetchEmployeeShiftStatus, type EmployeeShiftStatus } from "@/lib/shift-status/employee-summary";
import { reportingWindowForInstant } from "@/lib/shift-status/reporting-window";
import { useOfficialVentCount } from "@/lib/shift-status/use-official-vent-count";
import {
  formatShiftStatusNumber,
  formatShiftStatusTime,
  getStaffingStatus,
  currentShiftStatusWindow,
  rtsOnShift,
  staffingStatusLabel,
  updatedByName
} from "@/lib/shift-status/utils";

function titleStatus(update: EmployeeShiftStatus | null) {
  if (!update) {
    return "No Update";
  }

  return staffingStatusLabel(getStaffingStatus(rtsOnShift(update), update.rts_required).status);
}

function titleStatusClass(status: string) {
  if (status === "Staffed") {
    return "border-emerald-100 bg-emerald-50 text-emerald-700";
  }

  if (status === "Short") {
    return "border-rose-100 bg-rose-50 text-rose-700";
  }

  return "border-slate-100 bg-slate-50 text-slate-500";
}

function MiniStatCard({
  label,
  value,
  tone = "neutral"
}: {
  label: string;
  value: string | number;
  tone?: "cyan" | "neutral";
}) {
  const toneClass =
    tone === "cyan"
      ? "border-cyan-100 bg-cyan-50 text-cyan-700"
      : "border-slate-100 bg-white/95 text-slate-500 shadow-sm";

  return (
    <div className={`flex min-h-[3.8rem] flex-col items-center justify-center rounded-2xl border px-2 py-1.5 text-center ${toneClass}`}>
      <p className="text-[9px] font-extrabold uppercase leading-[0.7rem] tracking-normal">{label}</p>
      <p className="mt-0.5 text-lg font-black leading-none text-hospital-ink">{value}</p>
    </div>
  );
}

export function CurrentShiftStatusSummary({
  authContext,
  timezone
}: {
  authContext: AuthenticatedUserContext;
  timezone: string;
}) {
  return (
    <DepartmentShiftStatus
      key={JSON.stringify([authContext.authUserId, authContext.staffProfileId, authContext.departmentId, authContext.role, timezone])}
      departmentId={authContext.departmentId}
      timezone={timezone}
    />
  );
}

function DepartmentShiftStatus({ departmentId, timezone }: { departmentId: string; timezone: string }) {
  // Undefined means the active window has not loaded yet, null means it has no record.
  const [latest, setLatest] = useState<EmployeeShiftStatus | null>();
  const [error, setError] = useState(false);
  const { update: officialVent, error: officialVentError } = useOfficialVentCount(
    departmentId, { pauseWhenHidden: true }
  );

  useEffect(() => {
    const supabase = createClient();
    let request: AbortController | undefined;
    let windowEnds = 0;
    let timer: number;
    let disposed = false;

    const refresh = async () => {
      if (disposed) return;
      window.clearTimeout(timer);
      request?.abort();
      if (document.visibilityState === "hidden") return;
      const now = new Date();
      if (now.getTime() >= windowEnds) {
        // Follow the department's reporting rollover even on a DST transition.
        windowEnds = Date.parse(reportingWindowForInstant(now, timezone).endsAt);
        setLatest(undefined);
        setError(false);
      }
      timer = window.setTimeout(refresh, Math.min(60_000, windowEnds - now.getTime()));
      request = new AbortController();
      const { signal } = request;
      const selection = currentShiftStatusWindow(timezone, now);
      try {
        const result = await fetchEmployeeShiftStatus(supabase, departmentId, selection, signal);
        if (signal.aborted || Date.now() >= windowEnds) return;
        setLatest(result.data);
        setError(Boolean(result.error));
      } catch {
        if (!signal.aborted) setError(true);
      }
    };

    timer = window.setTimeout(refresh, 0);
    document.addEventListener("visibilitychange", refresh);
    const channel = supabase
      .channel(`staff-shift-status-${departmentId}-${crypto.randomUUID()}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_status_updates",
          filter: `department_id=eq.${departmentId}`
        },
        refresh
      )
      .subscribe();

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", refresh);
      void supabase.removeChannel(channel);
    };
  }, [departmentId, timezone]);

  if (error || officialVentError) {
    return (
      <div className="mt-2.5 border-t border-violet-100 pt-2.5">
        <p className="text-center text-xs font-black uppercase tracking-normal text-cyan-700">
          Current Shift Status {"\u00b7"} No Update
        </p>
        <p className="mt-2 text-center text-sm font-bold text-slate-500">Shift status unavailable.</p>
      </div>
    );
  }

  if (latest === undefined) {
    return (
      <div className="mt-2.5 border-t border-violet-100 pt-2.5" aria-busy="true">
        <p className="text-center text-xs font-black uppercase tracking-normal text-cyan-700">Current Shift Status</p>
      </div>
    );
  }

  const statusLabel = titleStatus(latest);
  const statusClass = titleStatusClass(statusLabel);
  return (
    <div className="mt-2.5 border-t border-violet-100 pt-2.5">
      <div className="flex flex-wrap items-center justify-center gap-1.5 text-center">
        <p className="text-xs font-black uppercase tracking-normal text-cyan-700">Current Shift Status</p>
        <span className="text-xs font-black uppercase tracking-normal text-cyan-700">{"\u00b7"}</span>
        <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-black uppercase tracking-normal ${statusClass}`}>
          {statusLabel}
        </span>
      </div>

      <div className="mt-2 flex items-stretch gap-2">
        <span className="grid w-10 shrink-0 place-items-center rounded-2xl bg-cyan-50 text-cyan-700">
          <Activity size={18} />
        </span>

        <div className="min-w-0 flex-1">
          {!latest ? (
            <p className="rounded-2xl border border-slate-100 bg-white/90 px-3 py-2.5 text-center text-sm font-bold text-slate-500 shadow-sm">
              No update has been submitted for the current shift yet.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <MiniStatCard label="ON SHIFT" value={formatShiftStatusNumber(rtsOnShift(latest))} tone="cyan" />
              <MiniStatCard label="NEEDED" value={formatShiftStatusNumber(latest.rts_required)} />
              <MiniStatCard label="VENTS" value={officialVent?.vent_count ?? "—"} />
            </div>
          )}
        </div>
      </div>

      {latest && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-center text-[11px] font-bold leading-4 text-slate-500">
          <p>Last updated: {formatShiftStatusTime(latest.updated_at, timezone)}</p>
          <span className="hidden text-slate-300 min-[390px]:inline">{"\u00b7"}</span>
          <p>Updated by: {updatedByName(latest)}</p>
        </div>
      )}
    </div>
  );
}
