import { describe, expect, it } from "vitest";
import type { ShiftPost } from "@/data/mockSchedule";
import { buildCoverageBoard } from "./coverage-board";
import type { ShiftRequestOfferRow } from "./supabase-schedule";

function post(id: string, type: ShiftPost["type"], target = "other"): ShiftPost {
  return {
    id, type, status: type, shiftDate: "2030-09-19", day: "Thursday 9/19", shiftTime: "06:30-19:00",
    postedBy: "Employee", staffType: "Full-time", coverageIntensity: "low", description: "",
    ...(type === "Short Shift" ? { shiftShortageId: id, scope: "shift" }
      : { shiftRequestId: id, targetStaffProfileId: target, scope: "employee" })
  };
}

describe("Cover/Switch board indexing", () => {
  it("keeps order, separates short shifts and picks direct coverage over Wants Off", () => {
    const posts = [
      post("w", "Wants Off"), post("s1", "Short Shift"), post("t", "Switch Requested"),
      post("s2", "Short Shift"), post("c", "Coverage Requested"), post("m", "Switch Requested", "me")
    ];
    const offers = [
      { shift_request_id: "c", offered_by_staff_profile_id: "other", offer_type: "coverage", status: "offered" },
      { shift_request_id: "c", offered_by_staff_profile_id: "me", offer_type: "coverage", status: "declined" },
      { shift_request_id: "t", offered_by_staff_profile_id: "me", offer_type: "switch", status: "offered" }
    ] as ShiftRequestOfferRow[];
    const board = buildCoverageBoard(posts, offers, "me", ["s2"]);
    expect(board.map(row => row.post.id)).toEqual(["w", "s1", "s2", "m"]);
    expect(board[0].statuses).toEqual(["Wants Off", "Switch Requested", "Coverage Requested"]);
    expect(board[0].coveragePost).toBe(posts[4]);
    expect(board[0].switchPost).toBe(posts[2]);
    expect(board[0].switchSent).toBe(true);
    expect(board.map(row => row.coverageSent)).toEqual([false, false, true, false]);
    expect(board.map(row => row.ownRequest)).toEqual([false, false, false, true]);
  });

  it("uses Wants Off alone for coverage and does not combine distinct dates with identical labels", () => {
    const first = post("w", "Wants Off");
    const second = { ...post("t", "Switch Requested"), shiftDate: "2041-09-19" };
    const board = buildCoverageBoard([first, second], [], "me");
    expect(board[0].coveragePost).toBe(first);
    expect(board[1].switchPost).toBe(second);
  });
});
