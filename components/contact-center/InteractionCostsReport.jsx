"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Calculator, Coins, Layers, ReceiptText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetHeader,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useUiText } from "@/components/i18n/use-ui-text";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import {
  InteractionCostBreakdown,
  InteractionCostSkeleton,
  formatInteractionCost,
} from "./AiConversationCostsTab";

const palette = [
  "#3280c8",
  "#259278",
  "#cb9336",
  "#a0649d",
  "#7b79be",
  "#36a49e",
  "#ad725d",
];
const stateColors = {
  matched: "#248976",
  partial: "#cb963e",
  pending: "#8098ac",
  unavailable: "#929ea1",
};
const statusLabel = {
  matched: "Matched",
  partial: "Partial",
  pending: "Pending",
  unavailable: "Unavailable",
};
const groupLabels = {
  channel: "Channel",
  queue: "Queue",
  product: "Product",
  direction: "Direction",
};
const panel = "min-w-0 rounded-2xl border bg-card p-4 shadow-sm";
const selectClass = "h-9 rounded-lg border bg-background px-2 text-sm";
const cell = "border-b px-3 py-2 text-left";
const endpoint = "/api/contact-center/analytics/interaction-costs";

function useCostReport(query, revision) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(endpoint + "?" + query, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) throw new Error("Could not load interaction costs");
        const data = await res.json();
        if (!controller.signal.aborted) setSnapshot({ query, revision, data });
      } catch {
        if (!controller.signal.aborted)
          setSnapshot({ query, revision, error: true });
      }
    })();
    return () => controller.abort();
  }, [query, revision]);
  return snapshot?.query === query && snapshot?.revision === revision
    ? snapshot
    : null;
}
function ReportSkeleton() {
  return (
    <div aria-busy="true" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <Skeleton key={n} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-56 rounded-xl" />
      <Skeleton className="h-40 rounded-xl" />
    </div>
  );
}
function CostDetail({ interaction, params, revision, onClose }) {
  const tUi = useUiText();
  const query = new URLSearchParams(params);
  query.delete("page");
  query.delete("member");
  query.delete("bucket");
  query.set("interaction", interaction);
  const snapshot = useCostReport(query.toString(), revision),
    detail = snapshot?.data,
    item = detail?.items?.[0];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full overflow-y-auto p-5 sm:max-w-[620px]">
        <SheetHeader className="p-0">
          <SheetTitle>{tUi("Interaction detail")}</SheetTitle>
        </SheetHeader>
        {!snapshot ? (
          <InteractionCostSkeleton />
        ) : snapshot.error ? (
          <p role="alert">{tUi("Could not load interaction costs")}</p>
        ) : (
          item && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <b className="text-foreground">
                  {tUi(channelDefinition(item.channel).label)}
                </b>
                <span>{item.queues}</span>
                <span>·</span>
                <span>{tUi(statusLabel[item.status])}</span>
              </div>
              {detail.events.length ? (
                <InteractionCostBreakdown
                  events={detail.events.map((e) => ({
                    ...e,
                    currency: detail.currency,
                    cost: Number(e.cost),
                  }))}
                  totalCost={item.spend}
                  currency={detail.currency}
                  label={
                    item.status === "partial"
                      ? tUi("Known cost")
                      : item.channel === "voice"
                        ? tUi("Known call cost in this range")
                        : tUi("Known cost in this range")
                  }
                />
              ) : (
                <p className="rounded-xl border p-4 text-sm">
                  {tUi("No published cost for this interaction.")}
                </p>
              )}
              {item.work_id && (
                <Link
                  className="text-sm font-medium text-emerald-700 underline dark:text-telnyx-green"
                  href={"/supervisor/interactions-history/" + item.work_id}
                >
                  {tUi("Open in Interactions History")}
                </Link>
              )}
            </>
          )
        )}
      </SheetContent>
    </Sheet>
  );
}
function CostTimelineTooltip({ active, label, payload, formatBucket, formatCost }) {
  if (!active || !payload?.length) return null;
  return (
    <div role="status" className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg">
      <p className="mb-1.5 font-medium text-muted-foreground">{formatBucket(label)}</p>
      <dl className="space-y-1">
        {payload.map(({ dataKey, name, color, value }) => (
          <div key={dataKey} className="flex items-center justify-between gap-5">
            <dt className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
              {name}
            </dt>
            <dd className="font-mono font-semibold tabular-nums text-teal-700 dark:text-teal-300">{formatCost(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function CostResults({
  base,
  group,
  interval,
  revision,
  currency,
  setCurrency,
}) {
  const tUi = useUiText();
  const [tab, setTab] = useState("breakdown"),
    [page, setPage] = useState(1),
    [drill, setDrill] = useState(null),
    [interaction, setInteraction] = useState(null);
  const query = new URLSearchParams(base);
  query.set("group", group);
  query.set("interval", interval);
  query.set("page", page);
  if (currency) query.set("currency", currency);
  if (drill) query.set(drill.key, drill.value);
  const snapshot = useCostReport(query.toString(), revision);
  function selectDrill(key, value) {
    setDrill({ key, value });
    setPage(1);
    setTab("interactions");
  }
  function groupName(value) {
    if (group === "channel") return tUi(channelDefinition(value).label);
    return group === "queue" && value !== "Unassigned" ? value : tUi(value);
  }
  if (!snapshot) return <ReportSkeleton />;
  if (snapshot.error)
    return (
      <p role="alert" className={panel}>
        {tUi("Could not load interaction costs")}
      </p>
    );
  const data = snapshot.data,
    totals = data.totals;
  const money = (value) => formatInteractionCost(value, data.currency);
  const stats = [
    [Coins, tUi("Known spend"), money(totals.spend)],
    [Layers, tUi("Interactions"), totals.interactions],
    [ReceiptText, tUi("With an amount"), totals.priced],
    [Calculator, tUi("Average known cost"), money(totals.average)],
  ];
  // Series keys are internal indexes. Queue names may contain dots or brackets.
  const withSpend = data.groups.filter((g) => g.spend != null);
  const categories = withSpend.slice(0, 7).map((g) => g.category);
  const hasOther = withSpend.length > categories.length;
  const chart = data.timeline.map((point) => {
    const row = { bucket: point.bucket };
    categories.forEach((category, i) => {
      if (point.amounts[category] != null)
        row["s" + i] = Number(point.amounts[category]);
    });
    if (hasOther) {
      const other = Object.entries(point.amounts).filter(
        ([name]) => !categories.includes(name),
      );
      if (other.length)
        row.other = other.reduce((sum, [, n]) => sum + Number(n), 0);
    }
    return row;
  });
  const lastPage = Math.max(1, Math.ceil(totals.interactions / data.pageSize));
  const coverage = totals.interactions
    ? Math.round((100 * totals.matched) / totals.interactions) + "%"
    : "—";
  const bucketLabel = (date) =>
    !/^\d{4}-\d{2}-\d{2}$/.test(date)
      ? ""
      : new Intl.DateTimeFormat(
          undefined,
          interval === "month"
            ? { month: "short", year: "numeric", timeZone: "UTC" }
            : { month: "short", day: "numeric", timeZone: "UTC" },
        ).format(new Date(date + "T12:00:00Z"));
  return (
    <>
      {(drill || data.currencies.length > 1 || currency) && (
        <div className="flex flex-wrap items-center gap-3">
          {drill && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDrill(null);
                setPage(1);
              }}
            >
              {drill.key === "bucket"
                ? bucketLabel(drill.value)
                : groupName(drill.value)}{" "}
              ×
            </Button>
          )}
          {(data.currencies.length > 1 || currency) && (
            <label>
              {tUi("Currency")}{" "}
              <select
                className={selectClass}
                value={data.currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {[...new Set([...data.currencies, data.currency])].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map(([Icon, label, value]) => (
          <article key={label} className={panel}>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon size={16} />
              {label}
            </div>
            <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {value}
            </p>
          </article>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(235px,1fr)]">
        <section className={panel}>
          <h2 className="font-semibold">{tUi("Cost over time")}</h2>
          <p className="mb-2 text-xs text-muted-foreground">
            {data.currency} · {base.get("timezone")}
          </p>
          {totals.priced > 0 ? (
            <ResponsiveContainer width="100%" height={225}>
              <BarChart
                data={chart}
                stackOffset="sign"
                onClick={(state) => {
                  if (state?.activeLabel)
                    selectDrill("bucket", String(state.activeLabel));
                }}
              >
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="bucket"
                  tickFormatter={bucketLabel}
                  tickLine={false}
                  minTickGap={20}
                  fontSize={11}
                />
                <YAxis width={55} tickLine={false} fontSize={11} />
                <Tooltip
                  cursor={{ fill: "var(--muted-foreground)", fillOpacity: 0.1 }}
                  wrapperStyle={{ borderRadius: 8 }}
                  content={<CostTimelineTooltip formatBucket={bucketLabel} formatCost={money} />}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {categories.map((name, i) => (
                  <Bar
                    key={name}
                    dataKey={"s" + i}
                    name={groupName(name)}
                    fill={palette[i]}
                    stackId="spend"
                    isAnimationActive={false}
                  />
                ))}
                {hasOther && (
                  <Bar
                    dataKey="other"
                    name={tUi("Other")}
                    fill="#93a0a4"
                    stackId="spend"
                  />
                )}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="grid h-48 place-items-center text-sm text-muted-foreground">
              {totals.interactions
                ? tUi("No published amounts")
                : tUi("No interactions in this range")}
            </p>
          )}
          {totals.priced > 0 && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                {tUi("Timeline values")}
              </summary>
              <div className="max-h-48 overflow-auto">
                <table className="mt-2 w-full">
                  <thead>
                    <tr>
                      <th className={cell}>{tUi("Period")}</th>
                      <th className={cell}>{tUi("Known spend")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.timeline.map((point) => (
                      <tr key={point.bucket}>
                        <td className={cell}>
                          <button
                            className="underline"
                            onClick={() => selectDrill("bucket", point.bucket)}
                          >
                            {bucketLabel(point.bucket)}
                          </button>
                        </td>
                        <td className={cell}>{money(point.spend)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
        <section className={panel}>
          <h2 className="font-semibold">{tUi("Billing coverage")}</h2>
          <div className="my-3 text-2xl font-semibold">
            {coverage}{" "}
            <small className="text-xs font-normal text-muted-foreground">
              {tUi("fully matched")}
            </small>
          </div>
          <div className="mb-3 flex h-2 overflow-hidden rounded-md">
            {Object.keys(statusLabel).map(
              (s) =>
                totals[s] > 0 && (
                  <i
                    key={s}
                    style={{ flex: totals[s], background: stateColors[s] }}
                  />
                ),
            )}
          </div>
          {Object.entries(statusLabel).map(([s, label]) => (
            <div key={s} className="flex justify-between text-sm">
              <span>
                <i
                  className="mr-2 inline-block size-2 rounded-sm"
                  style={{ background: stateColors[s] }}
                />
                {tUi(label)}
              </span>
              <b>{totals[s]}</b>
            </div>
          ))}
          {data.refreshed && (
            <p className="mt-2 text-xs text-muted-foreground">
              {tUi("Last checked")} ·{" "}
              {new Date(data.refreshed).toLocaleString()}
            </p>
          )}
        </section>
      </div>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className={panel + " flex min-h-52 flex-1 flex-col overflow-hidden"}
      >
        <TabsList>
          <TabsTrigger value="breakdown">{tUi("Breakdown")}</TabsTrigger>
          <TabsTrigger value="interactions">{tUi("Interactions")}</TabsTrigger>
        </TabsList>
        <TabsContent value="breakdown" className="min-h-0 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card">
              <tr>
                {[
                  tUi(groupLabels[group]),
                  tUi("Known spend"),
                  tUi("Share of spend"),
                  tUi("With an amount"),
                  tUi("Interactions"),
                ].map((h) => (
                  <th key={h} className={cell}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.groups.map((row) => (
                <tr key={row.category}>
                  <td className={cell}>
                    <button
                      className="font-medium underline"
                      onClick={() => selectDrill("member", row.category)}
                    >
                      {groupName(row.category)}
                    </button>
                  </td>
                  <td className={cell}>{money(row.spend)}</td>
                  <td className={cell}>
                    {row.spend !== null && Number(totals.spend) > 0
                      ? (
                          (100 * Number(row.spend)) /
                          Number(totals.spend)
                        ).toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        }) + "%"
                      : "—"}
                  </td>
                  <td className={cell}>{row.priced}</td>
                  <td className={cell}>{row.interactions}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.groups.length && (
            <p className="p-3 text-muted-foreground">
              {totals.interactions
                ? tUi("No published amounts")
                : tUi("No interactions in this range")}
            </p>
          )}
        </TabsContent>
        <TabsContent value="interactions" className="flex min-h-0 flex-col">
          <div className="min-h-0 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card">
                <tr>
                  {[
                    tUi("Interaction"),
                    tUi("Channel"),
                    tUi("Queue"),
                    tUi("Status"),
                    tUi("Known spend"),
                  ].map((h) => (
                    <th key={h} className={cell}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.interaction_id}>
                    <td className={cell}>
                      <button
                        title={row.interaction_id}
                        className="font-medium underline"
                        onClick={() => setInteraction(row.interaction_id)}
                      >
                        {new Date(row.at).toLocaleString()}
                      </button>
                    </td>
                    <td className={cell}>
                      {tUi(channelDefinition(row.channel).label)}
                    </td>
                    <td className={cell}>{row.queues}</td>
                    <td className={cell}>{tUi(statusLabel[row.status])}</td>
                    <td className={cell}>{money(row.spend)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!totals.interactions && (
            <p className="p-3 text-muted-foreground">
              {tUi("No interactions in this range")}
            </p>
          )}
          {lastPage > 1 && (
            <div className="mt-2 flex items-center justify-end gap-3 text-sm">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                {tUi("Previous")}
              </Button>
              {page} / {lastPage}
              <Button
                variant="outline"
                size="sm"
                disabled={page >= lastPage}
                onClick={() => setPage(page + 1)}
              >
                {tUi("Next")}
              </Button>
            </div>
          )}
        </TabsContent>
      </Tabs>
      {interaction && (
        <CostDetail
          interaction={interaction}
          params={query}
          revision={revision}
          onClose={() => setInteraction(null)}
        />
      )}
    </>
  );
}
export default function InteractionCostsReport({
  filters,
  from,
  to,
  queue,
  channel,
  refreshNonce,
}) {
  const tUi = useUiText();
  const [group, setGroup] = useState("channel"),
    [interval, setInterval] = useState("day"),
    [currency, setCurrency] = useState("");
  const params = new URLSearchParams({
    from: from || "",
    to: to || "",
    channel,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  if (queue !== "all") params.set("queue", queue);
  return (
    <section className="flex h-full min-h-0 flex-col gap-3">
      <div className="shrink-0">{filters}</div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">
          {tUi("Interaction costs")}
        </h1>
        <label className="text-sm">
          {tUi("Group by")}{" "}
          <select
            className={selectClass}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
          >
            {Object.entries(groupLabels).map(([k, label]) => (
              <option key={k} value={k}>
                {tUi(label)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          {tUi("Interval")}{" "}
          <select
            className={selectClass}
            value={interval}
            onChange={(e) => setInterval(e.target.value)}
          >
            {["day", "week", "month"].map((k, i) => (
              <option key={k} value={k}>
                {[tUi("Day"), tUi("Week"), tUi("Month")][i]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {from && to && from < to ? (
          <CostResults
            key={[params, group, interval, currency].join("|")}
            base={params}
            group={group}
            interval={interval}
            currency={currency}
            setCurrency={setCurrency}
            revision={refreshNonce}
          />
        ) : (
          <p role="alert">{tUi("Choose a valid date range")}</p>
        )}
      </div>
    </section>
  );
}
