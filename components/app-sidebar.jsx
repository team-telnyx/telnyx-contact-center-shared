"use client";

import { useAuth } from "@/components/auth-provider";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useUiText } from "@/components/i18n/use-ui-text";
const NavMain = dynamic(
  () => import("@/components/nav-main").then((m) => m.NavMain),
  { ssr: false }
);
const NavUser = dynamic(
  () => import("@/components/nav-user").then((m) => m.NavUser),
  { ssr: false }
);
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

import menuConfig from "@/config/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarLogo } from "@/components/sidebar-logo";
import { cn } from "@/lib/utils";

export function AppSidebar({ hideNav, className, ...props }) {
  const tUi = useUiText();
  const { user, loaded } = useAuth();
  const loading = !loaded;

  return (
    <Sidebar
      collapsible="offcanvas"
      className={cn(
        "[&_[data-slot=sidebar-inner]]:bg-transparent",
        className,
      )}
      {...props}
    >
      <div className="flex h-full min-h-0 flex-col bg-sidebar">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-background shadow-sm">
          <SidebarHeader className="shrink-0 border-b bg-background p-4">
            <SidebarMenu>
              <SidebarMenuItem>
                <Link href="/" aria-label={tUi("Home")} className="flex h-14 w-full items-center justify-center overflow-hidden p-1">
                  <SidebarLogo className="max-h-full max-w-full" />
                </Link>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>

          <SidebarContent className="overflow-hidden p-3">
            {!hideNav &&
              (loading ? (
                <div className="flex flex-col gap-3">
                  {[...Array(3)].map((_, index) => (
                    <Skeleton key={index} className="h-32 w-full rounded-2xl" />
                  ))}
                </div>
              ) : (
                <NavMain groups={menuConfig.navGroups} />
              ))}
          </SidebarContent>

          <SidebarFooter className="shrink-0 border-t bg-background p-3">
            {loading ? (
              <div className="flex min-h-20 items-center gap-3 px-3 py-3">
                <Skeleton className="h-11 w-11 rounded-xl" />
                <div className="flex-1">
                  <Skeleton className="mb-2 h-3 w-28" />
                  <Skeleton className="h-3 w-20" />
                </div>
              </div>
            ) : (
              user && <NavUser user={user} hideExtras={hideNav} />
            )}
          </SidebarFooter>
        </div>
      </div>
    </Sidebar>
  );
}
