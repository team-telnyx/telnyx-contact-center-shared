"use client";

import {
  Activity,
  Bot,
  Clock3,
  Hourglass,
  Headset,
  Timer,
  Users,
  Zap,
  MessageCircle,
  Route,
  ListChecks,
  Database,
  CircleDot,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Skeleton } from "@/components/ui/skeleton";
import ServiceReview, { SlaBadge } from "./ServiceReview";
import { slaVerdict } from "@/lib/contact-center/sla-display.mjs";
import { signed } from "./SentimentBanner";

const duration = (n) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : [Math.floor(n / 3600), Math.floor((n % 3600) / 60), Math.floor(n % 60)]
        .slice(n >= 3600 ? 0 : 1)
        .map((x) => String(x).padStart(2, "0"))
        .join(":");
export const clock = (at, locale) =>
  at
    ? new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "—";
const span = (at, end) =>
  at && end ? duration(Math.max(0, (Date.parse(end) - Date.parse(at)) / 1000)) : "—";
const colors = ["text-blue-500", "text-amber-500", "text-emerald-500", "text-violet-500"];

export function SentimentHistory({ points }) {
  if (points.filter((p) => p.score != null).length < 2) return null;
  const x = (i) => 10 + (280 * i) / (points.length - 1);
  const y = (score) => 40 - score * 0.34;
  return (
    <svg viewBox="0 0 300 80" className="w-full rounded-xl border bg-muted/50 p-2" aria-hidden="true">
      <path d="M0 40 H300" stroke="currentColor" opacity=".3" strokeDasharray="3 4" />
      {points.map(({ score }, i) => {
        if (score == null) return null;
        const previous = points[i - 1]?.score;
        return (
          <g key={i}>
            {previous != null && (
              <line
                x1={x(i - 1)}
                y1={y(previous)}
                x2={x(i)}
                y2={y(score)}
                stroke="currentColor"
                strokeWidth="2"
                opacity=".6"
              />
            )}
            <circle
              cx={x(i)}
              cy={y(score)}
              r="4"
              className={score < -15 ? "fill-red-500" : score > 15 ? "fill-emerald-500" : "fill-sky-500"}
            />
          </g>
        );
      })}
    </svg>
  );
}

