"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchOfficialVentCount } from "@/lib/shift-status/client-queries";
import type { OfficialVentCountUpdate } from "@/lib/shift-status/types";
import { createClient } from "@/lib/supabase/client";

export function useOfficialVentCount(departmentId: string, { pauseWhenHidden = false } = {}) {
  const [loadedUpdate, setLoadedUpdate] = useState<OfficialVentCountUpdate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const latestRequestId = useRef(0);

  const load = useCallback(
    async (showLoading = true) => {
      const requestId = latestRequestId.current + 1;
      latestRequestId.current = requestId;

      if (showLoading) {
        setLoading(true);
      }

      const supabase = createClient();
      const { data, error: loadError } = await fetchOfficialVentCount(supabase, departmentId);

      if (requestId !== latestRequestId.current) {
        return;
      }

      setLoading(false);

      if (loadError) {
        if (process.env.NODE_ENV !== "production") {
          console.error("Official vent count load failed", loadError);
        }
        setLoadedUpdate(null);
        setError("Official vent count unavailable.");
        return;
      }

      setLoadedUpdate(data);
      setError("");
    },
    [departmentId]
  );

  useEffect(() => {
    let disposed = false;
    const refresh = (initial = false) => {
      if (!disposed && (!pauseWhenHidden || document.visibilityState !== "hidden")) void load(initial);
    };
    const refreshVisible = () => refresh();
    const timer = window.setTimeout(() => refresh(true), 0);
    const interval = window.setInterval(refreshVisible, 60_000);
    if (pauseWhenHidden) document.addEventListener("visibilitychange", refreshVisible);
    const supabase = createClient();
    const channel = supabase
      .channel(pauseWhenHidden ? `employee-vent-${departmentId}-${crypto.randomUUID()}` : `official-vent-count-${departmentId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "official_vent_count_updates",
          filter: `department_id=eq.${departmentId}`
        },
        refreshVisible
      )
      .subscribe();

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(interval);
      if (pauseWhenHidden) {
        document.removeEventListener("visibilitychange", refreshVisible);
        latestRequestId.current += 1;
      }
      void supabase.removeChannel(channel);
    };
  }, [departmentId, load, pauseWhenHidden]);

  return {
    update: loadedUpdate,
    loading,
    error,
    reload: load
  };
}
