import { readFile } from "node:fs/promises";
import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/auth-server";
import { latestRelease } from "@/lib/contact-center/home.mjs";
import PortalHome from "@/components/home/PortalHome";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getAuthenticatedUser();
  if (!user) redirect("/signin");
  const release = await readFile(
    process.cwd() + "/content/help/changelog.mdx",
    "utf8",
  )
    .then(latestRelease)
    .catch(() => null);
  return (
    <PortalHome
      name={user.first_name || user.firstName || user.nick || user.username}
      release={release}
    />
  );
}
