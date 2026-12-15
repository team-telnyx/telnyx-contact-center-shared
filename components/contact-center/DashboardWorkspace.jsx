"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Eye, Settings2 } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  dashboardCatalogs,
  dashboardCardAvailable,
  parseDashboard,
} from "@/lib/contact-center/dashboard-layout.mjs";
import DashboardSettings from "./DashboardSettings";

export default function DashboardWorkspace(props) {
  const { user, loaded } = useAuth();
  const localDraft = useRef(null);
  if (!loaded || !user) return <Skeleton className="h-60" />;
  return (
    <LayoutEditor
      key={JSON.stringify([user.id, props.scope])}
      {...props}
      draftRef={props.draftRef ?? localDraft}
      userId={user.id}
    />
  );
}

function LayoutEditor({
  scope,
  title,
  titleInHeader = false,
  userId,
  viewActions,
  actions,
  draftRef,
  children,
}) {
  const tUi = useUiText();
  const { can } = useAuth();
  const endpoint = "/api/dashboard/layout?scope=" + scope;
  const { tabs: dashboardTabs } = dashboardCatalogs[scope];

  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [tab, select] = useState(null);
  const [mode, setMode] = useState("dashboard");
  const editing = mode === "settings";
  const preview = mode === "preview";
  const tabList = useRef(null);
  useEffect(() => {
    const list = tabList.current;
    const active = list?.querySelector('[role="tab"][aria-selected="true"]');
    if (active && list.scrollWidth > list.clientWidth) {
      const item = active.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (item.right > bounds.right)
        list.scrollLeft += item.right - bounds.right;
      else if (item.left < bounds.left)
        list.scrollLeft += item.left - bounds.left;
    }
  }, [tab, draft, saved, editing]);
  const saveRequest = useRef(null);
  // A new interaction can take over the desktop while a save is in flight.
  useEffect(() => () => saveRequest.current?.abort(), []);
  const [error, fail] = useState("");
  const [loading, retry] = useState(0);
  const [saving, busy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch(endpoint, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw Error();
      const value = parseDashboard((await res.json()).layout, scope);
      if (!value) throw Error();
      if (controller.signal.aborted) return;
      const memory = draftRef.current;
      setSaved(value);
      setDraft(
        memory?.userId === userId && memory.base === JSON.stringify(value)
          ? memory.layout
          : value,
      );
    }
    load().catch(() => {
      if (!controller.signal.aborted)
        fail(tUi("Could not load dashboard settings."));
    });
    return () => controller.abort();
  }, [userId, loading, draftRef, tUi, endpoint, scope]);
  function edit(layout) {
    setDraft(layout);
    draftRef.current = { userId, base: JSON.stringify(saved), layout };
    fail("");
  }
  async function save() {
    const controller = new AbortController();
    saveRequest.current = controller;
    busy(true);
    fail("");
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: draft }),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) throw Error();
      const persisted = parseDashboard((await response.json()).layout, scope);
      if (controller.signal.aborted) return;
      if (!persisted) throw Error();
      draftRef.current = null;
      setDraft(persisted);
      setSaved(persisted);
      setMode("dashboard");
    } catch {
      if (!controller.signal.aborted)
        fail(tUi("Could not save dashboard settings. Try again."));
    } finally {
      saveRequest.current = null;
      busy(false);
    }
  }
  if (!saved)
    return error ? (
      <div role="alert" className="p-5 text-sm">
        {error}{" "}
        <Button
          onClick={() => {
            fail("");
            retry((n) => n + 1);
          }}
        >
          {tUi("Retry")}
        </Button>
      </div>
    ) : (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-14" />
        <div className="grid grid-cols-2 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-52" />
          ))}
        </div>
      </div>
    );

  const layout = mode === "dashboard" ? saved : draft;
  const available = (id) => dashboardCardAvailable(scope, id, can);
  const visible = layout.map((row) => ({
    ...row,
    cards: row.cards.filter((c) => available(c.id)),
  }));
  const tabs = editing ? visible : visible.filter((row) => row.cards.length);
  const tabTitle = (row) => row.name ?? tUi(dashboardTabs[row.id]);
  const hasCards = visible.some((row) => row.cards.length);
  const valid =
    hasCards &&
    !!parseDashboard(draft, scope) &&
    new Set(draft.map((row) => tabTitle(row).trim().normalize().toLowerCase()))
      .size === draft.length;
  const current = tabs.find((row) => row.id === tab) || tabs[0];
  const controlSize = scope === "supervisor" ? "sm" : "default";
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const controls = (
    <>
      {!editing && viewActions}
      <Button
        type="button"
        size={controlSize}
        variant="outline"
        disabled={saving}
        onClick={() =>
          setMode(editing ? (dirty ? "preview" : "dashboard") : "settings")
        }
      >
        {editing ? <Eye /> : <Settings2 />}
        {editing ? tUi("Preview") : tUi("Settings")}
      </Button>
      {(editing || preview) && (
        <Button
          size={controlSize}
          disabled={!valid || saving || !dirty}
          onClick={save}
        >
          <Check />
          {saving ? tUi("Saving…") : tUi("Save changes")}
        </Button>
      )}
    </>
  );
  const switcher = current && (
    <TabsList ref={tabList} aria-label={title}>
      {tabs.map((row) => (
        <TabsTrigger key={row.id} value={row.id}>
          {tabTitle(row) || tUi("Untitled tab")}
        </TabsTrigger>
      ))}
    </TabsList>
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3 @container">
      {actions && createPortal(controls, actions)}
      {(editing || preview) && !valid && (
        <p role="alert" className="text-sm text-destructive">
          {hasCards
            ? tUi("Give each tab a unique name.")
            : tUi("Keep at least one tab with a visible card.")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {editing ? (
        <DashboardSettings
          scope={scope}
          tabTitle={tabTitle}
          layout={draft}
          current={current}
          onEdit={edit}
          available={available}
          switcher={switcher}
          select={select}
          disabled={saving}
        />
      ) : (
        <Card className="flex min-h-0 flex-1 flex-col gap-3 rounded-2xl p-4 lg:p-5">
          {(!titleInHeader || preview) && (
            <div className="flex items-center gap-2">
              {!titleInHeader && (
                <h2 className="text-xl font-semibold tracking-tight">
                  {title}
                </h2>
              )}
              {preview && (
                <span className="text-xs text-muted-foreground">
                  {tUi("Preview")}
                </span>
              )}
            </div>
          )}
          {current ? (
            <Tabs
              className="min-h-0 flex-1"
              value={current.id}
              onValueChange={select}
            >
              {switcher}
              <TabsContent
                value={current.id}
                className="min-h-0 overflow-y-auto pt-2"
              >
                {children(current.cards)}
              </TabsContent>
            </Tabs>
          ) : (
            <p className="text-sm text-muted-foreground">
              {tUi(
                "Choose cards in Dashboard settings to build your dashboard.",
              )}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
