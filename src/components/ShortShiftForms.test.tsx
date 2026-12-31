import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import type { ActiveSchedule } from "@/lib/schedule/supabase-schedule";
import { CommandShortShiftAlertClient } from "./CommandShortShiftAlertClient";
import { ShiftBoardScreen } from "./EmployeeShiftScreens";
import { ScheduleVersionsAdmin } from "./ScheduleVersionsAdmin";

const { insert } = vi.hoisted(() => ({ insert: vi.fn(async () => ({ error: null })) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from(table: string) {
      const data = table === "schedule_versions"
        ? [{ id: "v", status: "draft", label: "Draft", created_at: "2026-10-01" }]
        : [];
      const q = Object.assign(Promise.resolve({ data, error: null }), {
        select: () => q, eq: () => q, order: () => q, range: () => q, insert,
        maybeSingle: async () => ({ data: { active_schedule_version_id: "v" }, error: null })
      });
      return q;
    }
  })
}));

const lead: AuthenticatedUserContext = {
  role: "lead", operationsRole: "none", displayName: "Test Lead", hasLinkedStaffProfile: true,
  authUserId: "auth", profileId: "profile", staffProfileId: "me", departmentId: "dept", departmentName: "Test"
};
const zone = "America/Los_Angeles";
const day = () => screen.getByRole("radio", { name: "Day Shift" });
const night = () => screen.getByRole("radio", { name: "Night Shift" });
function checkBlank() {
  for (const option of [day(), night()]) {
    expect(option).toBeRequired();
    expect(option).not.toBeChecked();
  }
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("requires an explicit selection in the Lead Command Center, posts night hours and resets", async () => {
  const post = vi.fn<typeof fetch>(async () => Response.json({ id: "alert" }));
  vi.stubGlobal("fetch", post);
  render(<CommandShortShiftAlertClient authContext={lead} timezone={zone} />);
  const submit = screen.getByRole("button", { name: "Post Short Shift Alert" });
  checkBlank();
  fireEvent.change(screen.getByLabelText("RTs On Shift"), { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText("RTs Needed"), { target: { value: "10" } });
  fireEvent.change(screen.getByPlaceholderText("Initials or name"), { target: { value: "Test" } });
  expect(submit).toBeDisabled();
  fireEvent.submit(submit.closest("form")!);
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(day());
  expect(screen.getByLabelText("Shift hours")).toHaveTextContent("0630 - 1900");
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(night());
  expect(day()).not.toBeChecked();
  expect(screen.getByLabelText("Shift hours")).toHaveTextContent("1830 - 0700");
  fireEvent.click(submit);
  await screen.findByText("Short Shift Alert posted.");
  expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toMatchObject({
    shift_type: "night_shift", shift_start: "18:30", shift_end: "07:00"
  });
  checkBlank();
});

it("starts each Shift Alerts draft blank and fills standard hours only after a choice", () => {
  const schedule = { version: { id: "v" }, shiftPosts: [], requests: [], offers: [], sentShortageIds: [] } as unknown as ActiveSchedule;
  render(<ShiftBoardScreen alertsOnly authContext={lead} schedule={schedule} timezone={zone}
    loading={false} error="" onChanged={vi.fn()} />);
  fireEvent.click(screen.getByText("Create Short Shift"));
  checkBlank();
  expect(screen.getByText("Create Alert")).toBeDisabled();
  expect(screen.queryByLabelText("Shift hours")).toBeNull();
  fireEvent.click(day());
  expect(screen.getByLabelText("Shift hours")).toHaveTextContent("0630 - 1900");
  fireEvent.click(night());
  expect(screen.getByLabelText("Shift hours")).toHaveTextContent("1830 - 0700");
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Create Short Shift"));
  checkBlank();
});

it("requires the same choice in the schedule editor and resets it when cleared", async () => {
  render(<ScheduleVersionsAdmin authContext={{ ...lead, role: "admin" }} />);
  const heading = await screen.findByText("Add Short Shift Alert");
  const form = within(heading.closest("form")!);
  const save = form.getByText("Save Alert");
  checkBlank();
  expect(save).toBeDisabled();
  fireEvent.submit(heading.closest("form")!);
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(night());
  expect(form.getByLabelText("Shift hours")).toHaveTextContent("1830 - 0700");
  expect(save).toBeEnabled();
  fireEvent.click(form.getByText("Clear"));
  checkBlank();
  expect(save).toBeDisabled();
});
