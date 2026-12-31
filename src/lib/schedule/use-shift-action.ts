"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { ScheduleEntryRow, ShiftRequestRow, ShiftRequestType } from "./supabase-schedule";

export type ScheduleChanged = (kind?: "requests" | "offers" | "overrides" | "shortages") => Promise<void>;
type ManualShift = Pick<ScheduleEntryRow, "shift_date" | "shift_type" | "shift_start" | "shift_end">;
type ShiftTarget = { shiftId?: string; manual?: ManualShift; note?: string };
type ShiftAction =
  | ({
      kind: "post"; departmentId: string; versionId: string;
      types: ShiftRequestType[]; inactiveRevisions?: Record<string, string>
    } & ShiftTarget)
  | { kind: "cancel"; request: ShiftRequestRow }
  | ({ kind: "offer"; request: ShiftRequestRow; offerType: "coverage" | "switch" } & ShiftTarget)
  | { kind: "respond"; offerId: string; status: "accepted" | "declined" }
  | { kind: "short"; departmentId: string; staffId: string; shortageId: string; note: string };

type Notification = {
  offer_id: string;
  event_type: "coverage_offer_created" | "switch_offer_created" | "offer_accepted" | "offer_declined";
};

// The endpoint authorizes the event and deduplicates by recipient, type and offer.
// Retry only delivery on a transport/server failure, never the shift action.
export async function sendOfferNotification(event: Notification) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch("/api/notifications/offer-events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
        keepalive: true,
        signal: controller.signal
      });
      if (response.ok) {
        const result = await response.json();
        return Boolean(result.notification?.skipped || result.notification?.sent > 0);
      }
      if (response.status < 500) return false;
    } catch {
      // A missing response may follow a committed notification event.
    } finally {
      window.clearTimeout(timeout);
    }
  }
  return false;
}

function targetFields({ shiftId, manual }: ShiftTarget) {
  const isOverride = shiftId?.startsWith("override-");
  return {
    target_entry_id: !isOverride && shiftId ? shiftId : null,
    target_override_id: isOverride ? shiftId?.slice("override-".length) : null,
    manual_date: manual?.shift_date ?? null,
    manual_type: manual?.shift_type ?? null,
    manual_start: manual?.shift_start ?? null,
    manual_end: manual?.shift_end ?? null
  };
}

function requestFields(request: ShiftRequestRow) {
  return { target_request_id: request.id, expected_updated_at: request.updated_at };
}

export function cancelShiftRequest(request: ShiftRequestRow) {
  return createClient().rpc("cancel_shift_request", requestFields(request));
}

type Retry = { signature: string; key: string };

async function execute(action: ShiftAction, retry: { current: Retry | null }, signal: AbortSignal) {
  const client = createClient();
  function retryKey(fields: object) {
    const signature = JSON.stringify(fields);
    if (retry.current?.signature !== signature) {
      retry.current = { signature, key: crypto.randomUUID() };
    }
    return retry.current.key;
  }

  if (action.kind === "post") {
    const args = {
      target_department_id: action.departmentId,
      expected_version_id: action.versionId,
      expected_inactive: action.inactiveRevisions ?? {},
      request_types: action.types,
      ...targetFields(action),
      request_note: action.note?.trim() || null
    };
    const { data, error } = await client.rpc("post_shift_requests", {
      ...args, retry_key: retryKey(args)
    }).abortSignal(signal);
    if (error || !data?.length) throw error;
  } else if (action.kind === "cancel") {
    const { data, error } = await cancelShiftRequest(action.request).abortSignal(signal);
    if (error || data !== action.request.id) throw error;
  } else if (action.kind === "short") {
    const { error } = await client.from("coverage_offers").insert({
      department_id: action.departmentId,
      shift_request_id: null,
      shift_shortage_id: action.shortageId,
      offered_by_staff_profile_id: action.staffId,
      status: "offered",
      note: action.note.trim() || null
    }).abortSignal(signal);
    if (error) throw error;
  } else if (action.kind === "offer") {
    const args = {
      ...requestFields(action.request),
      offer_kind: action.offerType,
      ...targetFields(action),
      offer_note: action.note?.trim() || null
    };
    const { data, error } = await client.rpc("submit_shift_offer", {
      ...args, retry_key: retryKey(args)
    }).abortSignal(signal);
    if (error || !data?.id) throw error;
    if (data.created) {
      return {
        offer_id: data.id as string,
        event_type: action.offerType === "coverage" ? "coverage_offer_created" : "switch_offer_created"
      } satisfies Notification;
    }
  } else {
    const { data, error } = await client.rpc("respond_to_shift_request_offer", {
      target_offer_id: action.offerId,
      response_status: action.status
    }).abortSignal(signal);
    if (error || data !== action.offerId) throw error;
    return {
      offer_id: action.offerId,
      event_type: action.status === "accepted" ? "offer_accepted" : "offer_declined"
    } satisfies Notification;
  }
}

export function useShiftAction(
  onChanged: ScheduleChanged,
  setSuccess: (message: string) => void,
  setError: (message: string) => void
) {
  const locked = useRef(false);
  const retry = useRef<Retry | null>(null);
  const [pending, setPending] = useState<ShiftAction | null>(null);
  const [deliveryWarning, setDeliveryWarning] = useState("");

  async function submit(action: ShiftAction, success: string, failure: string, onSaved?: () => void) {
    // React may not have painted the disabled button yet on a second tap.
    if (locked.current) return;
    locked.current = true;
    setPending(action);
    setError("");
    setSuccess("");
    setDeliveryWarning("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    try {
      const event = await execute(action, retry, controller.signal);
      retry.current = null;
      setSuccess(success);
      onSaved?.();
      if (event) {
        void sendOfferNotification(event).then((ok) => {
          if (!ok) setDeliveryWarning("Saved, but notification delivery could not be confirmed.");
        });
      }
    } catch (error) {
      const known = error && typeof error === "object" && "code" in error && error.code;
      setError(known ? failure : "Unable to confirm the change. Check the refreshed schedule before retrying.");
    } finally {
      window.clearTimeout(timeout);
      // On ambiguous failure, reconcile before enabling another attempt. An
      // identical intent retains its retry key until a confirmed response.
      try {
        if (action.kind === "post" && action.manual) await onChanged("overrides");
        else await onChanged(action.kind === "post" || action.kind === "cancel" ? "requests" : "offers");
      } catch {
        setError("Unable to refresh. Check the schedule before retrying.");
      } finally {
        locked.current = false;
        setPending(null);
      }
    }
  }

  return { pending, submit, deliveryWarning };
}
