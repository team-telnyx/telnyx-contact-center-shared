"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger, tabsTriggerCompactClass } from "@/components/ui/tabs";
import { useUiText } from "@/components/i18n/use-ui-text";
import { sentimentSignal } from "@/lib/contact-center/live-sentiment.mjs";
import { InteractionChannel } from "../InteractionChannel";
import LiveAnalysis, { clock } from "./LiveAnalysis";
import LiveCopilotPanel from "./LiveCopilotPanel";
import { signed } from "./SentimentBanner";

export default function HistoryReview({
  rows,
  filters,
  pagination,
  onClose,
  onDetails,
  selected,
  setSelected,
  loading,
  loadError,
  formatDuration,
}) {
  const tUi = useUiText();
  const [record, setRecord] = useState(null);
  const item = !loading && !loadError && (rows.find((r) => r.id === selected) || rows[0]);
  const current = item && record?.id === item.id ? record : null;
  const d = current?.data;
  const signal = d && sentimentSignal(d.turns, current.brief?.result, true, d.missingCustomerEnd);
  const time = (at) => clock(at, tUi.locale);
  const tabs = [
    ["journey", tUi("Timeline")],
    ["transcript", ["voice", "video"].includes(item?.interaction_type) ? tUi("Transcript") : tUi("Messages")],
    ["outcome", tUi("Wrap-up")],
  ];
  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col gap-3 overflow-hidden lg:flex-row"
      data-testid="history-review"
    >
      <section className="min-h-0 min-w-0 flex-1 space-y-3 overflow-auto overscroll-contain [scrollbar-width:thin]">
        {filters}
        {loading ? (
          <Skeleton className="h-64" />
        ) : loadError ? (
          <p role="alert" className="text-destructive">
            {loadError}
          </p>
        ) : !item ? (
          <p className="p-4 text-sm text-muted-foreground">{tUi("No matching interactions found.")}</p>
        ) : (
          <div className="overflow-hidden rounded-2xl border bg-card">
            <div className="max-h-72 overflow-y-auto [scrollbar-width:thin]">
              {rows.map((row) => {
                const active = row.id === item.id;
                const name =
                  row.from_name || (row.direction === "outbound" ? row.to_number : row.from_number);
                const score = active ? signal?.value : null;
                return (
                  <button
                    type="button"
                    key={row.id}
                    data-testid="history-review-row"
                    aria-pressed={active}
                    onClick={() => {
                      if (!active) {
                        setRecord(null);
                        setSelected(row.id);
                      }
                    }}
                    className="flex w-full items-center gap-3 border-b border-l-[3px] border-l-transparent px-3 py-2.5 text-left text-xs hover:bg-muted aria-pressed:border-l-emerald-500 aria-pressed:bg-emerald-500/10"
                  >
                    <InteractionChannel channel={row.interaction_type} />
                    <span className="min-w-0 flex-1">
                      <strong className="block truncate font-semibold">{name || row.id}</strong>
                      <span className="block truncate text-muted-foreground">
                        {new Date(row.created_at).toLocaleDateString(tUi.locale)} · {time(row.created_at)}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{row.queue_name || "—"}</span>
                      <span className="block truncate text-muted-foreground">
                        {row.agent_name || row.agent_username || "—"}
                      </span>
                    </span>
                    <span className="text-right tabular-nums">
                      {formatDuration(row.interaction_duration_seconds)}
                      <span className="block text-muted-foreground">{row.state}</span>
                    </span>
                    {score != null && (
                      <span
                        aria-label={tUi("Final customer sentiment")}
                        className={
                          score < -15
                            ? "text-red-500"
                            : score > 15
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-sky-500"
                        }
                      >
                        {signed(score)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="space-y-2 p-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={item.id}>
                  {item.id}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tUi("Preview interaction {value0}", { value0: item.id })}
                  onClick={() => onDetails(item)}
                >
                  <Info />
                </Button>
                <Button variant="ghost" size="icon" asChild>
                  <Link
                    aria-label={tUi("Open interaction {value0}", { value0: item.id })}
                    href={`/supervisor/interactions-history/${item.id}`}
                  >
                    <ExternalLink />
                  </Link>
                </Button>
              </div>
              {current?.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {tUi("Interaction unavailable")}
                </p>
              ) : !d ? (
                <div className="space-y-2">
                  <Skeleton className="h-8" />
                  <Skeleton className="h-28" />
                </div>
              ) : (
                <Tabs defaultValue="journey">
                  <TabsList className="gap-4">
                    {tabs.map(([key, label]) => (
                      <TabsTrigger className={tabsTriggerCompactClass} value={key} key={key}>
                        {label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {tabs.map(([key]) => (
                    <TabsContent
                      value={key}
                      key={key}
                      className="max-h-80 space-y-3 overflow-y-auto py-2 text-[13px] [overflow-wrap:anywhere] [scrollbar-width:thin]"
                    >
                      <LiveAnalysis
                        data={d}
                        view={key}
                        signal={signal}
                        brief={current.brief}
                        now={Date.parse(d.ended)}
                      />
                    </TabsContent>
                  ))}
                </Tabs>
              )}
            </div>
          </div>
        )}
        {pagination}
      </section>
      {item ? (
        <LiveCopilotPanel
          section="history"
          key={item.id}
          interaction={item}
          onClose={onClose}
          onRecord={setRecord}
        />
      ) : loading ? (
        <Skeleton className="h-[60%] w-full shrink-0 lg:h-full lg:w-[clamp(380px,34vw,510px)]" />
      ) : null}
    </div>
  );
}
