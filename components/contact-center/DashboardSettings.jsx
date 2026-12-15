"use client";
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  GripVertical,
  Plus,
  RotateCcw,
  X,
  ChartColumn,
  CalendarDays,
  Headset,
  ShieldCheck,
  ChartPie,
  Activity,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import {
  dashboardCatalogs,
  maxTabName,
  maxDashboardTabs,
  validTabName,
  removeDashboardTab,
  dashboardCard,
  defaultDashboard,
  reorder,
} from "@/lib/contact-center/dashboard-layout.mjs";

const icons = {
  mix: ChartPie,
  working: Headset,
  trend: ChartColumn,
  schedule: CalendarDays,
  shift: CalendarDays,
  sla: ShieldCheck,
};
const colors = ["#10b981", "#38bdf8", "#a78bfa", "#fbbf24"];

function Miniature({ format, id }) {
  if (format === "Donut" || format === "Gauge")
    return (
      <div className="flex h-full items-center justify-center gap-5">
        <svg viewBox="0 0 42 42" className="h-full" aria-hidden="true">
          {format === "Donut" ? (
            [40, 30, 20, 10].map((n, i) => (
              <circle
                key={i}
                cx="21"
                cy="21"
                r="17"
                pathLength="100"
                stroke={colors[i]}
                strokeWidth="6"
                fill="none"
                strokeDasharray={n + " 100"}
                strokeDashoffset={-[0, 40, 70, 90][i]}
              />
            ))
          ) : (
            <path
              d="M3 32a18 18 0 0 1 36 0"
              fill="none"
              stroke={colors[0]}
              strokeWidth="5"
              strokeLinecap="round"
              pathLength="100"
              strokeDasharray="92 100"
            />
          )}
        </svg>
        <b className="text-xl">{format === "Gauge" ? "92%" : "42"}</b>
      </div>
    );
  if (format === "Line" || format === "KPI")
    return (
      <div className="flex h-full items-center gap-3">
        {format === "KPI" && (
          <b className="text-2xl">
            {{
              sla: "92%",
              working: 3,
              active: 2,
              waiting: 1,
              received: 47,
              workforce: "6h",
              handlingTime: "4m",
              talkTime: "2h",
            }[id] ?? 42}
          </b>
        )}
        <svg
          className="h-12 min-w-0 flex-1 text-emerald-500"
          viewBox="0 0 160 50"
          preserveAspectRatio="none"
        >
          <polyline
            points="0,43 20,37 38,42 62,18 78,28 102,15 121,23 146,4 160,10"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
        </svg>
      </div>
    );
  if (format === "Columns")
    return (
      <div className="flex h-full items-end gap-2">
        {[30, 60, 45, 80, 56, 95, 52].map((n) => (
          <span
            key={n}
            className="flex-1 rounded-t bg-violet-400"
            style={{ height: n + "%" }}
          />
        ))}
      </div>
    );
  return (
    <div className="grid h-full content-center gap-2">
      {[75, 55, 64].map((n, i) => (
        <div key={i} className="flex items-center gap-2">
          <i
            className="size-2 rounded-full"
            style={{ backgroundColor: colors[i] }}
          />
          <span className="h-1.5 w-1/4 rounded bg-muted-foreground/30" />
          <span className="flex-1 rounded bg-muted">
            <span
              className="block h-1.5 rounded"
              style={{
                backgroundColor: colors[i],
                width: n + "%",
                marginLeft: format === "Timeline" ? i * 12 + "%" : 0,
              }}
            />
          </span>
          {format === "Table" && (
            <span className="h-1.5 w-1/6 rounded bg-muted-foreground/40" />
          )}
        </div>
      ))}
    </div>
  );
}

function Order({ items, onChange, index, title }) {
  const tUi = useUiText();
  return [-1, 1].map((delta) => {
    const Icon = delta < 0 ? ArrowUp : ArrowDown;
    return (
      <Button
        key={delta}
        size="icon"
        className="size-7 shrink-0"
        variant="ghost"
        aria-label={
          delta < 0
            ? tUi("Move {value0} up", { value0: title })
            : tUi("Move {value0} down", { value0: title })
        }
        disabled={!items[index + delta]}
        onClick={() => onChange(reorder(items, index, index + delta))}
      >
        <Icon />
      </Button>
    );
  });
}

