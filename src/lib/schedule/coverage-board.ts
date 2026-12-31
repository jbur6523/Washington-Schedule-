import type { ShiftPost, ShiftPostType } from "@/data/mockSchedule";
import type { ShiftRequestOfferRow } from "./supabase-schedule";

type PostGroup = {
  post: ShiftPost;
  coverage?: ShiftPost;
  wantsOff?: ShiftPost;
  switchPost?: ShiftPost;
  statuses: ShiftPostType[];
};

/** Preserve first-seen order, including independent short shifts. */
export function buildCoverageBoard(
  posts: ShiftPost[],
  offers: ShiftRequestOfferRow[] = [],
  staffProfileId: string | null,
  sentShortageIds: string[] = []
) {
  const pending = new Set<string>();
  const sentShortages = new Set(sentShortageIds);
  for (const offer of offers) {
    if (offer.status === "offered" && offer.offered_by_staff_profile_id === staffProfileId) {
      pending.add(offer.offer_type + ":" + offer.shift_request_id);
    }
  }

  const groups = new Map<string, PostGroup>();
  for (const post of posts) {
    if (post.type === "Short Shift") {
      groups.set("short:" + post.id, { post, coverage: post, statuses: [] });
      continue;
    }
    const key = JSON.stringify([post.targetStaffProfileId, post.shiftDate ?? post.day, post.shiftTime]);
    let group = groups.get(key);
    if (!group) {
      group = { post, statuses: [] };
      groups.set(key, group);
    }
    if (!group.statuses.includes(post.status)) group.statuses.push(post.status);
    if (post.type === "Coverage Requested") group.coverage ??= post;
    if (post.type === "Wants Off") group.wantsOff ??= post;
    if (post.type === "Switch Requested") group.switchPost ??= post;
  }

  return Array.from(groups.values(), ({ post, coverage, wantsOff, switchPost, statuses }) => {
    const coveragePost = coverage ?? wantsOff;
    return {
      post,
      coveragePost,
      switchPost,
      statuses,
      ownRequest: post.type !== "Short Shift" && post.targetStaffProfileId === staffProfileId,
      coverageSent: post.shiftShortageId
        ? sentShortages.has(post.shiftShortageId)
        : pending.has("coverage:" + coveragePost?.shiftRequestId),
      switchSent: pending.has("switch:" + switchPost?.shiftRequestId)
    };
  });
}
