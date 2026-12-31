import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DayScheduleCard } from "@/components/DayScheduleCard";
import type { ScheduleDay, ScheduleEntry } from "@/data/mockSchedule";

function entry(name: string, night = false, lead = false): ScheduleEntry {
  const shiftStart = night ? (lead ? "19:30" : "18:30") : (lead ? "05:30" : "06:30");
  const shiftEnd = night ? (lead ? "06:00" : "07:00") : (lead ? "18:00" : "19:00");
  return {
    id: name, staffName: name, staffType: "Full-time", status: "Scheduled", isShiftLead: lead,
    shiftDate: "2026-08-05", shiftTime: `${shiftStart}-${shiftEnd}`, shiftStart, shiftEnd,
    shiftCategory: night ? "night" : "day", shiftType: night ? "night_shift" : "day_shift"
  };
}

describe("employee day card", () => {
  const day: ScheduleDay = {
    day: "Wednesday 8/5", dateValue: "2026-08-05",
    scheduled: [
      entry("A"), entry("B", false, true), { ...entry("C"), operationsRole: "aide" },
      entry("D", true), entry("E", true, true), entry("F", true), entry("G", true, true)
    ],
    available: [{ ...entry("H", true), status: "Available" }],
    coverageRequests: [entry("D", true)],
    shiftPosts: []
  };

  it("shows Leads first within each shift without moving availability to Lead hours", () => {
    const toggle = vi.fn();
    render(<DayScheduleCard day={day} expanded shiftFilter="all" onToggleAvailability={toggle}
      availabilityByShift={{ "2026-08-05|night_shift|18:30|07:00": "mine" }} />);
    expect(screen.getAllByText(/^[A-H]$/).map(row => row.textContent)).toEqual(["B", "A", "C", "E", "G", "D", "F", "H"]);
    expect(day.scheduled.map(row => row.id)).toEqual(["A", "B", "C", "D", "E", "F", "G"]);
    fireEvent.click(screen.getByText("Remove My Availability"));
    expect(toggle).toHaveBeenCalledWith({
      shift_date: "2026-08-05", shift_type: "night_shift", shift_start: "18:30", shift_end: "07:00"
    }, "mine");
  });

  it("counts RT staff, availability and coverage for each filter without rendering collapsed rows", () => {
    const onToggleDay = vi.fn();
    const props = { day, onToggleDay, expanded: false };
    const { rerender } = render(<DayScheduleCard {...props} shiftFilter="day" />);
    expect(screen.getByText("2 scheduled - 0 available - 0 coverage requested")).toBeInTheDocument();
    expect(screen.queryByText("A")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button"));
    expect(onToggleDay).toHaveBeenCalledWith(day.day);
    rerender(<DayScheduleCard {...props} shiftFilter="night" />);
    expect(screen.getByText("4 scheduled - 1 available - 1 coverage requested")).toBeInTheDocument();
    rerender(<DayScheduleCard {...props} expanded shiftFilter="all" />);
    expect(screen.getByText("6 scheduled - 1 available - 1 coverage requested")).toBeInTheDocument();
    expect(screen.getByText("Coverage Requested")).toBeInTheDocument();
  });
});

describe("DayScheduleCard personal status retirement", () => {
  it("does not display dormant personal status data beneath employee names", () => {
    const day = {
      day: "Wednesday 8/5",
      dateValue: "2026-08-05",
      scheduled: [
        {
          id: "entry-1",
          staffProfileId: "staff-1",
          staffName: "Employee Name",
          shiftTime: "06:30-19:00",
          shiftCategory: "day",
          staffType: "Full-time",
          status: "Scheduled",
          statusMessage: "This legacy status must not render"
        }
      ],
      available: [],
      coverageRequests: [],
      shiftPosts: []
    } as unknown as ScheduleDay;

    render(
      <DayScheduleCard
        day={day}
        expanded
        shiftFilter="all"
        onToggle={() => undefined}
      />
    );

    expect(screen.getByText("Employee Name")).toBeInTheDocument();
    expect(screen.queryByText("This legacy status must not render")).not.toBeInTheDocument();
  });
});
