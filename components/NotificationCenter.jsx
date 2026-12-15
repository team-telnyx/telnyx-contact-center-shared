"use client";
import { useEffect, useState, useRef } from "react";
import {
  ArrowUpRight,
  Bell,
  CalendarDays,
  CheckCheck,
  CircleCheck,
  CircleX,
  Clock3,
  Flag,
  Info,
  KeyRound,
  MailWarning,
  TimerOff,
  UserRoundPlus,
  UsersRound,
  ShieldCheck,
  UserRound,
  Inbox,
  Search,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
} from "lucide-react";
import Link from "next/link";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AdminPageHeader,
  AdminPageContent,
  AdminPageShell,
} from "@/components/contact-center/WorkspacePageLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Calendar } from "@/components/ui/calendar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { format } from "date-fns";
import { useAuth } from "@/components/auth-provider";

const endpoint = "/api/notifications";
const stateLabel = (value) => (value ? value[0].toUpperCase() + value.slice(1) : "");
const open = (n) => n.requires_action && !n.completed_at;
const taskIcons = { approval: UserRoundPlus, recovery: KeyRound, delivery: MailWarning, expired: TimerOff };

function NotificationBadges({ item }) {
  const tUi = useUiText();
  const security = item.category === "Security";
  const CategoryIcon = security ? ShieldCheck : UsersRound;
  const PriorityIcon = item.priority === "info" ? Info : Flag;
  const priorityTone =
    open(item) && item.priority === "high"
      ? "bg-rose-500/10 text-rose-700 dark:text-rose-300"
      : open(item) && item.priority === "medium"
        ? "bg-amber-500/10 text-amber-800 dark:text-amber-300"
        : "bg-muted text-muted-foreground";
  const outcome = item.resolution || stateLabel(item.status);
  const closed = outcome === "Expired" || outcome === "Rejected";
  const StatusIcon = closed ? CircleX : item.completed_at ? CircleCheck : Clock3;
  const style =
    "max-w-full gap-1.5 rounded-md border-transparent px-2.5 py-1 text-xs font-medium whitespace-normal [overflow-wrap:anywhere] [&>svg]:shrink-0";
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 @min-[1100px]:grid @min-[1100px]:grid-cols-[1.3fr_1fr_1.25fr]">
        <Badge
          variant="outline"
          className={
            style +
            (security
              ? " bg-violet-500/10 text-violet-700 dark:text-violet-300"
              : " bg-sky-500/10 text-sky-700 dark:text-sky-300")
          }
        >
          <CategoryIcon aria-hidden="true" />
          <span className="sr-only">{tUi("Category")} </span>
          {tUi(item.category)}
        </Badge>
        <Badge variant="outline" className={style + " " + priorityTone}>
          <PriorityIcon aria-hidden="true" />
          <span className="sr-only">{tUi("Priority")} </span>
          {tUi(stateLabel(item.priority))}
        </Badge>
        {(item.requires_action || item.completed_at) && (
          <Badge
            variant="outline"
            className={
              style +
              (item.completed_at && !closed
                ? " bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : " bg-muted text-muted-foreground")
            }
          >
            <StatusIcon aria-hidden="true" />
            <span className="sr-only">{tUi("Status")} </span>
            {tUi(outcome)}
          </Badge>
        )}
      </div>
      {item.completed_at && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {item.completed_name && <>{item.completed_name} · </>}
          <time dateTime={item.completed_at}>{new Date(item.completed_at).toLocaleString(tUi.locale)}</time>
        </p>
      )}
    </div>
  );
}

