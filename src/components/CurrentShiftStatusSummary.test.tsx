import { act, render, screen } from "@testing-library/react";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { CurrentShiftStatusSummary } from "./CurrentShiftStatusSummary";

const client = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({ createClient: client }));

const authContext: AuthenticatedUserContext = {
  authUserId: "user", profileId: "profile", staffProfileId: "staff", departmentId: "department",
  departmentName: "Test", role: "staff", operationsRole: "none", displayName: "Test", hasLinkedStaffProfile: true
};
const summary = <CurrentShiftStatusSummary authContext={authContext} timezone="America/Los_Angeles" />;
const status = {
  rts_on: 5, called_in_count: 2, rts_required: 6, updated_at: "2026-08-05T22:55:00Z",
  updated_by_name: "Fallback", staff_profiles: { display_name: "Current RT" }
};
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

// Use real PostgREST query construction against an in-memory response.
function setup() {
  const changes = new Map<string, () => void>();
  const reads: URL[] = [];
  const statusResponse = vi.fn(async () => Response.json([status]));
  const database = createSupabase("https://employee.test", "test-key", {
    auth: { storageKey: crypto.randomUUID(), persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      reads.push(url);
      return url.pathname.endsWith("/shift_status_updates")
        ? statusResponse()
        : Response.json([{ vent_count: 11 }]);
    } }
  });
  client.mockReturnValue({
    from: database.from.bind(database),
    channel: () => {
      const channel = {
        on: (_event: string, filter: { table: string }, action: () => void) => {
          changes.set(filter.table, action);
          return channel;
        },
        subscribe: () => channel
      };
      return channel;
    },
    removeChannel: vi.fn()
  });
  return { reads, changes, statusResponse };
}

describe("employee shift summary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-05T22:59:58Z"));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  });
  afterEach(() => { vi.useRealTimers(); });

  it("reads just the current window, includes call-ins, and leaves the official vent count independent", async () => {
    const { reads, statusResponse } = setup();
    render(summary);
    expect(screen.queryByText("No Update")).not.toBeInTheDocument();
    await tick();
    const query = reads.find(url => url.pathname.endsWith("/shift_status_updates"))!.searchParams;
    expect(query.get("department_id")).toBe("eq.department");
    expect(query.get("shift_date")).toBe("eq.2026-08-05");
    expect(query.get("shift_type")).toBe("eq.day");
    expect(query.get("order")).toBe("updated_at.desc,created_at.desc,id.desc");
    expect(query.get("limit")).toBe("1");
    expect(query.get("select")).not.toMatch(/note|procedure|vent_count/);
    expect(reads.find(url => url.pathname.endsWith("/official_vent_count_updates"))!.searchParams.has("shift_date")).toBe(false);
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("11")).toBeInTheDocument();
    expect(screen.getByText("Updated by: Current RT")).toBeInTheDocument();
    statusResponse.mockResolvedValueOnce(Response.json([]));
    await tick(2000);
    expect(reads.at(-1)?.searchParams.get("shift_type")).toBe("eq.night");
    expect(screen.getByText("No Update")).toBeInTheDocument();
    expect(screen.queryByText("7")).not.toBeInTheDocument();
  });

  it("stops both reads while hidden, refreshing on return across the spring DST reporting transition", async () => {
    vi.setSystemTime(new Date("2026-03-08T10:59:58Z"));
    const { reads, changes } = setup();
    const { unmount } = render(summary);
    await tick();
    const first = reads.find(url => url.pathname.endsWith("/shift_status_updates"))!.searchParams;
    expect(first.get("shift_date")).toBe("eq.2026-03-07");
    expect(first.get("shift_type")).toBe("eq.night");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    changes.forEach(refresh => refresh());
    await tick(120_000);
    expect(reads).toHaveLength(2);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await tick();
    expect(reads).toHaveLength(4);
    const next = reads.filter(url => url.pathname.endsWith("/shift_status_updates")).at(-1)!.searchParams;
    expect(next.get("shift_date")).toBe("eq.2026-03-08");
    expect(next.get("shift_type")).toBe("eq.day");
    unmount();
    changes.forEach(refresh => refresh());
    await tick(120_000);
    expect(reads).toHaveLength(4);
  });

  it("ignores stale in-flight results when a newer status arrives", async () => {
    const { changes, statusResponse } = setup();
    let finish!: (result: Response) => void;
    statusResponse.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(summary);
    await tick();
    changes.get("shift_status_updates")!();
    await tick();
    expect(screen.getByText("7")).toBeInTheDocument();
    await act(async () => { finish(Response.json([])); });
    expect(screen.getByText("7")).toBeInTheDocument();
  });
});
