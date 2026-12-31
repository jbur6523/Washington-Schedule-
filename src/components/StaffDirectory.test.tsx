import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import type { DirectoryFilter, StaffProfile } from "@/lib/schedule/use-staff-directory";
import { StaffDirectory } from "./StaffDirectory";

const employee: AuthenticatedUserContext = {
  authUserId: "user", profileId: "profile", staffProfileId: "0", departmentId: "department",
  departmentName: "Test", role: "staff", operationsRole: "none", displayName: "Staff", hasLinkedStaffProfile: true
};
const profiles: StaffProfile[] = Array.from({ length: 123 }, (_, i) => ({
  id: String(i), department_id: employee.departmentId, display_name: "Person " + i,
  employment_type: "full_time", home_assignment: i < 100 ? "day_shift" : "night_shift",
  operations_role: "none", is_active: true, account_claimed_at: null, phone_number: null,
  email: null, preferred_contact_method: null
}));
const refreshTitles = vi.fn(async () => {});
function Directory({ ready = true, count = 123 }: { ready?: boolean; count?: number }) {
  const [directoryFilter, setDirectoryFilter] = useState<DirectoryFilter>("all");
  const [limit, setLimit] = useState(100);
  return <StaffDirectory authContext={employee} directory={{
    profiles: profiles.slice(0, count), loading: false, directoryFilter, setDirectoryFilter,
    limit, setLimit, titles: ready ? [] : undefined, refreshTitles, error: ""
  }} />;
}

it("limits mounted profiles and filters the full directory, including those outside the first page", () => {
  const { container } = render(<Directory />);
  expect(container.querySelectorAll("article")).toHaveLength(100);
  expect(screen.queryByText("Person 122")).toBeNull();
  fireEvent.click(screen.getByText("Night Shift"));
  expect(container.querySelectorAll("article")).toHaveLength(23);
  expect(screen.getByText("Person 122")).toBeInTheDocument();
  fireEvent.click(screen.getByText("All"));
  fireEvent.click(screen.getByText("Show more staff (100 of 123)"));
  expect(container.querySelectorAll("article")).toHaveLength(123);
  expect(screen.getByText("Person 122")).toBeInTheDocument();
  expect(refreshTitles).not.toHaveBeenCalled();
});

it("shows profiles first and enables title editing only for colleagues once the owner's titles load", () => {
  const { rerender } = render(<Directory ready={false} count={2} />);
  expect(screen.getByText("Person 1")).toBeInTheDocument();
  expect(screen.queryByText("Add Coworker Titles")).toBeNull();
  rerender(<Directory count={2} />);
  const [self, other] = screen.getAllByRole("article");
  expect(within(self).queryByText("Add Coworker Titles")).toBeNull();
  expect(within(other).getByText("Add Coworker Titles")).toBeInTheDocument();
});

it("removes an open title editor if the current directory can no longer see that coworker", () => {
  const { rerender } = render(<Directory count={2} />);
  fireEvent.click(screen.getByText("Add Coworker Titles"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Person 1");
  rerender(<Directory count={1} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Person 1")).toBeNull();
});
