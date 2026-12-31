import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import type { CoworkerTitleRow } from "./supabase-schedule";
import { useStaffDirectory, type StaffProfile } from "./use-staff-directory";

const db = vi.hoisted(() => ({ from: vi.fn(), profiles: vi.fn(), titles: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => db }));

const employee: AuthenticatedUserContext = {
  authUserId: "auth", profileId: "profile", staffProfileId: "me", departmentId: "department",
  departmentName: "Test", role: "staff", operationsRole: "none", displayName: "Test", hasLinkedStaffProfile: true
};
const profile: StaffProfile = {
  id: "colleague", department_id: "department", display_name: "Colleague",
  home_assignment: "day_shift", employment_type: "full_time", operations_role: "none",
  email: "staff@example.test", phone_number: "5550100", preferred_contact_method: "email",
  is_active: true, account_claimed_at: "2026-01-01T00:00:00Z"
};
const titles: CoworkerTitleRow[] = [{
  id: "title", department_id: "department", owner_staff_profile_id: "me", target_staff_profile_id: "colleague",
  title: null, title_key: null, custom_title: "Mentor", custom_icon: null, is_custom: true
}];
const page = <T,>(data: T[]) => ({ data, error: null });
const refreshShared = vi.fn(async () => {});
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let visibility: DocumentVisibilityState;

function changeVisibility(state: DocumentVisibilityState) {
  visibility = state;
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
}
function contactChanged() {
  act(() => { window.dispatchEvent(new Event("washington-schedule:contact-updated")); });
}
function mount(sharedTitles?: CoworkerTitleRow[], active = true) {
  return renderHook(({ active, sharedTitles }) => useStaffDirectory(employee, active, sharedTitles, refreshShared),
    { initialProps: { active, sharedTitles } });
}