function Choices({ title, options, value, onChange }) {
  const tUi = useUiText();
  return (
    <div className="grid gap-2" role="group" aria-label={title}>
      <span className="text-xs text-muted-foreground">{title}</span>
      <div className="flex flex-wrap gap-2">
        {options.map(([id, label]) => (
          <Button
            key={id}
            size="sm"
            variant="outline"
            aria-pressed={id === value}
            className="flex-1 aria-pressed:border-emerald-500 aria-pressed:text-emerald-600 dark:aria-pressed:text-emerald-400"
            onClick={() => onChange(id)}
          >
            {id === value && <Check />}
            {tUi(label)}
          </Button>
        ))}
      </div>
    </div>
  );
}

function TabConfig({ layout, tabTitle, tab, onEdit, select, disabled }) {
  const tUi = useUiText();
  const [name, setName] = useState("");
  const duplicate = layout.some(
    (row) =>
      tabTitle(row).trim().normalize().toLowerCase() ===
      name.trim().normalize().toLowerCase(),
  );
  function add(event) {
    event.preventDefault();
    if (
      !validTabName(name) ||
      duplicate ||
      layout.length >= maxDashboardTabs ||
      disabled
    )
      return;
    const id =
      "custom-" +
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    onEdit([...layout, { id, name: name.trim(), cards: [] }]);
    select(id);
    setName("");
  }
  return (
    <>
      <form className="space-y-2 pb-2" onSubmit={add}>
        <div className="flex flex-wrap gap-2">
          <Input
            className="min-w-0 flex-[1_1_9rem]"
            placeholder={tUi("New tab name")}
            aria-label={tUi("New tab name")}
            maxLength={maxTabName}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={
              !validTabName(name) ||
              duplicate ||
              layout.length >= maxDashboardTabs
            }
          >
            <Plus />
            {tUi("Add tab")}
          </Button>
        </div>
        {duplicate && name.trim() ? (
          <p className="text-xs text-destructive">
            {tUi("Give each tab a unique name.")}
          </p>
        ) : null}
        {layout.length >= maxDashboardTabs && (
          <p className="text-xs text-muted-foreground">
            {tUi("Tab limit reached.")}
          </p>
        )}
      </form>
      {layout.map((row, i) => {
        const title = tabTitle(row);
        return (
          <div
            key={row.id}
            className={
              "rounded-lg border bg-muted/30 p-2 " +
              (row.id === tab ? "border-emerald-500/60" : "")
            }
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const source = event.dataTransfer.getData("application/x-cc-tab");
              const from = layout.findIndex((item) => item.id === source);
              if (!disabled && from >= 0) onEdit(reorder(layout, from, i));
            }}
          >
            <div className="flex items-center gap-1">
              <span
                draggable={!disabled}
                className="cursor-grab p-1 text-muted-foreground"
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("application/x-cc-tab", row.id);
                }}
              >
                <GripVertical className="size-4" />
              </span>
              <Input
                className="min-w-0 flex-1"
                aria-label={tUi("Tab name {value0}", { value0: i + 1 })}
                value={title}
                maxLength={maxTabName}
                onFocus={() => select(row.id)}
                onChange={(event) =>
                  onEdit(
                    layout.map((item) =>
                      item.id === row.id
                        ? { ...item, name: event.target.value }
                        : item,
                    ),
                  )
                }
              />
              <Order items={layout} index={i} onChange={onEdit} title={title} />
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    disabled={layout.length === 1}
                    aria-label={tUi("Delete tab {value0}", { value0: title })}
                  >
                    <X />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {tUi("Delete tab {value0}?", { value0: title })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {tUi(
                        "This removes the tab and its cards from your layout. Other tabs keep their cards.",
                      )}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{tUi("Cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={disabled || layout.length === 1}
                      onClick={() => {
                        const next = removeDashboardTab(layout, row.id);
                        if (row.id === tab)
                          select(next[Math.min(i, next.length - 1)].id);
                        onEdit(next);
                      }}
                    >
                      {tUi("Delete tab")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </div>
        );
      })}
      {layout.length === 1 && (
        <p className="text-xs text-muted-foreground">
          {tUi("Keep at least one tab.")}
        </p>
      )}
    </>
  );
}

