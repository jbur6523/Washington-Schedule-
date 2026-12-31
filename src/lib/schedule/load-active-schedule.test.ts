// @vitest-environment node

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { fetchScheduleEntries, loadScheduleSnapshot, recentScheduleStart } from "./load-active-schedule";
import type { ScheduleEntryRow } from "./supabase-schedule";

function entry(id: string, date: string, extra: Partial<ScheduleEntryRow> = {}): ScheduleEntryRow {
  return {
    id, schedule_version_id: "version", department_id: "department", staff_profile_id: "staff",
    shift_date: date, day_of_week: "Wednesday", shift_type: "day_shift",
    shift_start: "06:30", shift_end: "19:00", entry_status: "scheduled", is_shift_lead: false,
    staff_profiles: { id: "staff", display_name: "Test Staff", employment_type: "full_time", home_assignment: "day_shift" },
    ...extra
  };
}

// Exercise the real Supabase query builder against a synthetic HTTP response.
// No credentials or network access are needed.
function database(entries: ScheduleEntryRow[]) {
  const tables: Record<string, Record<string, unknown>[]> = {
    departments: [{ id: "department", active_schedule_version_id: "version", timezone: "America/Los_Angeles" }],
    schedule_versions: [{ id: "version", status: "published", department_id: "department" }],
    schedule_entries: entries,
    user_schedule_overrides: [], shift_shortages: [], shift_requests: [], shift_request_offers: [], coworker_titles: []
  };
  const calls: URL[] = [];
  const failures = new Set<string>();
  const supabase = createClient("https://schedule.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const url = new URL(String(input));
      calls.push(url);
      const table = url.pathname.split("/").at(-1)!;
      if (failures.has(table)) return new Response(JSON.stringify({ message: "Access denied" }), { status: 403 });
      let rows = [...(tables[table] ?? [])];
      if (table === "departments") {
        rows = rows.map(row => ({
          ...row, version: tables.schedule_versions.find(version => version.id === row.active_schedule_version_id) ?? null
        }));
      }
      url.searchParams.forEach((filter, key) => {
        if (filter.startsWith("lt.")) rows = rows.filter(row => String(row[key]) < filter.slice(3));
        if (filter.startsWith("neq.")) rows = rows.filter(row => String(row[key]) !== filter.slice(4));
        if (filter.startsWith("eq.")) rows = rows.filter(row => String(row[key]) === filter.slice(3));
        if (filter.startsWith("gte.")) rows = rows.filter(row => String(row[key]) >= filter.slice(4));
        if (filter.startsWith("in.(")) rows = rows.filter(row => filter.slice(4, -1).split(",").includes(String(row[key])));
      });
      const orders = (url.searchParams.get("order") ?? "").split(",");
      rows.sort((a, b) => {
        for (const order of orders) {
          const [key, direction] = order.split(".");
          const comparison = String(a[key]).localeCompare(String(b[key]));
          if (comparison) return direction === "desc" ? -comparison : comparison;
        }
        return 0;
      });
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? rows.length);
      return new Response(JSON.stringify(rows.slice(offset, offset + limit)), { status: 200, headers: { "Content-Type": "application/json" } });
    } }
  });
  const load = (includeHistory = false, options: Partial<Parameters<typeof loadScheduleSnapshot>[0]> = {}) => loadScheduleSnapshot({
    supabase, departmentId: "department", staffProfileId: "staff", includeHistory,
    signal: new AbortController().signal, now: new Date("2026-10-28T08:00:00Z"), ...options
  });
  return { supabase, tables, calls, failures, load };
}

