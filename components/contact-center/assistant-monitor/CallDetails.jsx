"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  Bot,
  ChartNoAxesColumn,
  ChevronRight,
  Clock3,
  MessageSquareText,
  PhoneIncoming,
  PhoneOutgoing,
  Sparkles,
  UserRound,
  Wrench,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export function duration(start, end) {
  const seconds = Math.max(0, Math.floor((new Date(end) - new Date(start)) / 1000));
  if (!Number.isFinite(seconds)) return "—";
  return [seconds >= 3600 ? Math.floor(seconds / 3600) : null, Math.floor(seconds / 60) % 60, seconds % 60]
    .filter((n) => n !== null)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export function callerName(call, tUi) {
  return call.caller || tUi("Caller · {value0}", { value0: call.conversationId.slice(-6) });
}
const clock = (at, locale) => (at ? new Date(at).toLocaleTimeString(locale, { hour12: false }) : "—");
const green = "text-emerald-700 dark:text-emerald-400";
const amber = "text-amber-700 dark:text-amber-400";

function Event({ event, inline = false }) {
  const tUi = useUiText();
  const Icon = event.kind ? Wrench : Activity;
  const warning =
    event.status === "failed" ||
    ["telnyx.call.transfer.failed", "local.disconnected", "error"].includes(event.type);
  return (
    <details
      className={cn("group rounded-lg border text-xs", inline ? "mx-auto max-w-full bg-background" : "bg-card")}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
        <Icon className={cn("size-3.5 shrink-0", warning ? amber : event.kind ? "text-violet-500" : green)} />
        <span className={cn("min-w-0 break-words font-medium", warning && amber)}>
          {tUi(event.title)}
          {event.toolName && (
            <span className="ml-1.5 font-mono font-normal text-muted-foreground">{event.toolName}</span>
          )}
        </span>
        {event.durationMs != null && (
          <span className="shrink-0 tabular-nums text-muted-foreground">{event.durationMs} ms</span>
        )}
        <time className="ml-auto text-[11px] tabular-nums text-muted-foreground">
          {clock(event.at, tUi.locale)}
        </time>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" />
      </summary>
      <div className="space-y-1 border-t p-3 break-all text-muted-foreground">
        <code>{event.type}</code>
        {event.detail && <p>{event.detail}</p>}
      </div>
    </details>
  );
}
function Bubble({ turn, assistant }) {
  const tUi = useUiText();
  const ai = turn.role === "assistant";
  const Icon = ai ? Bot : UserRound;
  return (
    <div className={cn("flex max-w-[88%] items-start gap-2", ai && "ml-auto flex-row-reverse")}>
      <span
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-full",
          ai ? "bg-emerald-500/10 " + green : "bg-muted text-muted-foreground",
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <div className={cn("mb-1 flex items-baseline gap-2 text-xs", ai && "justify-end")}>
          <span className="truncate font-medium">
            {ai ? assistant.name : turn.role === "customer" ? tUi("Caller") : tUi("Participant")}
          </span>
          <time className="text-[11px] tabular-nums text-muted-foreground">{clock(turn.at, tUi.locale)}</time>
        </div>
        <div
          className={cn(
            "rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
            ai ? "rounded-tr-sm bg-emerald-500/10" : "rounded-tl-sm bg-muted",
          )}
        >
          {turn.text}
          {!turn.isFinal && <span className="ml-2 text-xs text-muted-foreground">{tUi("Provisional")}</span>}
        </div>
      </div>
    </div>
  );
}
function Conversation({ call, assistant }) {
  const tUi = useUiText();
  const feed = useRef(null);
  const [follow, setFollow] = useState(true);
  useLayoutEffect(() => {
    if (follow && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [follow, call.revision]);
  useLayoutEffect(() => {
    if (!follow || !feed.current) return;
    const el = feed.current;
    const observer = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [follow]);
  const timeline = [
    ...call.turns,
    ...call.events.filter(
      (e) => e.kind || /^(telnyx\.|local\.|error|conversation\.participant|session\.delegation)/.test(e.type),
    ),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="relative h-full">
      <div
        ref={feed}
        data-testid="assistant-transcript"
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
        }}
        className="flex h-full flex-col gap-4 overflow-auto overscroll-contain px-4 py-5 [scrollbar-width:thin]"
      >
        {timeline.map((entry) =>
          entry.role ? (
            <Bubble key={entry.id} turn={entry} assistant={assistant} />
          ) : (
            <Event key={entry.id} event={entry} inline />
          ),
        )}
        {!call.turns.length && (
          <p className="m-auto max-w-sm text-center text-sm text-muted-foreground">
            {call.withheld
              ? tUi("Only redacted history can be shown for this assistant.")
              : call.endedAt
                ? tUi("No transcript available.")
                : tUi("Waiting for speech…")}
          </p>
        )}
      </div>
      {!follow && (
        <Button
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md"
          variant="outline"
          size="sm"
          onClick={() => setFollow(true)}
        >
          <ArrowDown />
          {tUi("Latest message")}
        </Button>
      )}
    </div>
  );
}
function Events({ call }) {
  const [query, set] = useState("");
  const tUi = useUiText();
  const rows = call.events
    .filter((e) => [tUi(e.title), e.type, e.detail].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
    .reverse();
  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <input
        type="search"
        value={query}
        onChange={(e) => set(e.target.value)}
        placeholder={tUi("Filter events or tools")}
        aria-label={tUi("Filter events or tools")}
        className="rounded-lg border px-3 py-2 text-sm"
      />
      <div className="min-h-0 flex-1 space-y-2 overflow-auto [scrollbar-width:thin]">
        {rows.map((e) => (
          <Event event={e} key={e.id} />
        ))}
        {!rows.length && <p className="text-sm text-muted-foreground">{tUi("No matching events")}</p>}
      </div>
    </div>
  );
}
function Statistics({ call, elapsed }) {
  const tUi = useUiText();
  const measured = call.events.filter((e) => e.durationMs != null);
  const rows = [
    [tUi("Duration"), elapsed],
    [tUi("Started"), clock(call.startedAt, tUi.locale)],
    [tUi("Answered"), clock(call.answeredAt, tUi.locale)],
    [tUi("Caller messages"), call.turns.filter((t) => t.role === "customer").length],
    [tUi("Assistant messages"), call.turns.filter((t) => t.role === "assistant").length],
    [tUi("Provisional"), call.turns.filter((t) => !t.isFinal).length],
    [tUi("Tool calls"), call.toolCount],
    [
      tUi("Average tool duration"),
      measured.length ? Math.round(measured.reduce((a, e) => a + e.durationMs, 0) / measured.length) + " ms" : "—",
    ],
    [tUi("Events received"), call.eventCount],
    [tUi("Stream gaps"), call.gaps.length],
    [tUi("Language"), call.language],
    [tUi("Transfer status"), call.transferStatus],
    [tUi("End reason"), call.endReason],
    [tUi("Conversation ID"), call.conversationId],
  ];
  return (
    <dl className="h-full divide-y overflow-auto px-5 py-2 text-sm [scrollbar-width:thin]">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-2 py-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium break-all tabular-nums">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export default function CallDetails({ assistant, call, now, canAnalyze, copilot, showCopilot }) {
  const tUi = useUiText();
  const Phone = call.direction === "outbound" ? PhoneOutgoing : PhoneIncoming;
  const elapsed = duration(call.startedAt, call.endedAt || now);
  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm">
      <header className="flex flex-wrap items-center gap-3 px-5 pt-5 pb-4">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-500/10", green)}>
          <Phone className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight break-all">{callerName(call, tUi)}</h2>
            <Badge
              variant="secondary"
              className={cn(
                "border-0 text-[11px]",
                !call.endedAt && (call.connected ? "bg-emerald-500/10 " + green : amber),
              )}
            >
              {call.endedAt ? tUi("Ended") : call.connected ? tUi("Live") : tUi("Reconnecting")}
            </Badge>
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {assistant.name} ·{" "}
            {call.direction === "outbound"
              ? tUi("Outbound")
              : call.direction === "inbound"
                ? tUi("Inbound")
                : tUi("Voice")}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-sm font-medium tabular-nums">
          <Clock3 className="size-4 text-muted-foreground" />
          {elapsed}
        </span>
        {canAnalyze && !copilot && (
          <Button variant="outline" size="sm" onClick={() => showCopilot(true)}>
            <Sparkles />
            {tUi("AI Copilot")}
          </Button>
        )}
      </header>
      <Tabs defaultValue="conversation" className="min-h-0 flex-1 gap-0">
        <TabsList className="gap-5 px-5">
          <TabsTrigger value="conversation">
            <MessageSquareText />
            {tUi("Conversation")}
          </TabsTrigger>
          <TabsTrigger value="events">
            <Activity />
            {tUi("Events")} <span className="text-xs tabular-nums">{call.eventCount}</span>
          </TabsTrigger>
          <TabsTrigger value="statistics">
            <ChartNoAxesColumn />
            {tUi("Statistics")}
          </TabsTrigger>
        </TabsList>
        {call.partial && (
          <p className={cn("bg-amber-500/5 px-4 py-2 text-xs", amber)}>
            {call.gaps.length
              ? tUi("Stream interrupted. Some events may be missing.")
              : call.redacted
                ? tUi("Only redacted history can be shown for this assistant.")
                : tUi("Partial conversation")}
          </p>
        )}
        <TabsContent value="conversation" className="min-h-0">
          <Conversation {...{ call, assistant }} />
        </TabsContent>
        <TabsContent value="events" className="min-h-0">
          <Events call={call} />
        </TabsContent>
        <TabsContent value="statistics" className="min-h-0">
          <Statistics {...{ call, elapsed }} />
        </TabsContent>
      </Tabs>
      <footer className="flex flex-wrap justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
        <span>{tUi("Transcript only")}</span>
        <span>
          {tUi("Messages")} {call.messageCount} · {tUi("Tool calls")} {call.toolCount}
        </span>
      </footer>
    </section>
  );
}
