import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AppClient from "@/app/app-client";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { adaptActiveSchedule, type ScheduleEntryRow, type ScheduleVersionRow, type ShiftRequestRow } from "./supabase-schedule";

const client = vi.hoisted(() => ({
  rpc: vi.fn(), refresh: vi.fn(), useActiveSchedule: vi.fn(),
  auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }
}));
vi.mock("@/lib/schedule/use-active-schedule", () => ({ useActiveSchedule: client.useActiveSchedule }));
vi.mock("@/lib/schedule/use-staff-directory", () => ({ useStaffDirectory: () => ({}) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => client }));
vi.mock("@/components/NotificationCenter", () => ({ NotificationCenter: () => null }));

const employee: AuthenticatedUserContext = {
  role: "staff", operationsRole: "none", displayName: "Staff", hasLinkedStaffProfile: true,
  authUserId: "auth", profileId: "profile", staffProfileId: "me", departmentId: "dept", departmentName: "Test"
};
const shifts: ScheduleEntryRow[] = Array.from({ length: 10 }, (_, index) => ({
  id: "e" + index, department_id: "dept", schedule_version_id: "v1", staff_profile_id: "me",
  entry_status: "scheduled", shift_type: "day_shift", shift_start: "06:30", shift_end: "19:00",
  staff_profiles: null, day_of_week: "Day" + index, shift_date: "2026-09-" + (12 + index)
}));
const request: ShiftRequestRow = {
  id: "request", department_id: "dept", staff_profile_id: "other", status: "active",
  request_type: "switch_requested", schedule_entry_id: "other-entry", user_schedule_override_id: null,
  schedule_entries: { ...shifts[6], id: "other-entry" }, staff_profiles: null, note: null,
  created_at: "2026-09-12T00:00:00Z", updated_at: "2026-09-12T00:00:00Z"
};
function setSchedule(version = "v1", current = request, inactiveRevisions: Record<string, string> = {}) {
  const ownSchedule = adaptActiveSchedule({ id: version } as ScheduleVersionRow, shifts.slice().reverse(), [], [], [current]);
  ownSchedule.inactiveRevisions = inactiveRevisions;
  client.useActiveSchedule.mockReturnValue({
    state: { ownSchedule, timezone: "America/Los_Angeles" }, refresh: client.refresh
  });
}
const board = <AppClient authContext={employee} initialTab="shift-board" />;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-18T17:00:00Z"));
  setSchedule();
});
afterEach(() => vi.useRealTimers());

it("posts Both from the first eight chronological personal shifts, including earlier dates", async () => {
  client.rpc.mockReturnValue({ abortSignal: async () => ({ error: null, data: ["request1", "request2"] }) });
  render(board);
  await act(() => vi.dynamicImportSettled());
  click("Offer Shift / Request Switch");
  const choices = screen.getAllByRole("button", { name: /^Day\d / });
  expect(choices).toHaveLength(8);
  expect(choices[0]).toHaveTextContent("Day0");
  expect(choices[7]).toHaveTextContent("Day7");
  fireEvent.click(choices[6]);
  click(/^Both /);
  await act(async () => { click("Confirm"); });
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith("post_shift_requests", expect.objectContaining({
    target_entry_id: "e6", request_types: ["coverage_requested", "switch_requested"], expected_version_id: "v1"
  }));
  expect(screen.getByText("Posted to Cover/Switch.")).toBeInTheDocument();
  expect(client.refresh).toHaveBeenCalledWith("requests");
});