describe("schedule date window", () => {
  it.each([
    ["2026-10-28T06:59:59Z", "2026-10-26"],
    ["2026-10-28T07:00:00Z", "2026-10-27"],
    ["2026-11-02T08:30:00Z", "2026-11-01"],
    ["2026-03-09T07:30:00Z", "2026-03-08"],
    ["2027-01-01T08:01:00Z", "2026-12-31"]
  ])("includes the prior local calendar date at %s", (instant, expected) => {
    expect(recentScheduleStart("America/Los_Angeles", new Date(instant))).toBe(expected);
  });

  it("loads recent shifts in one page, keeping yesterday's overnight shift and future entries", async () => {
    const old = Array.from({ length: 1200 }, (_, i) => entry(`old-${i}`, "2026-06-24"));
    const recent = [entry("overnight", "2026-10-27", { shift_type: "night_shift", shift_start: "18:30", shift_end: "07:00" }), entry("today", "2026-10-28"), entry("future", "2026-11-01")];
    const db = database([...old, ...recent, entry("other-version", "2026-10-28", { schedule_version_id: "other" })]);
    const result = await db.load();
    expect(result.error).toBe("");
    expect(result.activeSchedule?.entries.map(row => row.id)).toEqual(recent.map(row => row.id));
    const reads = db.calls.filter(url => url.pathname.endsWith("/schedule_entries"));
    expect(reads).toHaveLength(1);
    expect(reads[0].searchParams.get("shift_date")).toBe("gte.2026-10-27");
    expect(reads[0].searchParams.get("order")).toBe("shift_date.asc,shift_start.asc,id.asc");
  });

  it("fetches every history page without truncating at 500 or 1,000 rows", async () => {
    const db = database(Array.from({ length: 1203 }, (_, i) => entry(`entry-${i}`, "2026-06-24")));
    const result = await db.load(true);
    expect(result.activeSchedule?.entries).toHaveLength(1203);
    const reads = db.calls.filter(url => url.pathname.endsWith("/schedule_entries"));
    expect(reads.map(url => url.searchParams.get("offset"))).toEqual(["0", "500", "1000"]);
    expect(reads.every(url => !url.searchParams.has("shift_date"))).toBe(true);
  });

  it("keeps only the final published day when all schedule dates have expired", async () => {
    const db = database([entry("old", "2026-06-24"), entry("last-day", "2026-10-10"), entry("last-night", "2026-10-10", { shift_start: "18:30" })]);
    const result = await db.load();
    expect(result.activeSchedule?.entries.map(row => row.id)).toEqual(["last-day", "last-night"]);
    expect(db.calls.filter(url => url.pathname.endsWith("/schedule_entries"))).toHaveLength(3);
  });

  it("supports empty versions and no published version", async () => {
    const db = database([]);
    expect((await db.load()).activeSchedule?.days).toEqual([]);
    db.tables.departments[0].active_schedule_version_id = null;
    db.calls.length = 0;
    expect((await db.load()).activeSchedule).toBeNull();
    expect(db.calls).toHaveLength(1);
  });

  it("applies removals, self-added shifts and lead hours after filtering", async () => {
    const db = database([entry("remove", "2026-10-28"), entry("lead", "2026-10-28", { is_shift_lead: true })]);
    const common = { department_id: "department", staff_profile_id: "staff", shift_date: "2026-10-28", shift_type: "day_shift", shift_start: "06:30", shift_end: "19:00", is_active: true, staff_profiles: entry("x", "2026-10-28").staff_profiles };
    db.tables.user_schedule_overrides = [
      { ...common, id: "removal", override_type: "remove_self", base_schedule_entry_id: "remove" },
      { ...common, id: "addition", override_type: "add_self", base_schedule_entry_id: null }
    ];
    const result = await db.load();
    expect(result.activeSchedule?.effectiveEntries.map(row => row.id)).toEqual(["lead", "override-addition"]);
    expect(result.activeSchedule?.effectiveEntries[0].shift_start).toBe("05:30");
  });

  it("clears the snapshot on permission errors and does not fall back to history", async () => {
    const db = database([entry("today", "2026-10-28")]);
    db.failures.add("schedule_entries");
    const result = await db.load();
    expect(result.activeSchedule).toBeNull();
    expect(result.error).not.toBe("");
    expect(db.calls.filter(url => url.pathname.endsWith("/schedule_entries"))).toHaveLength(1);
  });

  it("does not paginate a cancelled query", async () => {
    const db = database([entry("today", "2026-10-28")]);
    const controller = new AbortController();
    controller.abort();
    const result = await fetchScheduleEntries(db.supabase, "version", "2026-10-27", controller.signal);
    expect(result.error).not.toBeNull();
    expect(db.calls).toHaveLength(0);
  });
});