export function Metrics({ items }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {items.map(([Icon, label, value], i) => (
        <div key={label} className="min-w-0 rounded-xl border bg-muted/50 p-2.5">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon className={`size-3.5 shrink-0 ${colors[i]}`} />
            {label}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums tracking-tight">{value ?? "—"}</div>
        </div>
      ))}
    </div>
  );
}
function Facts({ items }) {
  return (
    <dl className="divide-y text-xs">
      {items.map(([name, value]) => (
        <div className="flex justify-between gap-2 py-2.5" key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="max-w-[65%] text-right font-medium">{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
function Note({ title, children }) {
  if (!children) return null;
  return (
    <div className="rounded-xl border bg-muted/50 p-3">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
        <CircleDot className="size-3.5 text-amber-500" />
        {title}
      </div>
      {children}
    </div>
  );
}
function Timeline({ items, empty }) {
  const tUi = useUiText();
  if (!items.length)
    return <p className="text-muted-foreground">{empty || tUi("No confirmed events available")}</p>;
  return (
    <ol className="text-xs">
      {items.map((e, i) => {
        const Icon = e.icon || CircleDot;
        return (
          <li key={i} className="group grid grid-cols-[auto_22px_minmax(0,1fr)_auto] items-start gap-2">
            <time className="pt-1 tabular-nums text-muted-foreground">{clock(e.at, tUi.locale)}</time>
            <div className="flex h-full flex-col items-center">
              <span
                className={`flex size-[22px] items-center justify-center rounded-full bg-muted ${colors[i % 4]}`}
              >
                <Icon className="size-3.5" />
              </span>
              <div className="min-h-3 flex-1 border-l group-last:hidden" />
            </div>
            <div className="pb-3.5 pt-0.5">
              <div className="font-semibold capitalize">{e.label}</div>
              {e.detail && <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{e.detail}</p>}
            </div>
            {e.tag != null && <span className="rounded-md bg-muted px-1.5 py-1 tabular-nums">{e.tag}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export default function LiveAnalysis({ data: d, view, signal, brief, now, onJourney }) {
  const tUi = useUiText();
  const time = (at) => clock(at, tUi.locale);
  const current = d.ended || new Date(now).toISOString();
  const h = d.handoff,
    sla = d.sla,
    a = brief?.result;
  const transcript = (turns) =>
    turns.map((t) => ({
      at: t.at,
      icon: t.role === "assistant" ? Bot : t.role === "customer" ? MessageCircle : Headset,
      label:
        (t.role === "unknown"
          ? tUi("Unknown speaker")
          : t.role === "assistant"
            ? tUi("AI assistant")
            : t.role === "customer"
              ? tUi("Customer")
              : tUi("Agent")) +
        " · " +
        t.source,
      detail: t.text,
      tag: t.score != null ? signed(t.score) : null,
    }));
  const summary = a?.summary || h?.summary;
  const journey = [
    ...d.events,
    ...(h?.at ? [{ at: h.at, label: tUi("AI handoff received"), detail: h.workflow, icon: Bot }] : []),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const empty = tUi("No transcript or exchanged messages available");
  const slaLabel = sla?.state?.replaceAll("_", " ");
  const pending = !brief && (d.closed || d.turns.length > 0 || h?.summary);
  const partial = d.partial ? (
    <p className="text-xs text-muted-foreground">{tUi("Only part of the conversation is available.")}</p>
  ) : null;
  switch (view) {
    case "summary":
      if (d.closed)
        return (
          <>
            <Metrics
              items={[
                [Clock3, tUi("Duration"), span(d.started, d.ended)],
                [Hourglass, tUi("Queue wait"), duration(d.waitSeconds)],
                [
                  Headset,
                  ["voice", "video"].includes(d.channel) ? tUi("With agent") : tUi("Handle time"),
                  duration(["voice", "video"].includes(d.channel) ? d.talkSeconds : d.handleSeconds),
                ],
              ]}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">{a?.topic || d.queue || d.channel}</h3>
              {slaLabel && (
                <span className="flex items-center gap-1 text-xs">
                  {tUi("SLA")} <SlaBadge state={slaVerdict((d.measurements || [sla]).map((m) => m.state))} />
                </span>
              )}
            </div>
            {pending ? (
              <Skeleton className="h-16" />
            ) : (
              <p>{summary || [d.state, d.terminalReason, d.agent].filter(Boolean).join(" · ")}</p>
            )}
            <Note title={tUi("Outcome")}>{a?.outcome}</Note>
            <Note title={tUi("Suggested follow-up")}>{a?.next}</Note>
            {d.wrapup.length > 0 && <Facts items={[[tUi("Wrap-up codes"), d.wrapup.join(", ")]]} />}
            <button
              type="button"
              onClick={onJourney}
              className="inline-flex items-center gap-2 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400"
            >
              <Route className="size-4" />
              {tUi("Interaction journey")}
            </button>
            {!d.turns.length && (
              <p className="text-xs text-muted-foreground">{d.content ? empty : tUi("Restricted")}</p>
            )}
            {partial}
          </>
        );

      return (
        <>
          <Metrics
            items={[
              [Clock3, tUi("Duration"), span(d.started, current)],
              [
                Hourglass,
                tUi("Queue wait"),
                d.enqueued ? span(d.enqueued, d.waitEnd || d.answered || current) : duration(d.waitSeconds),
              ],
              [Headset, tUi("With agent"), span(d.answered, current)],
            ]}
          />
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-semibold">{a?.topic || d.flow?.name || d.queue || d.channel}</h3>
            {slaLabel && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                {tUi("SLA")} · {slaLabel}
              </span>
            )}
          </div>
          {pending ? (
            <Skeleton className="h-14" />
          ) : (
            <p>
              {summary ||
                d.waitingReason ||
                [d.channel, d.state, d.queue, d.agent].filter(Boolean).join(" → ")}
            </p>
          )}
          <h3 className="flex items-center gap-2 font-semibold">
            <Route className="size-4 text-blue-500" />
            {tUi("Interaction journey")}
          </h3>
          <Timeline items={journey.slice(-6)} />
          <Note title={tUi("Suggested follow-up")}>{a?.next}</Note>
          {!d.turns.length && <p className="text-xs text-muted-foreground">{empty}</p>}
          {partial}
        </>
      );
    case "outcome":
      return (
        <>
          <Facts
            items={[
              [tUi("Status"), d.state],
              [tUi("End reason"), d.terminalReason],
              [tUi("Wrap-up codes"), d.wrapup.join(", ")],
              [tUi("Agent"), d.agent],
              [tUi("Closed"), new Date(d.ended).toLocaleString(tUi.locale)],
            ]}
          />
          {pending ? (
            <Skeleton className="h-16" />
          ) : (
            <Note title={tUi("Outcome")}>{a?.outcome || tUi("Resolution unconfirmed")}</Note>
          )}
          <Note title={tUi("Suggested follow-up")}>{a?.next}</Note>
          {partial}
        </>
      );
    case "moments":
      return (
        <>
          <Metrics
            items={[
              [Route, tUi("Transfers"), String(d.transfers)],
              [Hourglass, tUi("On hold"), duration(d.holdSeconds)],
              [Clock3, tUi("Duration"), span(d.started, d.ended)],
            ]}
          />
          {pending ? (
            <Skeleton className="h-16" />
          ) : (
            <Note title={tUi("Turning point")}>{a?.turningPoint}</Note>
          )}
          <Timeline
            items={[...journey, ...(signal.low ? transcript([signal.low]) : [])].sort(
              (x, y) => Date.parse(x.at) - Date.parse(y.at),
            )}
          />
          {partial}
        </>
      );
    case "recent":
      return (
        <Timeline
          items={[
            ...journey,
            ...d.channelEvents,
            ...d.offers,
            ...(d.flow?.steps || []),
            ...transcript(d.turns),
          ]
            .filter((e) => Date.parse(e.at) >= now - 60000)
            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))}
          empty={tUi("No confirmed events in the last 60 seconds")}
        />
      );
    case "queue":
      return d.traffic ? (
        <>
          <h3 className="font-semibold">{d.queue}</h3>
          <Metrics
            items={[
              [Headset, tUi("Active"), d.traffic.active],
              [Users, tUi("Waiting"), d.traffic.waiting],
              [Timer, tUi("Longest wait"), duration(d.traffic.longest)],
            ]}
          />
          <Facts
            items={[
              [tUi("Channel"), d.channel],
              [tUi("Queue entry"), time(d.enqueued)],
              [tUi("Agent"), d.agent],
              [tUi("Waiting reason"), d.waitingReason],
            ]}
          />
        </>
      ) : (
        <p>{tUi("Outside queues")}</p>
      );
    case "journey":
      return (
        <>
          <Timeline items={journey} />
          <Facts
            items={[
              [tUi("Call flow"), d.flow?.name],
              [tUi("Agent"), d.agent],
              [tUi("Queue"), d.queue],
            ]}
          />
        </>
      );
    case "flow":
      return d.flow ? (
        <>
          <h3 className="font-semibold">{d.flow.name}</h3>
          {d.flow.started && (
            <Facts
              items={[
                [tUi("Started"), time(d.flow.started)],
                [tUi("Status"), d.flow.status],
                [tUi("Ended"), time(d.flow.ended)],
              ]}
            />
          )}
          <Timeline items={d.flow.steps} empty={tUi("No executed nodes were captured for this call.")} />
        </>
      ) : (
        <>
          <p>
            {d.channel === "voice"
              ? tUi("No verified flow trace is available.")
              : tUi("Confirmed channel routing events")}
          </p>
          <Timeline items={journey} />
        </>
      );
    case "offers":
      return (
        <>
          <Metrics
            items={[
              [Users, tUi("Offers"), d.offers.length],
              [Timer, tUi("Queue wait"), duration(d.waitSeconds)],
              [Clock3, tUi("Answered"), time(d.answered)],
            ]}
          />
          <Timeline
            items={d.offers.map((o) => ({ ...o, tag: span(o.at, o.end || (d.closed ? null : current)) }))}
          />
          <Note title={tUi("Waiting reason")}>{d.waitingReason}</Note>
        </>
      );
    case "handoff":
      return (
        <>
          <Facts
            items={[
              [tUi("AI assistant"), h.assistant],
              [tUi("Workflow"), h.workflow],
              [tUi("Handoff received"), time(h.at)],
              [tUi("Queue"), d.queue],
              [tUi("Queue wait"), duration(d.waitSeconds)],
              [tUi("Answered"), time(d.answered)],
              [tUi("Agent"), d.agent],
            ]}
          />
          <Note title={tUi("Handoff summary")}>
            {h.summary || a?.handoff || tUi("Transfer reason not confirmed")}
          </Note>
          <Timeline items={transcript(d.turns.filter((t) => t.source === "Telnyx AI").slice(-4))} />
        </>
      );
    case "insights":
      return (
        <>
          <Facts
            items={[
              [tUi("Telnyx conversation"), h.status],
              [tUi("Insights"), h.insightsStatus],
              [tUi("Workflow"), h.workflow],
            ]}
          />
          <Note title={tUi("Assistant summary")}>{h.summary}</Note>
          {h.fields?.length > 0 && <Facts items={h.fields} />}
          <Note title={tUi("Open questions")}>{a?.next}</Note>
        </>
      );
    case "latency": {
      const l = h.latency;
      if (!l) return <p>{tUi("No measured assistant response times")}</p>;
      const ms = (n) => Math.round(n) + " ms";
      const max = Math.max(1, ...l.turns.map((t) => t.ms));
      return (
        <>
          <Metrics
            items={[
              [Timer, tUi("Median"), ms(l.median)],
              [Activity, "p95", ms(l.p95)],
              [Zap, tUi("Fastest"), ms(l.fastest)],
            ]}
          />
          <p>{tUi("Customer-perceived latency by assistant turn")}</p>
          <div className="flex h-20 items-end justify-center gap-1 border-b px-2" aria-hidden="true">
            {l.turns.map((turn, i) => (
              <span
                key={i}
                title={ms(turn.ms)}
                className="max-w-10 flex-1 rounded-t-sm bg-violet-500"
                style={{ height: (100 * turn.ms) / max + "%" }}
              />
            ))}
          </div>
          <Timeline
            items={l.turns.map((t, i) => ({
              at: t.at,
              label: tUi("Turn {value0}", { value0: i + 1 }),
              tag: ms(t.ms),
              icon: Bot,
            }))}
          />
          {partial}
        </>
      );
    }
    case "transcript":
      return (
        <>
          {partial}
          <Timeline items={transcript(d.turns)} empty={empty} />
        </>
      );
    case "sentiment":
      return (
        <>
          {partial}
          <SentimentHistory points={signal.points} />
          <Timeline items={transcript(signal.points)} empty={tUi("No customer statements available")} />
          <Note title={tUi("Why this signal?")}>{a?.reason}</Note>
          <p className="text-xs text-muted-foreground">
            {d.closed
              ? tUi(
                  "The change compares the first scored statement with the final customer statement. This is not an agent rating.",
                )
              : tUi(
                  "The change compares the last two scored customer statements. This is not an agent rating.",
                )}
          </p>
        </>
      );
    case "next":
      return pending ? (
        <Skeleton className="h-28" />
      ) : (
        <>
          {d.closed ? (
            <Timeline
              items={transcript(d.turns.filter((t) => t.role === "agent").slice(-3))}
              empty={tUi("No agent statements available")}
            />
          ) : (
            <Note title={tUi("Current issue")}>{summary || empty}</Note>
          )}
          <Note title={tUi("Commitments")}>
            {a?.commitments || (brief?.failed ? tUi("Unavailable") : tUi("No confirmed commitments"))}
          </Note>
          <Note title={tUi("Suggested follow-up")}>{a?.next}</Note>
        </>
      );
    case "sla":
      return <ServiceReview data={d} now={current} />;
    case "channel":
      return (
        <>
          {d.closed && <Note title={tUi("End reason")}>{d.terminalReason}</Note>}
          <Timeline items={d.channelEvents} />
          {d.channel === "email" && <p>{tUi("Acceptance for sending does not confirm delivery.")}</p>}
        </>
      );
    case "sources":
      return (
        <>
          <Facts
            items={[
              [tUi("Contact Center"), time(d.asOf)],
              [tUi("Channel"), d.channel],
              [tUi("Call flow"), d.flow?.name],
              [
                tUi("Conversation"),
                !d.content ? tUi("Restricted") : d.turns.length ? tUi("Available") : tUi("Unavailable"),
              ],
              [tUi("Telnyx AI"), h?.status],
              [tUi("Insights"), h?.insightsStatus],
              [tUi("AI analysis"), time(brief?.asOf)],
            ]}
          />
          {partial}
          <Note title={tUi("Coverage")}>
            {tUi("Missing events are not proof of failure. Only confirmed records in your scope are shown.")}
          </Note>
        </>
      );
  }
}