export default function DashboardSettings({
  scope,
  tabTitle,
  layout,
  current,
  onEdit,
  available,
  switcher,
  select,
  disabled,
}) {
  const tUi = useUiText();
  const [filter, setFilter] = useState("all");
  const {
    tabs: dashboardTabs,
    cards: dashboardCards,
    groups,
  } = dashboardCatalogs[scope];
  const [selected, choose] = useState(null);
  const [configuring, configure] = useState(false);
  const { cards, id: tab } = current;
  const gallery = Object.keys(dashboardCards).filter(
    (id) => available(id) && (filter === "all" || groups[filter].includes(id)),
  );

  const update = (items) =>
    onEdit(
      layout.map((row) =>
        row.id !== tab
          ? row
          : {
              ...row,
              cards: [...items, ...row.cards.filter((c) => !available(c.id))],
            },
      ),
    );
  const change = (id, patch) =>
    update(cards.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const panel = "min-w-0 min-h-0 rounded-2xl bg-card border p-4";
  return (
    <fieldset
      disabled={disabled}
      className="grid min-w-0 min-h-0 flex-1 gap-3 overflow-y-auto grid-rows-[minmax(24rem,65%)_auto] @3xl:grid-rows-[minmax(0,1fr)] @3xl:grid-cols-[minmax(0,1fr)_minmax(19rem,35%)] @3xl:overflow-hidden"
    >
      <Tabs
        value={tab}
        onValueChange={(id) => {
          select(id);
          choose(null);
          configure(false);
        }}
        className={panel + " overflow-hidden"}
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{tUi("Dashboard settings")}</h2>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={configuring}
            onClick={() => configure(!configuring)}
          >
            <ArrowUpDown />
            {tUi("Tab config")}
          </Button>
        </div>
        {switcher}
        <TabsContent value={tab} className="flex min-h-0 flex-col gap-3 pt-2">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              {tUi("Card gallery")}
              <Badge variant="secondary">{gallery.length}</Badge>
            </h3>
            <Select value={filter} onValueChange={setFilter}>
              <SelectTrigger
                className="w-auto"
                aria-label={tUi("Card category")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tUi("All cards")}</SelectItem>
                {Object.entries(dashboardTabs).map(([id, title]) => (
                  <SelectItem key={id} value={id}>
                    {tUi(title)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div
            key={filter}
            data-testid="dashboard-gallery"
            className="grid min-h-0 auto-rows-max content-start grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3 p-1 overflow-y-auto @3xl:overscroll-contain"
          >
            {gallery.map((id) => {
              const added = cards.find((c) => c.id === id);
              const [title, initial] = dashboardCards[id],
                format = added?.format || initial;
              return (
                <button
                  key={id}
                  className="flex min-w-0 flex-col gap-3 rounded-xl border bg-muted/30 p-3 text-left hover:bg-muted/70 aria-pressed:border-emerald-500 aria-pressed:ring-1 aria-pressed:ring-emerald-500/30"
                  aria-pressed={!!added}
                  onClick={() => {
                    if (!added)
                      update([...cards, dashboardCard(id, "half", initial)]);
                    choose(id);
                    configure(false);
                  }}
                >
                  <span className="flex w-full items-center justify-between gap-2 text-sm font-medium">
                    {tUi(title)}
                    {added ? (
                      <Check className="size-5 shrink-0 rounded bg-emerald-500 p-0.5 text-black" />
                    ) : (
                      <Plus className="size-5 shrink-0 rounded border" />
                    )}
                  </span>
                  <div aria-hidden="true" className="h-14 w-full">
                    <Miniature format={format} id={id} />
                  </div>
                  <span className="flex w-full justify-between text-xs text-muted-foreground">
                    <span>{tUi(format)}</span>
                    {added ? tUi("Added") : tUi("Add card")}
                  </span>
                </button>
              );
            })}
          </div>
        </TabsContent>
      </Tabs>
      <Card className={panel + " flex flex-col gap-3"}>
        <h3 className="flex items-center justify-between gap-2 font-semibold [overflow-wrap:anywhere]">
          {configuring
            ? tUi("Tab config")
            : tabTitle(current) || tUi("Untitled tab")}
          <Badge variant="secondary">
            {configuring ? layout.length : cards.length}
          </Badge>
        </h3>
        <p className="text-xs text-muted-foreground">
          {configuring
            ? tUi(
                "Drag tabs or use the arrows. The first non-empty tab opens by default.",
              )
            : tUi("Drag cards or use the arrows to reorder.")}
        </p>
        <div className="min-h-0 space-y-2 @3xl:overflow-y-auto">
          {configuring ? (
            <TabConfig
              layout={layout}
              tabTitle={tabTitle}
              tab={tab}
              onEdit={onEdit}
              select={(id) => {
                select(id);
                choose(null);
              }}
              disabled={disabled}
            />
          ) : (
            cards.map(({ id, width, format }, i) => {
              const [name, ...formats] = dashboardCards[id],
                title = tUi(name),
                Icon = icons[id] || Activity;
              return (
                <div
                  key={id}
                  className={
                    "rounded-xl border bg-muted/30 " +
                    (selected === id ? "border-emerald-500/60" : "")
                  }
                  draggable={!disabled}
                  onDragStart={(e) =>
                    e.dataTransfer.setData("application/x-cc-card", id)
                  }
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = cards.findIndex(
                      (c) =>
                        c.id ===
                        e.dataTransfer.getData("application/x-cc-card"),
                    );
                    if (from >= 0 && !disabled) update(reorder(cards, from, i));
                  }}
                >
                  <div className="flex items-center gap-1 p-2">
                    <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" />
                    <button
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      aria-expanded={selected === id}
                      onClick={() => choose(selected === id ? null : id)}
                    >
                      <Icon className="size-4 shrink-0 text-emerald-500" />
                      <span className="text-sm [overflow-wrap:anywhere]">
                        {title}
                        <small className="block text-muted-foreground">
                          {tUi(format)} ·{" "}
                          {width === "half" ? tUi("Half") : tUi("Full")}
                        </small>
                      </span>
                    </button>
                    <Order
                      items={cards}
                      onChange={update}
                      index={i}
                      title={title}
                    />
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7 shrink-0"
                      aria-label={tUi("Remove {value0}", { value0: title })}
                      onClick={() => update(cards.filter((c) => c.id !== id))}
                    >
                      <X />
                    </Button>
                  </div>
                  {selected === id && (
                    <div className="space-y-3 border-t p-3">
                      {formats.length > 1 && (
                        <Choices
                          title={tUi("Visualization")}
                          options={formats.map((f) => [f, f])}
                          value={format}
                          onChange={(format) => change(id, { format })}
                        />
                      )}
                      <Choices
                        title={tUi("Card width")}
                        options={[
                          ["half", "Half"],
                          ["full", "Full"],
                        ]}
                        value={width}
                        onChange={(width) => change(id, { width })}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
          {!configuring && !cards.length && (
            <p className="py-5 text-sm text-muted-foreground">
              {tUi("Add a card from the gallery. Empty tabs are hidden.")}
            </p>
          )}
        </div>
        <div className="mt-auto border-t pt-3">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm">
                <RotateCcw />
                {tUi("Restore defaults")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{tUi("Restore defaults?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {tUi(
                    "This resets every tab. Save changes to keep the default layout.",
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{tUi("Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    onEdit(defaultDashboard(scope));
                    select("overview");
                    choose(null);
                    setFilter("all");
                    configure(false);
                  }}
                >
                  {tUi("Restore defaults")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </Card>
    </fieldset>
  );
}
