"use client";

import { useEffect, useMemo, useState } from "react";
import type { ShiftPost } from "@/data/mockSchedule";
import { timeZoneParts, wallTimeToIso } from "@/lib/time/zoned-date-time";

function localDate(timezone: string) {
  const { year, month, day } = timeZoneParts(new Date(), timezone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function useCurrentCoveragePosts(posts: ShiftPost[], timezone: string) {
  const [today, setToday] = useState(() => localDate(timezone));

  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const date = localDate(timezone);
      setToday(date);
      // A department day can last 23 or 25 hours. Resolve the next calendar
      // midnight in the department's zone rather than adding 24 hours.
      const tomorrow = new Date(date + "T00:00:00Z");
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      const midnight = wallTimeToIso(tomorrow.toISOString().slice(0, 10), "00:00", timezone);
      const delay = midnight ? Math.max(1, Date.parse(midnight) - Date.now()) : 60_000;
      timer = window.setTimeout(refresh, delay);
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [timezone]);

  // Undated demo posts remain visible. Real posts carry the full coverage date,
  // so comparisons are independent of the display label and the browser timezone.
  return useMemo(() => posts.filter(post => !post.shiftDate || post.shiftDate >= today), [posts, today]);
}