describe("employee directory session cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    db.profiles.mockResolvedValue(page([profile]));
    db.titles.mockResolvedValue(page(titles));
    db.from.mockImplementation((table: string) => {
      const read = table === "employee_staff_directory" ? db.profiles : table === "coworker_titles" ? db.titles : null;
      if (!read) throw new Error("Unexpected query " + table);
      const filters: Record<string, string> = {};
      const query = {
        select: () => query, order: () => query, range: () => query,
        eq(field: string, value: string) { filters[field] = value; return query; },
        abortSignal: (signal: AbortSignal) => read(filters, signal)
      };
      return query;
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("loads only on opening Staff and reuses complete shared titles, including an empty collection", async () => {
    const { result, rerender } = mount([], false);
    expect(db.from).not.toHaveBeenCalled();
    rerender({ active: true, sharedTitles: [] });
    await tick();
    expect(result.current.titles).toEqual([]);
    expect(db.profiles).toHaveBeenCalledExactlyOnceWith({ department_id: "department" }, expect.any(AbortSignal));
    act(() => { result.current.setDirectoryFilter("night_shift"); });
    rerender({ active: false, sharedTitles: titles });
    await tick(15_000);
    rerender({ active: true, sharedTitles: titles });
    expect(result.current.loading).toBe(false);
    expect(result.current.directoryFilter).toBe("night_shift");
    expect(result.current.titles).toBe(titles);
    expect(db.titles).not.toHaveBeenCalled();
    expect(db.profiles).toHaveBeenCalledTimes(1);
  });

  it("loads a direct Staff link and owner titles in parallel, without waiting for titles to display profiles", async () => {
    let complete!: (value: ReturnType<typeof page<CoworkerTitleRow>>) => void;
    db.titles.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const { result } = mount();
    await tick();
    expect(db.titles).toHaveBeenCalledExactlyOnceWith({
      department_id: "department", owner_staff_profile_id: "me"
    }, expect.any(AbortSignal));
    expect(result.current.loading).toBe(false);
    expect(result.current.profiles).toEqual([profile]);
    expect(result.current.titles).toBeUndefined();
    await act(async () => { complete(page(titles)); });
    expect(result.current.titles).toEqual(titles);
    await act(async () => { await result.current.refreshTitles(); });
    expect(db.titles).toHaveBeenCalledTimes(2);
    expect(db.profiles).toHaveBeenCalledTimes(1);
    expect(refreshShared).not.toHaveBeenCalled();
  });

  it("masks all contact fields on unclaimed profiles without changing the source or claimed rows", async () => {
    const unclaimed = { ...profile, id: "unclaimed", account_claimed_at: null };
    db.profiles.mockResolvedValueOnce(page([unclaimed, profile]));
    const { result } = mount(titles);
    await tick();
    expect(result.current.profiles).toEqual([
      { ...unclaimed, phone_number: null, email: null, preferred_contact_method: null }, profile
    ]);
    expect(unclaimed.email).toBe(profile.email);
  });

  it("never begins a directory or title read when first mounted in the background", async () => {
    visibility = "hidden";
    const { result } = mount();
    await tick(120_000);
    expect(db.from).not.toHaveBeenCalled();
    changeVisibility("visible");
    await tick();
    expect(result.current.profiles).toEqual([profile]);
    expect(db.titles).toHaveBeenCalledTimes(1);
  });

  it("clears contacts and local titles when hidden and refreshes on return", async () => {
    const { result } = mount();
    await tick();
    changeVisibility("hidden");
    expect(result.current.profiles).toEqual([]);
    expect(result.current.titles).toBeUndefined();
    await tick(65_000);
    expect(db.profiles).toHaveBeenCalledTimes(1);
    changeVisibility("visible");
    await tick();
    expect(db.profiles).toHaveBeenCalledTimes(2);
    expect(db.titles).toHaveBeenCalledTimes(2);
  });

  it("invalidates on contact changes, ignores late rows and avoids reads on other tabs", async () => {
    let finish!: (value: ReturnType<typeof page<StaffProfile>>) => void;
    db.profiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = mount(titles);
    await tick();
    const signal: AbortSignal = db.profiles.mock.calls[0][1];
    contactChanged();
    await tick();
    expect(signal.aborted).toBe(true);
    await act(async () => { finish(page([{ ...profile, display_name: "Stale" }])); });
    expect(result.current.profiles).toEqual([profile]);
    rerender({ active: false, sharedTitles: titles });
    contactChanged();
    expect(result.current.profiles).toEqual([]);
    expect(db.profiles).toHaveBeenCalledTimes(2);
    rerender({ active: true, sharedTitles: titles });
    await tick();
    expect(db.profiles).toHaveBeenCalledTimes(3);
  });

  it("expires after 60 seconds without extending the deadline across visits or shared title updates", async () => {
    const { result, rerender, unmount } = mount(titles);
    await tick();
    await tick(40_000);
    rerender({ active: false, sharedTitles: titles });
    await tick(10_000);
    rerender({ active: true, sharedTitles: [...titles] });
    await tick(9_999);
    expect(db.profiles).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(db.profiles).toHaveBeenCalledTimes(2);
    expect(refreshShared).toHaveBeenCalledTimes(1);
    rerender({ active: false, sharedTitles: titles });
    await tick(60_000);
    expect(result.current.profiles).toEqual([]);
    expect(db.profiles).toHaveBeenCalledTimes(2);
    expect(refreshShared).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops contacts on failed schedule verification and requires a fresh directory read", async () => {
    const { result, rerender } = renderHook(
      ({ active, failed }) => useStaffDirectory(employee, active, titles, refreshShared, failed),
      { initialProps: { active: true, failed: false } }
    );
    await tick();
    expect(result.current.profiles).toEqual([profile]);
    rerender({ active: false, failed: true });
    await tick();
    expect(result.current.profiles).toEqual([]);
    db.profiles.mockResolvedValueOnce(page([]));
    rerender({ active: true, failed: true });
    await tick();
    expect(db.profiles).toHaveBeenCalledTimes(2);
    expect(result.current.profiles).toEqual([]);
  });

  it("discards expired contacts when the employee leaves during a renewal", async () => {
    const { result, rerender } = mount(titles);
    await tick();
    db.profiles.mockReturnValueOnce(new Promise(() => {}));
    await tick(60_000);
    rerender({ active: false, sharedTitles: titles });
    await tick();
    expect(result.current.profiles).toEqual([]);
    expect(db.profiles.mock.calls[1][1].aborted).toBe(true);
    rerender({ active: true, sharedTitles: titles });
    await tick();
    expect(db.profiles).toHaveBeenCalledTimes(3);
    expect(result.current.profiles).toEqual([profile]);
  });

  it("does not rearm a zero-delay timer when titles change during an expired profile refresh", async () => {
    const { result, rerender } = mount(titles);
    await tick();
    let finish!: (value: ReturnType<typeof page<StaffProfile>>) => void;
    db.profiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await tick(60_000);
    rerender({ active: true, sharedTitles: [...titles] });
    await tick(1_000);
    expect(db.profiles).toHaveBeenCalledTimes(2);
    expect(refreshShared).toHaveBeenCalledTimes(1);
    await act(async () => { finish(page([{ ...profile, display_name: "Updated" }])); });
    expect(result.current.profiles[0].display_name).toBe("Updated");
    await tick(59_999);
    expect(db.profiles).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(db.profiles).toHaveBeenCalledTimes(3);
  });

  it("retries a directory error after five seconds without unnecessarily refreshing shared titles", async () => {
    db.profiles.mockResolvedValueOnce({ data: null, error: { message: "Temporary failure" } });
    const { result } = mount(titles);
    await tick();
    expect(result.current.error).toMatch(/unable to load staff/i);
    expect(result.current.profiles).toEqual([]);
    await tick(4_999);
    expect(db.profiles).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(result.current.error).toBe("");
    expect(result.current.profiles).toEqual([profile]);
    expect(refreshShared).not.toHaveBeenCalled();
  });

  it("retains profiles after a title error and distinguishes unavailable titles from an empty list", async () => {
    db.titles.mockResolvedValueOnce({ data: null, error: { message: "Temporary failure" } });
    const { result } = mount();
    await tick();
    expect(result.current.profiles).toEqual([profile]);
    expect(result.current.titles).toBeNull();
    expect(result.current.error).toMatch(/coworker titles/i);
    await act(async () => { await result.current.refreshTitles(); });
    expect(result.current.error).toBe("");
    expect(result.current.titles).toEqual(titles);
  });
});