it("restricts switches to Sunday through Saturday and invalidates a stale offer form", async () => {
  const { rerender } = render(board);
  await act(() => vi.dynamicImportSettled());
  click("Offer Switch");
  expect(screen.getAllByRole("button", { name: /Source: Published schedule/ })).toHaveLength(7);
  click("Add Date");
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-20" } });
  click("Send Switch Offer");
  expect(client.rpc).not.toHaveBeenCalled();
  expect(screen.getByText(/Switches must be within the same week/)).toBeInTheDocument();
  setSchedule("v1", { ...request, updated_at: "2026-09-18T17:00:01Z" });
  rerender(<AppClient authContext={employee} initialTab="shift-board" />);
  expect(screen.queryByRole("button", { name: "Send Switch Offer" })).not.toBeInTheDocument();
  expect(screen.getByText(/This post has changed/)).toBeInTheDocument();
});

it("closes a pending draft when a new publication replaces the selected version", async () => {
  const { rerender } = render(board);
  await act(() => vi.dynamicImportSettled());
  click("Offer Shift / Request Switch");
  click(/^Day6 /);
  click(/^Ask for Coverage/);
  expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
  setSchedule("v2");
  rerender(<AppClient authContext={employee} initialTab="shift-board" />);
  expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
  expect(screen.getByText(/The schedule changed/)).toBeInTheDocument();
  expect(client.rpc).not.toHaveBeenCalled();
});

it("holds the opening revisions while the board draft is visible", async () => {
  const before = { old: "2026-09-18T17:01:02.345678Z" };
  setSchedule("v1", request, before);
  const { rerender } = render(board);
  await act(() => vi.dynamicImportSettled());
  click("Offer Shift / Request Switch");
  setSchedule("v1", request, { ...before, cancelled: "2026-09-18T17:01:02.345679Z" });
  rerender(<AppClient authContext={employee} initialTab="shift-board" />);
  click(/^Day6 /);
  click(/^Ask for Coverage/);
  client.rpc.mockReturnValue({ abortSignal: async () => ({ error: { code: "P0001" } }) });
  await act(async () => { click("Confirm"); });
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith("post_shift_requests",
    expect.objectContaining({ expected_inactive: before }));
  expect(screen.getByText(/Reopen the form to check/)).toBeInTheDocument();
});

it("uses the latest rendered revisions for direct My Schedule actions", async () => {
  const { rerender } = render(<AppClient authContext={employee} initialTab="manage-schedule" />);
  await act(() => vi.dynamicImportSettled());
  const revisions = { cancelled: "2026-09-18T17:01:02.345679Z" };
  setSchedule("v1", request, revisions);
  rerender(<AppClient authContext={employee} initialTab="manage-schedule" />);
  client.rpc.mockReturnValue({ abortSignal: async () => ({ error: null, data: ["one"] }) });
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Request Coverage" })[0]); });
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith("post_shift_requests",
    expect.objectContaining({ expected_inactive: revisions }));
});

it.each(["staff", "admin"] as const)("shows short alerts read-only for %s", async role => {
  const alert = {
    id: "shortage", department_id: "dept", schedule_version_id: "v1", shift_date: "2026-09-19",
    shift_type: "day_shift", shift_start: "06:30", shift_end: "19:00", severity: "short", message: "Need an RT"
  } as const;
  const activeSchedule = adaptActiveSchedule({ id: "v1" } as ScheduleVersionRow, shifts,
    [alert, { ...alert, id: "old", shift_date: "2026-09-17", message: "Expired" }], [], [request]);
  activeSchedule.sentShortageIds = [];
  client.useActiveSchedule.mockReturnValue({ state: { activeSchedule, timezone: "America/Los_Angeles" }, refresh: client.refresh });
  render(<AppClient authContext={{ ...employee, role }} initialTab="shift-alerts" />);
  await act(() => vi.dynamicImportSettled());
  expect(screen.getByText("Need an RT")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /I Can Cover|Offer sent|Resolve|Cancel Alert|Create Short Shift/ })).toBeNull();
  expect(screen.queryByText(/Expired|Cover.Switch|Offer Switch|Switch Requested|Create Short Shift|Enter Exception|Time Card/)).toBeNull();
  expect(client.useActiveSchedule).toHaveBeenCalledWith(expect.objectContaining({ alerts: false, personal: false }));
});
