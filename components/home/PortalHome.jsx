"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import {
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  ChevronRight,
  Globe,
  House,
  Inbox,
  Sparkles,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import { useInbox } from "@/components/NotificationCenter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  WorkspacePageShell,
  WorkspacePageHeader,
  WorkspacePageContent,
} from "@/components/contact-center/WorkspacePageLayout";
import { InteractionChannel } from "@/components/contact-center/InteractionChannel";
import { RELEASED_CHANNELS } from "@/lib/acd/channel-registry.mjs";
import { resolveHomeDestination } from "@/lib/home-destination.mjs";
import { Announcements, useHomeData, HomeLoading } from "./Announcements";

function Channels() {
  const tUi = useUiText();
  const state = useHomeData("/api/home");
  const widget = {
    "widget-messaging": tUi("Chat"),
    "widget-voice": tUi("WebRTC Voice"),
    "widget-video": tUi("WebRTC Video"),
  };
  return (
    <Card className="space-y-4 p-5 md:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">{tUi("Channel status")}</h2>
        <small className="text-muted-foreground">
          {tUi("Enabled queues and published widgets")}
        </small>
      </div>
      <HomeLoading state={state}>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(125px,1fr))] gap-2">
          {RELEASED_CHANNELS.map((channel) => {
            const active = state.data?.channels.includes(channel);
            return (
              <div key={channel} className="grid gap-2 rounded-lg border p-3">
                <InteractionChannel channel={channel} label />
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span
                    className={
                      active
                        ? "size-2 rounded-full bg-emerald-500"
                        : "size-2 rounded-full bg-muted-foreground/50"
                    }
                  />
                  {active ? tUi("Enabled") : tUi("No active queue")}
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Globe className="size-4 text-sky-500" />
          <strong className="font-medium">{tUi("Web Widgets")}</strong>
          {Object.entries(widget).map(([id, label]) => (
            <Badge
              key={id}
              variant="outline"
              className={
                state.data?.channels.includes(id)
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground"
              }
            >
              {label} ·{" "}
              {state.data?.channels.includes(id)
                ? tUi("Published")
                : tUi("Off")}
            </Badge>
          ))}
        </div>
      </HomeLoading>
    </Card>
  );
}

function MyTasks() {
  const tUi = useUiText();
  const { feed, error } = useInbox();
  const tasks = feed?.items.filter((n) => n.requires_action && !n.completed_at);
  const { canScreen, can } = useAuth();
  return (
    <Card className="flex min-h-0 max-h-[28rem] min-w-0 flex-col gap-3 p-5">
      <div className="flex items-center gap-2">
        <Inbox className="size-5 text-emerald-500" />
        <h2 className="font-semibold">{tUi("My tasks")}</h2>
        {tasks && <Badge variant="secondary">{tasks.length}</Badge>}
      </div>
      <HomeLoading
        state={{
          data: feed,
          error,
          refresh: () => window.dispatchEvent(new Event("cc-inbox")),
        }}
      >
        <div className="min-h-0 flex-1 divide-y overflow-y-auto">
          {tasks?.length === 0 && (
            <p className="py-5 text-sm text-muted-foreground">
              {tUi("No pending tasks.")}
            </p>
          )}
          {tasks?.map((n) => (
            <Link
              className="flex items-center gap-3 py-4 hover:bg-muted/50"
              key={n.id}
              href={n.href}
            >
              <span
                className={
                  n.priority === "high"
                    ? "size-2 shrink-0 rounded-full bg-red-500"
                    : "size-2 shrink-0 rounded-full bg-amber-500"
                }
              />
              <span className="grid min-w-0 flex-1 gap-1">
                <strong className="truncate text-sm font-medium">
                  {tUi(n.title)}
                </strong>
                <small className="truncate text-muted-foreground">
                  {n.detail}
                </small>
              </span>
              <ChevronRight className="size-4" />
            </Link>
          ))}
        </div>
      </HomeLoading>
      <div className="mt-auto flex flex-wrap gap-2 pt-2">
        <Button variant="outline" size="sm" asChild>
          <Link href="/notifications">{tUi("Notification Center")}</Link>
        </Button>
        {canScreen("agent.desktop.dashboard") &&
          can(["reports:read", "agent:self"]) && (
            <Button size="sm" variant="outline" asChild>
              <Link href="/agent/desktop?section=dashboard">
                {tUi("My performance")}
              </Link>
            </Button>
          )}
      </div>
    </Card>
  );
}

function Release({ release }) {
  const tUi = useUiText();
  const link = (
    <Link href="/help/changelog">
      <BookOpen />
      {tUi("All releases")}
    </Link>
  );
  return (
    <Card className="flex flex-wrap items-center gap-4 p-5 md:col-span-2">
      <Sparkles className="size-6 text-violet-500" />
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold">
          {tUi("What’s new in Contact Center")}{" "}
          {release && <Badge variant="secondary">v{release.version}</Badge>}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{release?.title}</p>
      </div>
      {!release ? (
        <Button variant="outline" asChild>
          {link}
        </Button>
      ) : (
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline">
              <BookOpen />
              {tUi("Release notes")}
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="sm:max-w-xl">
            <SheetHeader className="border-b p-6">
              <SheetDescription>
                {tUi("Release notes")} · {release.date}
              </SheetDescription>
              <SheetTitle className="text-xl">
                {release.title}{" "}
                <Badge variant="secondary">v{release.version}</Badge>
              </SheetTitle>
            </SheetHeader>
            <article className="space-y-4 overflow-y-auto px-6 pb-6 text-sm leading-6 [overflow-wrap:anywhere] [&_h3]:mt-5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-emerald-600 dark:[&_h3]:text-emerald-400 [&_ul]:list-disc [&_ul]:space-y-3 [&_ul]:pl-5 [&_a]:underline">
              <Markdown skipHtml>{release.body}</Markdown>
              <Button asChild variant="outline">
                {link}
              </Button>
            </article>
          </SheetContent>
        </Sheet>
      )}
    </Card>
  );
}

export default function PortalHome({ name, release }) {
  const tUi = useUiText();
  const { screens, wildcard, canScreen, loaded, user } = useAuth();
  const [now, setNow] = useState(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = setInterval(tick, 30000);
    return () => clearInterval(id);
  }, []);
  const hour = now?.getHours();
  const greeting = !now
    ? tUi("Welcome")
    : hour < 12
      ? tUi("Good morning")
      : hour < 18
        ? tUi("Good afternoon")
        : tUi("Good evening");
  const agent =
    canScreen("agent.desktop") && (user?.roles || []).includes("agent");
  const destination = agent
    ? "/agent/desktop"
    : canScreen("supervisor.monitor") &&
        (user?.roles || []).includes("supervisor")
      ? "/supervisor/monitor"
      : canScreen("admin.system.dashboard")
        ? "/admin/system/dashboard"
        : canScreen("agent.desktop")
          ? "/agent/desktop"
          : resolveHomeDestination([], wildcard ? ["*"] : screens);
  return (
    <WorkspacePageShell>
      <WorkspacePageHeader
        label="Contact Center"
        icon={House}
        title={name ? greeting + ", " + name : greeting}
        actions={
          !loaded ? (
            <Skeleton className="h-9 w-36" />
          ) : (
            destination && (
              <Button asChild>
                <Link href={destination}>
                  {destination === "/agent/desktop"
                    ? tUi("Agent Desktop")
                    : destination.startsWith("/supervisor/monitor")
                      ? tUi("Supervisor Monitor")
                      : destination === "/admin/system/dashboard"
                        ? tUi("System dashboard")
                        : tUi("Open workspace")}
                  <ArrowUpRight />
                </Link>
              </Button>
            )
          )
        }
      />
      <WorkspacePageContent>
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground md:col-span-2">
            <CalendarDays className="size-4" />
            {now ? (
              <>
                {now.toLocaleDateString(tUi.locale, { dateStyle: "full" })}
                <span className="ml-auto">
                  {Intl.DateTimeFormat().resolvedOptions().timeZone} ·{" "}
                  {now.toLocaleTimeString(tUi.locale, {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </>
            ) : (
              <Skeleton className="h-4 w-48" />
            )}
          </div>
          <Channels />
          <Card className="flex min-h-0 max-h-[28rem] min-w-0 flex-col gap-3 p-5">
            <Announcements />
          </Card>
          <MyTasks />
          <Release release={release} />
        </div>
      </WorkspacePageContent>
    </WorkspacePageShell>
  );
}