export function useInbox(badgeOnly = false) {
  const [feed, set] = useState(null),
    [error, fail] = useState(false);
  useEffect(() => {
    let alive = true,
      seq = 0;
    async function refresh() {
      if (document.hidden) return;
      const rev = ++seq;
      try {
        const res = await fetch(endpoint + (badgeOnly ? "?badge=1" : ""), { cache: "no-store" });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (alive && rev === seq) {
          set(data);
          fail(false);
        }
      } catch {
        if (alive && rev === seq) {
          fail(true);
          set(null);
        }
      }
    }
    refresh();
    const timer = setInterval(refresh, 15000);
    window.addEventListener("cc-inbox", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("cc-inbox", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [badgeOnly]);
  return { feed, error };
}
async function mark(id) {
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
      keepalive: true,
    });
  } finally {
    window.dispatchEvent(new Event("cc-inbox"));
  }
}
function DateFilter({ value, onChange }) {
  const tUi = useUiText();
  const [visible, show] = useState(false);
  const day = value ? new Date(value + "T12:00") : undefined;
  return (
    <div className="grid min-w-0 gap-1">
      <label className="text-xs" htmlFor="notification-date">
        {tUi("Date")}
      </label>
      <Popover open={visible} onOpenChange={show}>
        <PopoverTrigger asChild>
          <Button
            id="notification-date"
            variant="outline"
            size="sm"
            className="min-w-0 justify-between font-normal"
          >
            <span className="truncate">{day ? day.toLocaleDateString(tUi.locale) : tUi("All")}</span>
            <CalendarDays className="size-4 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-auto p-0">
          <Calendar
            mode="single"
            selected={day}
            defaultMonth={day}
            onSelect={(next) => {
              onChange(next ? format(next, "yyyy-MM-dd") : "");
              show(false);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => {
              onChange("");
              show(false);
            }}
          >
            {tUi("Clear")}
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function List({ feed, error, compact = false, close }) {
  const tUi = useUiText(),
    [selected, select] = useState(""),
    [q, search] = useState(""),
    [filters, filter] = useState({}),
    [ascending, sort] = useState(false);
  const scroll = useRef(null);
  const updateFilter = (key, value) => filter((current) => ({ ...current, [key]: value }));
  function clearFilters() {
    filter({});
    search("");
    sort(false);
  }
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [selected, q, filters, ascending]);
  useEffect(() => {
    if (!compact && feed && scroll.current && !scroll.current.dataset.restored) {
      const memory = history.state?.inbox;
      if (memory) {
        requestAnimationFrame(() => {
          select(memory.tab);
          filter(memory.filters);
          search(memory.q);
          sort(memory.ascending);
          requestAnimationFrame(() => {
            if (scroll.current) scroll.current.scrollTop = memory.y;
          });
        });
      }
      scroll.current.dataset.restored = "yes";
    }
  }, [feed, compact]);
  if (error)
    return (
      <p className="p-5 text-sm text-destructive" role="alert">
        {tUi("Could not load notifications.")}
      </p>
    );
  if (!feed)
    return (
      <div className="space-y-3 p-4" role="status">
        {!compact && (
          <>
            <Skeleton className="h-10 w-1/2" />
            <Skeleton className="h-14 w-full" />
          </>
        )}
        {[1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-20" />
        ))}
      </div>
    );
  const data = feed.items;
  const sets = {
    "Action required": data.filter(open),
    Unread: data.filter((n) => !n.read_at),
    All: data,
    Completed: data.filter((n) => n.completed_at),
  };
  const tab = selected || (sets["Action required"].length ? "Action required" : "All");
  const list = sets[tab].filter(
    (n) =>
      (n.title + " " + n.detail).toLowerCase().includes(q.toLowerCase()) &&
      Object.entries(filters).every(
        ([k, v]) => !v || (k === "date" ? format(new Date(n.created_at), "yyyy-MM-dd") === v : n[k] === v),
      ),
  );
  if (ascending) list.reverse();
  const groups = Object.groupBy(compact ? list.slice(0, 6) : list, (n) =>
    new Date(n.created_at).toLocaleDateString(tUi.locale, {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
    }),
  );
  const menu = (key, label) => {
    const values = [...new Set(data.map((n) => n[key]).filter(Boolean))];
    if (filters[key] && !values.includes(filters[key])) values.push(filters[key]);
    return (
      <div className="grid min-w-0 gap-1">
        <label className="truncate text-xs" htmlFor={`notification-${key}`}>
          {tUi(label)}
        </label>
        <Select value={filters[key] || "all"} onValueChange={(v) => updateFilter(key, v === "all" ? "" : v)}>
          <SelectTrigger id={`notification-${key}`} className="w-full min-w-0 text-start">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tUi("All")}</SelectItem>
            {values.map((v) => (
              <SelectItem key={v} value={v}>
                {tUi(key === "priority" || key === "status" ? stateLabel(v) : v)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  };
  function visit(n) {
    mark(n.id);
    close?.();
    if (!compact) {
      history.replaceState(
        { ...history.state, inbox: { tab, filters, q, ascending, y: scroll.current.scrollTop } },
        "",
      );
    }
  }
  return (
    <>
      <div className={compact ? "" : "flex shrink-0 flex-wrap items-start gap-3 border-b"}>
        <Tabs value={tab} onValueChange={select} className="min-w-0 flex-1">
          <TabsList className={compact ? "gap-4 px-4" : "border-0"}>
            {Object.entries(sets)
              .filter(([k]) => !compact || k !== "Completed")
              .map(([k, rows]) => (
                <TabsTrigger key={k} value={k} className={compact ? "text-xs" : ""}>
                  {tUi(k)}
                  {k !== "All" && !!rows.length && (
                    <span className="rounded bg-muted px-1.5 text-xs">{rows.length}</span>
                  )}
                </TabsTrigger>
              ))}
          </TabsList>
        </Tabs>
        {!compact && (
          <Button size="sm" variant="ghost" className="mb-1" onClick={() => sort(!ascending)}>
            {ascending ? <ArrowUpNarrowWide /> : <ArrowDownWideNarrow />}
            {tUi(ascending ? "Oldest first" : "Newest first")}
          </Button>
        )}
      </div>
      {!compact && (
        <div className="grid shrink-0 grid-cols-2 items-end gap-3 @min-[560px]:grid-cols-4 @min-[1060px]:grid-cols-[minmax(0,1.75fr)_repeat(5,minmax(0,1fr))_8.25rem_auto]">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="notification-search" className="text-xs">
              {tUi("Search")}
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
              <Input
                id="notification-search"
                className="h-9 ps-9"
                placeholder={tUi("Search notifications")}
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </div>
          </div>
          {menu("category", "Category")}
          {menu("title", "Type")}
          {menu("priority", "Priority")}
          {menu("status", "Status")}
          {menu("assigned_to", "Assigned to")}
          <DateFilter value={filters.date} onChange={(value) => updateFilter("date", value)} />
          <Button size="sm" variant="secondary" onClick={clearFilters}>
            {tUi("Clear")}
          </Button>
        </div>
      )}
      <div
        ref={scroll}
        className={
          compact
            ? "max-h-[50dvh] overflow-y-auto"
            : "min-h-36 flex-1 overflow-y-auto rounded-md border bg-card"
        }
      >
        {!list.length && (
          <div className="grid h-full content-center justify-items-center gap-3 p-8 text-sm text-muted-foreground">
            <Inbox />
            {tUi("No notifications to display")}
          </div>
        )}
        {Object.entries(groups).map(([date, items]) => (
          <section key={date}>
            {!compact && (
              <h2 className="sticky top-0 z-10 border-b bg-muted px-5 py-2 text-xs font-medium text-muted-foreground">
                {date}
              </h2>
            )}
            {items.map((n) => {
              const Icon = n.completed_at
                ? CheckCheck
                : Object.hasOwn(taskIcons, n.kind)
                  ? taskIcons[n.kind]
                  : n.category === "Security"
                    ? ShieldCheck
                    : UserRound;
              const minutes = Math.floor((Date.now() - Date.parse(n.created_at)) / 60000),
                relative = new Intl.RelativeTimeFormat(tUi.locale, { numeric: "auto" }).format(
                  -Math.floor(minutes / (minutes >= 1440 ? 1440 : minutes >= 60 ? 60 : 1)),
                  minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute",
                );
              return (
                <article
                  key={n.id}
                  className={
                    "grid items-center gap-x-3 gap-y-2.5 border-b last:border-b-0 hover:bg-muted/40 " +
                    (compact
                      ? "grid-cols-[auto_minmax(0,1fr)] items-start p-4"
                      : "grid-cols-[auto_minmax(0,1fr)] px-5 py-4 @min-[720px]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[1100px]:grid-cols-[auto_minmax(0,1fr)_minmax(26rem,1.1fr)_8rem_12rem] @min-[1100px]:gap-x-5")
                  }
                >
                  <span
                    className={
                      "relative grid place-items-center rounded-xl " +
                      (compact ? "size-8 " : "size-10 ") +
                      (n.completed_at
                        ? "bg-muted text-muted-foreground"
                        : n.category === "Security"
                          ? "bg-violet-500/10 text-violet-700 dark:text-violet-300"
                          : "bg-sky-500/10 text-sky-700 dark:text-sky-300")
                    }
                  >
                    <Icon aria-hidden="true" className={compact ? "size-4" : "size-5"} />
                    {!n.read_at && (
                      <span className="absolute -end-0.5 -top-0.5 size-2.5 rounded-full bg-emerald-500 ring-2 ring-card">
                        <span className="sr-only">{tUi("Unread")}</span>
                      </span>
                    )}
                  </span>
                  <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                    <Link
                      className={
                        "block w-fit text-sm hover:underline " +
                        (!n.read_at ? "font-semibold" : "font-medium")
                      }
                      href={n.href}
                      onClick={() => visit(n)}
                    >
                      {tUi(n.title)}
                    </Link>
                    <p className="text-sm text-muted-foreground">{n.detail}</p>
                  </div>
                  {!compact && (
                    <div className="col-start-2 min-w-0 @min-[1100px]:col-start-auto">
                      <NotificationBadges item={n} />
                    </div>
                  )}
                  <time
                    className={
                      compact
                        ? "col-start-2 text-xs text-muted-foreground"
                        : "col-start-2 text-xs text-muted-foreground @min-[720px]:col-start-3 @min-[720px]:row-start-1 @min-[720px]:text-end @min-[1100px]:col-start-auto @min-[1100px]:row-start-auto"
                    }
                    dateTime={n.created_at}
                    title={new Date(n.created_at).toLocaleString(tUi.locale)}
                  >
                    {relative}
                  </time>
                  {!compact && (
                    <Button
                      asChild
                      size="sm"
                      className="col-start-2 h-auto min-h-9 w-fit max-w-full justify-between whitespace-normal @min-[720px]:col-start-3 @min-[720px]:w-48 @min-[720px]:justify-self-end @min-[1100px]:col-start-auto"
                      variant="outline"
                    >
                      <Link onClick={() => visit(n)} href={n.href}>
                        {tUi(n.completed_at ? "View details" : n.label)}
                        <ArrowUpRight />
                      </Link>
                    </Button>
                  )}
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </>
  );
}
function BellMenu() {
  const tUi = useUiText(),
    [visible, show] = useState(false),
    inbox = useInbox(!visible),
    count = inbox.feed?.count;
  const label = tUi("Notifications") + (count ? " (" + count + ")" : "");
  return (
    <Popover
      open={visible}
      onOpenChange={(v) => {
        show(v);
        if (v) window.dispatchEvent(new Event("cc-inbox"));
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" title={label} aria-label={label}>
          <Bell className="size-4" />
          {count > 0 && (
            <span className="absolute -right-1 -top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-4 text-white">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(26rem,94vw)] p-0">
        <div className="flex items-center justify-between p-4">
          <strong>{tUi("Notifications")}</strong>
          <Button variant="ghost" size="sm" onClick={() => mark("all")}>
            {tUi("Mark all as read")}
          </Button>
        </div>
        <List {...inbox} feed={inbox.feed?.items ? inbox.feed : null} compact close={() => show(false)} />
        <Link
          className="block border-t p-3 text-center text-sm font-medium hover:underline"
          onClick={() => show(false)}
          href="/notifications"
        >
          {tUi("View all notifications")} →
        </Link>
      </PopoverContent>
    </Popover>
  );
}
export function NotificationBell() {
  const { can } = useAuth();
  return can("notifications:read") ? <BellMenu /> : null;
}
export default function NotificationCenter() {
  const inbox = useInbox(),
    tUi = useUiText();
  return (
    <AdminPageShell>
      <AdminPageHeader
        title={tUi("Notification Center")}
        icon={Bell}
        badges={inbox.feed && <Badge variant="secondary">{inbox.feed.items.length}</Badge>}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={!inbox.feed?.items.some((item) => !item.read_at)}
              onClick={() => mark("all")}
            >
              <CheckCheck />
              {tUi("Mark all as read")}
            </Button>
            <Button onClick={() => window.dispatchEvent(new Event("cc-inbox"))}>{tUi("Refresh")}</Button>
          </>
        }
      />
      <AdminPageContent className="overflow-hidden p-3 lg:p-3">
        <Card className="flex h-full min-h-0 flex-col overflow-hidden">
          <CardContent className="@container flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-6">
            <List {...inbox} />
          </CardContent>
        </Card>
      </AdminPageContent>
    </AdminPageShell>
  );
}
