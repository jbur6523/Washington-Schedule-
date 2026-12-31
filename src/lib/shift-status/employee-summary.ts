import type { SupabaseClient } from "@supabase/supabase-js";
import type { ShiftRecordSelection } from "./reporting-window";
import type { ShiftStatusUpdate } from "./types";

export type EmployeeShiftStatus = Pick<
  ShiftStatusUpdate,
  "rts_on" | "called_in_count" | "rts_required" | "updated_at" | "updated_by_name" | "staff_profiles"
>;

export async function fetchEmployeeShiftStatus(
  supabase: SupabaseClient,
  departmentId: string,
  selection: ShiftRecordSelection,
  signal: AbortSignal
) {
  // Match latestShiftStatusFor, including its tie breakers. Shift records can be
  // updated outside their reporting window, so filter by assignment, not timestamp.
  const { data, error } = await supabase.from("shift_status_updates")
    .select("rts_on, called_in_count, rts_required, updated_at, updated_by_name, staff_profiles(display_name)")
    .eq("department_id", departmentId)
    .eq("shift_date", selection.shiftDate)
    .eq("shift_type", selection.shiftType)
    .order("updated_at", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .abortSignal(signal)
    .maybeSingle();

  return { data: data as EmployeeShiftStatus | null, error };
}