describe("employee snapshot reuse", () => {
  it("loads only short-shift response flags when opening alerts from the schedule", async () => {
    const db = database([entry("today", "2026-10-28")]);
    db.tables.coverage_offers = [
      { id: "1", shift_shortage_id: "short1", offered_by_staff_profile_id: "staff", department_id: "department", status: "offered" },
      { id: "2", shift_shortage_id: "short2", offered_by_staff_profile_id: "other", department_id: "department", status: "offered" }
    ];
    const previous = await db.load();
    expect(previous.activeSchedule?.sentShortageIds).toBeUndefined();
    db.calls.length = 0;
    const alerts = await db.load(false, { change: "alerts", alerts: true, previous });
    expect(alerts.activeSchedule?.sentShortageIds).toEqual(["short1"]);
    expect(alerts.personalEntries).toBeUndefined();
    expect(db.calls.map(url => url.pathname.split("/").at(-1))).toEqual(["departments", "coverage_offers"]);
    db.tables.coverage_offers = [];
    const refreshed = await db.load(false, { previous: alerts, change: "offers", alerts: true });
    expect(refreshed.activeSchedule?.sentShortageIds).toEqual([]);
  });

  it("keeps history out of the personal read and requests only the actor's shifts and offer feeds", async () => {
    const others = Array.from({ length: 3072 }, (_, i) =>
      entry("old-" + i, "2026-05-10", { staff_profile_id: "other" }));
    const db = database([...others, entry("own-old", "2026-05-10"), entry("today", "2026-10-28")]);
    const previous = await db.load();
    expect(db.calls).toHaveLength(6);
    expect(db.calls[0].searchParams.get("select")).toContain("version:schedule_versions!");
    expect(db.calls.some(url => url.pathname.endsWith("_offers"))).toBe(false);
    db.calls.length = 0;
    const own = await db.load(false, { previous, personal: true, change: "personal" });
    expect(own.error).toBe("");
    expect(own.activeSchedule?.entries.map(row => row.id)).toEqual(["today"]);
    expect(own.personalEntries?.map(row => row.id)).toEqual(["own-old", "today"]);
    expect(db.calls.filter(url => url.pathname.endsWith("/schedule_entries"))
      .map(url => url.searchParams.get("staff_profile_id"))).toEqual(["eq.staff"]);
    const offers = db.calls.filter(url => url.pathname.endsWith("/shift_request_offers"));
    expect(offers).toHaveLength(2);
    expect(offers[0].searchParams.get("offered_by_staff_profile_id")).toBe("eq.staff");
    expect(offers[0].searchParams.get("status")).toBe("in.(offered,accepted,declined)");
    expect(offers[1].searchParams.get("shift_requests.staff_profile_id")).toBe("eq.staff");
    expect(offers[1].searchParams.get("select")).toContain("shift_requests!inner");
    expect(offers[1].searchParams.get("status")).toBe("eq.offered");
    expect(db.calls).toHaveLength(6);
    db.calls.length = 0;
    const refreshed = await db.load(false, { previous: own, personal: true, change: "requests" });
    expect(refreshed.personalEntries).toBe(own.personalEntries);
    expect(db.calls.some(url => url.pathname.endsWith("/schedule_entries"))).toBe(false);
  });

  it("backfills only the missing half-open interval and retains the range across targeted refreshes", async () => {
    const db = database([entry("earliest", "2026-09-30"), entry("a", "2026-10-14"),
      entry("b", "2026-10-14"), entry("overnight", "2026-10-27"), entry("today", "2026-10-28")]);
    const recent = await db.load();
    db.calls.length = 0;
    const first = await db.load(true, { historyStart: "2026-10-14", change: "history", previous: recent });
    expect(first.hasEarlier).toBe(true);
    expect(first.activeSchedule?.entries.map(row => row.id)).toEqual(["a", "b", "overnight", "today"]);
    const reads = db.calls.filter(url => url.pathname.endsWith("/schedule_entries"));
    expect(reads[0].searchParams.getAll("shift_date")).toEqual(["gte.2026-10-14", "lt.2026-10-27"]);
    expect(reads[1].searchParams.get("select")).toBe("shift_date");
    expect(db.calls.filter(url => url.pathname.endsWith("/departments"))).toHaveLength(2);
    db.calls.length = 0;
    const updated = await db.load(false, { previous: first, change: "titles" });
    expect(updated.windowStart).toBe("2026-10-14");
    expect(db.calls.map(url => url.pathname.split("/").at(-1))).toEqual(["departments", "coworker_titles"]);
    const second = await db.load(true, { historyStart: "2026-09-30", change: "history", previous: updated });
    expect(second.hasEarlier).toBe(false);
    expect(second.activeSchedule?.entries.map(row => row.id)).toEqual(["earliest", "a", "b", "overnight", "today"]);
  });

  it("does not mix published versions, keep inaccessible data or reuse a local day across midnight", async () => {
    const db = database([entry("old", "2026-10-27"), entry("new", "2026-10-29", { schedule_version_id: "next" })]);
    const previous = await db.load(false, { personal: true });
    const tomorrow = await db.load(false, { previous, change: "titles", now: new Date("2026-10-29T19:00:00Z") });
    expect(tomorrow.recentStart).toBe("2026-10-28");
    expect(tomorrow.personalEntries).toBeUndefined();
    db.tables.departments[0].active_schedule_version_id = "next";
    expect((await db.load(false, { previous, change: "titles" })).activeSchedule).toBeNull();
    db.tables.schedule_versions.push({ id: "next", department_id: "department", status: "draft" });
    expect((await db.load(false, { previous, change: "titles" })).activeSchedule).toBeNull();
    db.tables.schedule_versions[1].status = "published";
    const changed = await db.load(false, { previous, personal: true, change: "titles" });
    expect(changed.activeSchedule?.entries.map(row => row.id)).toEqual(["new"]);
    expect(changed.personalEntries?.map(row => row.id)).toEqual(["new"]);
    db.failures.add("departments");
    expect((await db.load(false, { previous: changed, change: "titles" })).activeSchedule).toBeNull();
  });

  it("keeps exact own inactive revisions and applies lead hours to requests outside the current range", async () => {
    const db = database([entry("today", "2026-10-28")]);
    const rev = "2026-10-28T22:11:16.123456Z";
    const base = { department_id: "department", staff_profile_id: "staff", updated_at: rev, status: "cancelled" };
    db.tables.shift_requests = [
      { ...base, id: "inactive" }, { ...base, id: "not-mine", staff_profile_id: "other" },
      { ...base, id: "changed", status: "active", schedule_entry_id: "lead", request_type: "switch_requested",
        schedule_entries: entry("lead", "2026-10-01", { is_shift_lead: true }) }
    ];
    const previous = await db.load();
    db.tables.shift_requests[2].status = "cancelled";
    const own = await db.load(false, { previous, personal: true, change: "personal" });
    expect(own.activeSchedule?.inactiveRevisions).toEqual({ inactive: rev });
    expect(own.activeSchedule?.requests[0].schedule_entries).toMatchObject({ shift_start: "05:30", shift_end: "18:00" });
  });
});
