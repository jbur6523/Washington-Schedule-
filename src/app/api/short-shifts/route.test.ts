import { expect, it, vi } from "vitest";
import { POST } from "./route";

const { auth, db } = vi.hoisted(() => ({ auth: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/auth/current-user", () => ({ getAuthenticatedUserContext: auth }));
vi.mock("@/lib/supabase/server", () => ({ createClient: db }));
vi.mock("@/lib/notifications/web-push", () => ({ sendShortShiftNotifications: vi.fn() }));

it.each(["staff", "admin"])("rejects a %s mobile post before database access", async role => {
  auth.mockResolvedValue({ status: "authenticated", context: { role, operationsRole: "none" } });
  const request = new Request("https://example.test/api/short-shifts", {
    method: "POST", body: JSON.stringify({ role: "lead", posted_by_name: "Test" })
  });
  expect((await POST(request)).status).toBe(403);
  expect(db).not.toHaveBeenCalled();
});

it.each([["lead", "none"], ["staff", "command_center"]])("validates authorized %s / %s payloads", async (role, operationsRole) => {
  auth.mockResolvedValue({ status: "authenticated", context: { role, operationsRole } });
  const request = new Request("https://example.test/api/short-shifts", { method: "POST", body: "{}" });
  expect((await POST(request)).status).toBe(400);
});
