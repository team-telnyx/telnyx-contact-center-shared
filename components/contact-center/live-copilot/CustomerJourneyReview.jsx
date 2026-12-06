"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Activity, ArrowDownLeft, ArrowUpRight, CalendarDays, Layers, RefreshCw } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, tabsTriggerCompactClass } from "@/components/ui/tabs";
import { slaVerdict } from "@/lib/contact-center/sla-display.mjs";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import { EventHandler, eventTitle, groupJourneyDays, JourneyChannels } from "../JourneyEvent";
import { InteractionChannel } from "../InteractionChannel";
import { Metrics, SentimentHistory } from "./LiveAnalysis";
import { SlaBadge } from "./ServiceReview";
import { signed } from "./SentimentBanner";

const pct = (n) => (n == null ? "—" : Number(n.toFixed(1)) + "%");

function JourneySla({ sla }) {
  const tUi = useUiText();
  if (!sla.denominator)
    return (
      <div className="rounded-xl border p-3 text-muted-foreground">{tUi("No eligible SLA measurements")}</div>
    );
  return (
    <section className="space-y-2.5 rounded-xl border bg-muted/30 p-3">
      <div className="flex items-baseline justify-between gap-3">
        <strong>{tUi("SLA compliance")}</strong>
        <strong className="text-lg tabular-nums">{pct(sla.rate)}</strong>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full">
        {[
          [sla.met, "bg-emerald-500"],
          [sla.breached, "bg-red-500"],
          [sla.unserved, "bg-amber-500"],
        ].map(([n, color]) => (
          <div key={color} className={color} style={{ width: pct((100 * n) / sla.denominator) }} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {["met", "breached", "unserved"].map((key) => (
          <span key={key} className="flex items-center gap-1">
            <SlaBadge state={key} /> {sla[key]}
          </span>
        ))}
      </div>
      {sla.target != null && (
        <div className="text-xs text-muted-foreground">
          {tUi("Weighted target")} {pct(sla.target)} · {signed(Number((sla.rate - sla.target).toFixed(1)))}{" "}
          {tUi("pts")}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {tUi("Each eligible measurement counts once. Transfers can start a new measurement.")}
      </p>
    </section>
  );
}

export default function CustomerJourneyReview({ review, days, setDays, view, selectedId, selectedScore }) {
  const tUi = useUiText();
  const { data, brief, error, reload } = review;
  const j = data?.journey;
  const a = brief?.result;
  const date = (at) =>
    new Date(at).toLocaleDateString(tUi.locale, { day: "numeric", month: "short", year: "numeric" });
  const at = (value) =>
    new Date(value).toLocaleString(tUi.locale, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  const items =
    j?.items.map((r) => ({
      ...r,
      score: r.id === selectedId ? selectedScore : (r.score ?? a?.scores?.[r.number] ?? null),
    })) || [];
  const scored = items.filter((r) => r.score != null);
  const delta = scored.length >= 2 ? scored[0].score - scored.at(-1).score : null;
  const topics = a?.topics || [];
  const loading = j?.coverage > 0 && !brief;
  const sections = [
    ["overview", tUi("Communication overview")],
    ["issues", tUi("Outstanding issues")],
    ["commitments", tUi("Explicit commitments")],
    ["nextActions", tUi("Suggested next actions")],
  ];
  return (
    <>
      <Tabs value={String(days)} onValueChange={(v) => setDays(Number(v))}>
        <TabsList className="gap-5" aria-label={tUi("Customer Journey")}>
          {[7, 30].map((n) => (
            <TabsTrigger key={n} className={tabsTriggerCompactClass} value={String(n)}>
              {tUi("{value0} days", { value0: n })}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {error ? (
        <div role="alert" className="flex justify-between gap-2 text-destructive">
          {error === 403 ? tUi("Access denied") : tUi("Could not load this review. Refresh and try again.")}
          <button onClick={reload} aria-label={tUi("Retry")}>
            <RefreshCw className="size-4" />
          </button>
        </div>
      ) : !j ? (
        <>
          <Skeleton className="h-16" />
          <Skeleton className="h-32" />
        </>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CalendarDays className="size-4" />
            {at(j.from)} – {at(j.until)} ·{" "}
            {j.match === "contact"
              ? tUi("Contact")
              : j.match === "address"
                ? tUi("Address")
                : tUi("Selected interaction")}
          </div>
          {j.shared && j.match !== "single" && (
            <p className="text-xs text-amber-600">
              {tUi("Shared contact addresses are matched only when the interaction identifies this contact.")}
            </p>
          )}
          {(j.aiPartial || a?.partial) && (
            <p className="text-xs text-amber-600" role="status">
              {tUi("AI history is incomplete.")}{" "}
              <button className="underline" onClick={reload}>
                {tUi("Retry")}
              </button>
            </p>
          )}
          {j.match === "single" && (
            <p className="text-xs text-amber-600">
              {tUi("No unique customer match. Only the selected interaction is shown.")}
            </p>
          )}
          {view === "customer-activity" && (
            <>
              <Metrics
                items={[
                  [ArrowDownLeft, tUi("Inbound"), j.inbound],
                  [ArrowUpRight, tUi("Outbound"), j.outbound],
                  [Layers, tUi("Channels"), Object.keys(j.channels).length + (j.aiPartial ? "+" : "")],
                ]}
              />
              <section className="space-y-2 rounded-xl border p-3">
                <div className="flex items-center justify-between">
                  <strong>
                    {tUi("Interactions")} · {j.total}
                    {j.aiPartial && "+"}
                  </strong>
                  <span className="text-xs text-muted-foreground">
                    {tUi("{value0} inbound per day", { value0: Number((j.inbound / days).toFixed(2)) })}
                  </span>
                </div>
                {Object.entries(j.channels)
                  .sort((a, b) => b[1] - a[1])
                  .map(([key, count]) => (
                    <div key={key} className="flex items-center gap-2 text-xs">
                      <InteractionChannel channel={key} />
                      <span className="w-20">{tUi(channelDefinition(key).label)}</span>
                      <div className="h-1.5 flex-1 rounded bg-muted">
                        <div
                          className="h-full rounded bg-emerald-500"
                          style={{ width: pct((100 * count) / j.total) }}
                        />
                      </div>
                      <span className="w-8 text-right tabular-nums">{count}</span>
                    </div>
                  ))}
              </section>
            </>
          )}
          {["customer-activity", "customer-topics"].includes(view) && (
            <>
              {loading ? (
                <Skeleton className="h-20" />
              ) : view === "customer-topics" && a?.sections ? (
                sections.map(
                  ([key, label]) =>
                    a.sections[key]?.length > 0 && (
                      <section key={key} className="space-y-1.5">
                        <h4 className="font-semibold">{label}</h4>
                        {a.sections[key].map((claim, i) => (
                          <p key={i}>
                            {claim.text}{" "}
                            <span className="text-xs text-muted-foreground">
                              {claim.sources.map((n) => "#" + n).join(" · ")}
                            </span>
                          </p>
                        ))}
                      </section>
                    ),
                )
              ) : a?.summary ? (
                <p>{a.summary}</p>
              ) : (
                <p className="text-muted-foreground">
                  {brief?.failed
                    ? tUi("AI analysis unavailable. Showing confirmed records.")
                    : tUi("No transcript or exchanged messages available")}
                </p>
              )}
              {view === "customer-topics" &&
                topics.map((topic, i) => (
                  <div key={i} className="rounded-xl border bg-muted/30 p-3">
                    <strong>{topic.label}</strong>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {topic.sources.map((n) => "#" + n + " · " + date(items[n - 1].at)).join(" / ")}
                    </div>
                  </div>
                ))}
              {!loading && !brief?.failed && (
                <p className="text-xs text-muted-foreground">
                  {tUi("Analysis uses excerpts from {value0} of {value1} interactions.", {
                    value0: a?.coverage ?? j.coverage,
                    value1: j.total,
                  })}
                </p>
              )}
            </>
          )}
          {view === "customer-quality" && (
            <>
              <JourneySla sla={j.sla} />
              <div className="space-y-2 rounded-xl border p-3">
                <div className="flex items-center justify-between">
                  <strong className="flex items-center gap-1.5">
                    <Activity className="size-4 text-sky-500" />
                    {tUi("Customer sentiment")}
                  </strong>
                  <span>
                    {signed(delta)} {tUi("pts")}
                  </span>
                </div>
                {loading ? (
                  <Skeleton className="h-20" />
                ) : (
                  <>
                    <SentimentHistory points={[...items].reverse()} />
                    <div className="text-xs text-muted-foreground">
                      {tUi("Scored interactions")} · {scored.length}/{j.total}
                    </div>
                    {delta != null && (
                      <div className="flex justify-between text-xs">
                        <span>
                          {at(scored.at(-1).at)} · {signed(scored.at(-1).score)}
                        </span>
                        <span>
                          {at(scored[0].at)} · {signed(scored[0].score)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
          {view !== "customer-topics" && (
            <JourneyTimeline items={items} topics={topics} partial={j.aiPartial} />
          )}
        </>
      )}
    </>
  );
}

function JourneyTimeline({ items, topics, partial }) {
  const tUi = useUiText();
  const [channel, setChannel] = useState("all");
  const [limit, setLimit] = useState(50);
  const channels = [...new Set(items.map((r) => r.channel))];
  const filtered = items.filter((r) => channel === "all" || r.channel === channel);
  const groups = groupJourneyDays(filtered, limit, tUi.locale);
  return (
    <section className="space-y-2">
      <h4 className="font-semibold">{tUi("Interaction timeline")}</h4>
      {channels.length > 1 && (
        <JourneyChannels
          compact
          channel={channel}
          channels={channels}
          setChannel={setChannel}
          setLimit={setLimit}
        />
      )}
      {[...groups].map(([day, rows]) => (
        <section key={day}>
          <h5 className="text-xs font-medium text-muted-foreground">{day}</h5>
          <ol className="divide-y">
            {rows.map((r) => {
              const Direction = ["inbound", "incoming"].includes(r.direction)
                ? ArrowDownLeft
                : ["outbound", "outgoing"].includes(r.direction)
                  ? ArrowUpRight
                  : null;
              return (
                <li key={r.key} data-journey-key={r.key} className="flex items-start gap-2 py-2 text-xs">
                  <InteractionChannel channel={r.channel} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 font-medium">
                      {Direction && <Direction className="size-3.5" />}
                      {eventTitle(tUi, r)} · #{r.number}
                    </div>
                    <time className="text-muted-foreground" dateTime={r.at}>
                      {new Date(r.at).toLocaleTimeString(tUi.locale, { hour: "2-digit", minute: "2-digit" })}
                    </time>
                    <p className="truncate text-muted-foreground" title={r.subject}>
                      {[r.subject, r.queue].filter(Boolean).join(" · ")}
                    </p>
                    <div className="flex items-center gap-1">
                      <EventHandler item={r} />
                    </div>
                    {topics
                      .filter((v) => v.sources.includes(r.number))
                      .map((v, i) => (
                        <p key={i}>{v.label}</p>
                      ))}
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <SlaBadge state={slaVerdict(r.sla)} />
                    {r.score != null && (
                      <span
                        className={
                          r.score > 15
                            ? "text-emerald-600 dark:text-emerald-400"
                            : r.score < -15
                              ? "text-red-500"
                              : "text-muted-foreground"
                        }
                      >
                        {signed(r.score)}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      {!filtered.length && (
        <p className="text-xs text-muted-foreground">
          {partial ? tUi("No interactions from the available sources") : tUi("No interactions found")}
        </p>
      )}
      {filtered.length > limit && (
        <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + 50)}>
          {tUi("Load more")}
        </Button>
      )}
    </section>
  );
}
