import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/auth-server";
import { effectiveAccess, can } from "@/lib/authz/effective.mjs";
import { AnnouncementManager } from "@/components/home/Announcements";

export const dynamic = "force-dynamic";

export default async function AnnouncementsPage() {
  const user = await getAuthenticatedUser();
  if (!user) redirect("/signin");
  if (!can(await effectiveAccess(user), "system_settings:update"))
    redirect("/");
  return <AnnouncementManager />;
}
