import { redirect } from "next/navigation";
import AppClient from "@/app/app-client";
import { AccountAccessNotice } from "@/components/AccountAccessNotice";
import { AuthVerificationNotice } from "@/components/AuthVerificationNotice";
import { getAuthenticatedUserContext } from "@/lib/auth/current-user";
import { authenticatedLandingPath, canViewIcuCommandCenter } from "@/lib/auth/access";
import type { AuthenticatedUserContext } from "@/lib/auth/types";
import { hasSupabaseServerConfig } from "@/lib/supabase/server";
import { reviewer } from "@/lib/etime/server";

export const dynamic = "force-dynamic";

const fallbackDevelopmentContext: AuthenticatedUserContext = {
  authUserId: "local-development",
  profileId: "local-development",
  staffProfileId: "local-development",
  departmentId: "local-development",
  departmentName: "Respiratory Department",
  role: "admin",
  operationsRole: "none",
  displayName: "Local Development",
  hasLinkedStaffProfile: true
};

function ConfigurationRequired() {
  return (
    <main className="min-h-screen px-4 py-8">
      <section className="mx-auto max-w-xl rounded-3xl border border-amber-200 bg-amber-50 p-5 shadow-soft">
        <h1 className="text-2xl font-black text-amber-950">Supabase configuration required</h1>
        <p className="mt-3 text-sm font-bold leading-6 text-amber-900">
          Authentication is required in production. Add NEXT_PUBLIC_SUPABASE_URL and
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, then redeploy. Username claim/reset also needs
          the server-only SUPABASE_SECRET_KEY.
        </p>
      </section>
    </main>
  );
}

export default async function Home({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  if (!hasSupabaseServerConfig()) {
    if (process.env.NODE_ENV === "production" || process.env.ALLOW_DEV_AUTH_FALLBACK !== "true") {
      return <ConfigurationRequired />;
    }

    return <AppClient authContext={fallbackDevelopmentContext} developmentFallback />;
  }

  const auth = await getAuthenticatedUserContext();
  if (auth.status !== "authenticated" && (await reviewer())?.portal_only) redirect("/etime/portal");

  if (auth.status === "unauthenticated") {
    redirect("/login");
  }

  if (auth.status === "unassigned") {
    return <AccountAccessNotice displayName={auth.displayName} />;
  }

  if (auth.status === "inactive") {
    return <AccountAccessNotice displayName={auth.displayName} inactive />;
  }


  if (auth.status === "error") {
    return <AuthVerificationNotice message={auth.message} />;
  }

  const landingPath = authenticatedLandingPath(auth.context);
  const params = await searchParams;
  const explicitScheduleView = params?.view === "schedule" && canViewIcuCommandCenter(auth.context);
  if (landingPath !== "/" && !explicitScheduleView) {
    redirect(landingPath);
  }

  const tab = params?.tab;
  const initialTab = tab === "cover-switch" || tab === "time-card" || tab === "shift-alerts" ? "shift-alerts"
    : tab === "shift-board" || tab === "manage-schedule" || tab === "staff" || tab === "gossip" ? tab : "schedule";
  return <AppClient authContext={auth.context} initialTab={initialTab} />;
}
