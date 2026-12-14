
import { LoginForm } from "@/components/login-form";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { redirect } from "next/navigation";
import AuthPageLayout from "@/components/auth-page-layout";
import { cookies } from "next/headers";

export default async function SigninPage({ searchParams }) {
  const params = await searchParams;
  if (params?.error) {
    const active = (await cookies()).get('cc-desktop-active')?.value;
    if (/^[a-f0-9]{48}$/.test(active || '')) redirect(`/api/auth/desktop/browser?request=${active}&error=cancelled`);
  }
  const jar = await cookies();
  const desktop = params.mfa === "1" && jar.get("cc-desktop-active")?.value;
  let returnPath = "/signin/phone";
  if (/^[A-Za-z0-9_-]{12,128}$/.test(params.mcp || "")) {
    returnPath = "/api/mcp-identity/interaction/" + params.mcp;
  }
  if (params.mfa === "1") {
    // Restore only known local continuation paths after an OAuth redirect.
    const callback = jar.get("__Secure-next-auth.callback-url")?.value || jar.get("next-auth.callback-url")?.value;
    if (callback) {
      try {
        const { pathname, searchParams } = new URL(callback);
        const request = searchParams.get("request");
        if (pathname === "/signin/desktop" && /^[a-f0-9]{48}$/.test(request || "")) {
          returnPath = "/signin/desktop?request=" + request;
        }
        if (/^\/api\/mcp-identity\/interaction\/[A-Za-z0-9_-]{12,128}$/.test(pathname)) returnPath = pathname;
      } catch { /* Ignore malformed callback cookies. */ }
    }
    if (/^[a-f0-9]{48}$/.test(desktop || "")) returnPath = "/api/auth/desktop/browser?request=" + desktop;
  }
  const session = await getServerSession(authOptions);
  if (session?.user && params.mfa !== "1") redirect(returnPath);

  if (params?.username || params?.password) {
    const cleanParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "username" || key === "password") continue;
      if (Array.isArray(value)) {
        value.forEach((item) => cleanParams.append(key, item));
      } else if (value != null) {
        cleanParams.set(key, value);
      }
    }
    const query = cleanParams.toString();
    redirect(query ? `/signin?${query}` : "/signin");
  }

  return <AuthPageLayout><LoginForm resumeMfa={params.mfa === "1"} returnPath={returnPath} /></AuthPageLayout>;
}
