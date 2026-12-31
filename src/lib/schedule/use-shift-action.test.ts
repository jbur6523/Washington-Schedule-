import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShiftRequestRow } from "./supabase-schedule";
import { sendOfferNotification, useShiftAction } from "./use-shift-action";

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
  response: vi.fn()
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => db }));

const request = { id: "request", updated_at: "2030-08-12T05:11:09.652351Z" } as ShiftRequestRow;
const post = {
  kind: "post" as const, departmentId: "dept", versionId: "version", shiftId: "override-mine",
  types: ["coverage_requested" as const, "switch_requested" as const]
};

function setup() {
  const refresh = vi.fn(async () => {});
  const success = vi.fn();
  const error = vi.fn();
  const { result } = renderHook(() => useShiftAction(refresh, success, error));
  return { result, refresh, success, error };
}

describe("employee request actions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    db.rpc.mockReturnValue({ abortSignal: db.response });
    db.from.mockReturnValue({ insert: db.insert });
    db.insert.mockReturnValue({ abortSignal: db.response });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("submits Both in one transaction and keeps a double tap blocked through reconciliation", async () => {
    const { result, refresh, success } = setup();
    let finish!: () => void;
    refresh.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    db.response.mockResolvedValue({ data: ["coverage", "switch"], error: null });
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.submit(post, "Saved", "Failed");
      await result.current.submit(post, "Saved", "Failed");
    });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledWith("post_shift_requests", expect.objectContaining({
      target_department_id: "dept", expected_version_id: "version", request_types: post.types,
      target_override_id: "mine", target_entry_id: null, manual_date: null,
      expected_inactive: {}, retry_key: expect.any(String)
    }));
    expect(success).toHaveBeenLastCalledWith("Saved");
    expect(refresh).toHaveBeenCalledWith("requests");
    expect(result.current.pending).toBe(post);
    await act(async () => { finish(); await first; });
    expect(result.current.pending).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });

  it("retains the retry key after an uncertain manual post, changing it when the intent changes", async () => {
    const { result, refresh, error } = setup();
    const manual = {
      ...post, shiftId: undefined, manual: {
        shift_date: "2030-09-19", shift_type: "day_shift" as const, shift_start: "06:30", shift_end: "19:00"
      }
    };
    db.response.mockRejectedValue(new Error("Network unavailable"));
    for (const intent of [manual, manual, { ...manual, note: "updated" }]) {
      await act(async () => { await result.current.submit(intent, "Saved", "Failed"); });
    }
    expect(error).toHaveBeenLastCalledWith(expect.stringMatching(/unable to confirm/i));
    expect(refresh).toHaveBeenCalledWith("overrides");
    const keys = db.rpc.mock.calls.map(([, args]) => args.retry_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(db.rpc.mock.calls[0][1]).toMatchObject({
      manual_date: "2030-09-19", manual_type: "day_shift", manual_start: "06:30", manual_end: "19:00",
      target_entry_id: null, target_override_id: null
    });
  });

  it("keeps the full timestamp for stale cancel detection and rejects a missing result", async () => {
    const { result, refresh, error, success } = setup();
    db.response.mockResolvedValue({ data: null, error: { code: "40001" } });
    await act(async () => { await result.current.submit({ kind: "cancel", request }, "Saved", "Changed"); });
    expect(db.rpc).toHaveBeenCalledWith("cancel_shift_request", {
      target_request_id: request.id, expected_updated_at: request.updated_at
    });
    expect(success).not.toHaveBeenCalledWith("Saved");
    expect(error).toHaveBeenLastCalledWith("Changed");
    expect(refresh).toHaveBeenCalledWith("requests");
  });

  it("treats a newly observed inactive revision as a different posting intent", async () => {
    const { result } = setup();
    db.response.mockRejectedValue(new Error("No confirmation"));
    for (const revision of ["2030-08-12T05:11:09.652351Z", "2030-08-12T05:11:09.652352Z"]) {
      await act(async () => {
        await result.current.submit({ ...post, inactiveRevisions: { old: revision } }, "Saved", "Failed");
      });
    }
    expect(db.rpc.mock.calls[0][1].retry_key).not.toBe(db.rpc.mock.calls[1][1].retry_key);
  });

  it("shows the committed decision even if notification delivery is blocked, then reports delivery failure separately", async () => {
    const { result, refresh, success, error } = setup();
    db.response.mockResolvedValue({ data: "offer", error: null });
    let respond!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValue(new Promise(resolve => { respond = resolve; }));
    await act(async () => {
      await result.current.submit({ kind: "respond", offerId: "offer", status: "accepted" }, "Accepted", "Failed");
    });
    expect(success).toHaveBeenLastCalledWith("Accepted");
    expect(refresh).toHaveBeenCalledWith("offers");
    expect(result.current.pending).toBeNull();
    await act(async () => { respond(new Response(null, { status: 409 })); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalledWith("Failed");
    expect(result.current.deliveryWarning).toMatch(/notification/i);
  });

  it("keeps duplicate offers from notifying and passes the selected shift and revision", async () => {
    const { result } = setup();
    db.response.mockResolvedValue({ data: { id: "offer", created: false }, error: null });
    await act(async () => {
      await result.current.submit({ kind: "offer", offerType: "switch", request, shiftId: "entry" }, "Saved", "Failed");
    });
    expect(db.rpc).toHaveBeenCalledWith("submit_shift_offer", expect.objectContaining({
      target_entry_id: "entry", target_override_id: null, target_request_id: request.id,
      expected_updated_at: request.updated_at, offer_kind: "switch", manual_date: null
    }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries notification transport once without repeating a mutation", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(Response.json({ notification: { sent: 1 } }));
    await expect(sendOfferNotification({ offer_id: "id", event_type: "coverage_offer_created" })).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("refreshes sent flags after a Short Shift offer without a request notification", async () => {
    const { result, refresh } = setup();
    db.response.mockResolvedValue({ error: null });
    await act(async () => {
      await result.current.submit({
        kind: "short", departmentId: "dept", staffId: "me", shortageId: "short", note: ""
      }, "Saved", "Failed");
    });
    expect(db.from).toHaveBeenCalledWith("coverage_offers");
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ shift_shortage_id: "short", status: "offered" }));
    expect(refresh).toHaveBeenCalledWith("offers");
    expect(fetch).not.toHaveBeenCalled();
  });
});
