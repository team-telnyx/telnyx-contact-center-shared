"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, Megaphone, Pin, Plus } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "@/components/ui/sheet";
import {
  AdminPageShell,
  AdminPageContent,
  AdminPageHeader,
} from "@/components/contact-center/WorkspacePageLayout";

const endpoint = "/api/home/announcements";

export function useHomeData(path) {
  const [retry, reload] = useState(0);
  const [state, set] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { cache: "no-store", signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error();
        return res.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) set({ data });
      })
      .catch(() => {
        if (!controller.signal.aborted) set({ error: true });
      });
    return () => controller.abort();
  }, [path, retry]);
  return {
    ...state,
    refresh: () => {
      set({});
      reload((n) => n + 1);
    },
  };
}

export function HomeLoading({ state, children }) {
  const tUi = useUiText();
  if (state.error)
    return (
      <div role="alert" className="text-sm text-destructive">
        {tUi("Unable to load data.")}{" "}
        <Button size="sm" variant="outline" onClick={state.refresh}>
          {tUi("Retry")}
        </Button>
      </div>
    );
  if (!state.data)
    return (
      <div aria-busy="true" className="grid gap-3">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  return children;
}

function Editor({ item, onClose, onSaved }) {
  const tUi = useUiText();
  const [draft, set] = useState({ ...item, published: !!item.published_at });
  const [saving, busy] = useState(false);
  const [error, fail] = useState("");
  const edit = (key, value) => set((prev) => ({ ...prev, [key]: value }));
  async function submit(event) {
    event.preventDefault();
    busy(true);
    fail("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (res.ok) return onSaved();
      fail(
        res.status === 409
          ? tUi("This announcement has changed. Refresh and retry.")
          : tUi("Could not save announcement."),
      );
    } catch {
      fail(tUi("Could not save announcement."));
    }
    busy(false);
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <SheetContent side="right" className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {item.id ? tUi("Edit announcement") : tUi("New announcement")}
          </SheetTitle>
          <SheetDescription>
            {tUi("Published announcements are visible to everyone on Home.")}
          </SheetDescription>
        </SheetHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
          <fieldset
            disabled={saving}
            className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 text-sm"
          >
            <label className="grid gap-2">
              {tUi("Title")}
              <Input
                required
                maxLength={150}
                value={draft.title}
                onChange={(e) => edit("title", e.target.value)}
              />
            </label>
            <label className="grid gap-2">
              {tUi("Message")}
              <Textarea
                required
                maxLength={10000}
                className="min-h-56"
                value={draft.body}
                onChange={(e) => edit("body", e.target.value)}
              />
            </label>
            <label className="flex items-center justify-between">
              {tUi("Pin to top")}
              <Switch
                checked={draft.pinned}
                onCheckedChange={(v) => edit("pinned", v)}
              />
            </label>
            <label className="flex items-center justify-between">
              {tUi("Published")}
              <Switch
                checked={draft.published}
                onCheckedChange={(v) => edit("published", v)}
              />
            </label>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </fieldset>
          <SheetFooter>
            <Button
              type="submit"
              disabled={saving || !draft.title.trim() || !draft.body.trim()}
            >
              {draft.published ? tUi("Save and publish") : tUi("Save draft")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

export function Announcements({ manage = false }) {
  const tUi = useUiText();
  const { can } = useAuth();
  const state = useHomeData(endpoint + (manage ? "?manage=1" : ""));
  const [item, select] = useState(null);
  const date = (value) =>
    new Date(value).toLocaleDateString(tUi.locale, { dateStyle: "medium" });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Megaphone className="size-5 text-sky-500" />
          {manage ? tUi("Published and drafts") : tUi("Announcements")}
        </h2>
        {manage ? (
          <Button
            size="sm"
            onClick={() => select({ title: "", body: "", pinned: false })}
          >
            <Plus />
            {tUi("New announcement")}
          </Button>
        ) : (
          can("system_settings:update") && (
            <Button asChild size="sm" variant="outline">
              <Link href="/announcements">{tUi("Manage")}</Link>
            </Button>
          )
        )}
      </div>
      <HomeLoading state={state}>
        <div className="min-h-0 divide-y overflow-y-auto">
          {state.data?.items.length === 0 && (
            <p className="py-5 text-sm text-muted-foreground">
              {tUi("No announcements yet.")}
            </p>
          )}
          {state.data?.items.map((row) => (
            <button
              key={row.id}
              type="button"
              className="flex w-full items-center gap-3 py-4 text-left hover:bg-muted/50"
              onClick={() => select(row)}
            >
              {row.pinned ? (
                <Pin className="size-4 shrink-0 text-amber-500" />
              ) : (
                <Megaphone className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="grid min-w-0 flex-1 gap-1">
                <strong className="truncate text-sm font-medium">
                  {row.title}
                </strong>
                <span className="text-xs text-muted-foreground">
                  {row.pinned && tUi("Pinned") + " · "}
                  {date(row.published_at || row.updated_at)}
                </span>
              </span>
              {manage && (
                <Badge variant="outline">
                  {row.published_at ? tUi("Published") : tUi("Draft")}
                </Badge>
              )}
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      </HomeLoading>
      {item &&
        (manage ? (
          <Editor
            item={item}
            onClose={() => select(null)}
            onSaved={() => {
              select(null);
              state.refresh();
            }}
          />
        ) : (
          <Sheet
            open
            onOpenChange={(o) => {
              if (!o) select(null);
            }}
          >
            <SheetContent side="right" className="sm:max-w-lg">
              <SheetHeader className="border-b p-6">
                <SheetDescription>
                  {tUi("Announcements")} · {date(item.published_at)}
                </SheetDescription>
                <SheetTitle className="text-xl [overflow-wrap:anywhere]">
                  {item.title}
                </SheetTitle>
              </SheetHeader>
              <article className="overflow-y-auto whitespace-pre-wrap px-6 pb-6 text-sm leading-7 [overflow-wrap:anywhere]">
                {item.body}
              </article>
            </SheetContent>
          </Sheet>
        ))}
    </>
  );
}
export function AnnouncementManager() {
  const tUi = useUiText();
  return (
    <AdminPageShell>
      <AdminPageHeader
        title={tUi("Announcements")}
        actions={
          <Button variant="outline" asChild>
            <Link href="/">
              <ArrowLeft />
              {tUi("Home")}
            </Link>
          </Button>
        }
      />
      <AdminPageContent>
        <Card className="flex h-full flex-col gap-4 p-5">
          <Announcements manage />
        </Card>
      </AdminPageContent>
    </AdminPageShell>
  );
}
