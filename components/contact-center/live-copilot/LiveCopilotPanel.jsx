"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUp,
  ArrowRightLeft,
  Bot,
  ClipboardList,
  Database,
  GitBranch,
  History,
  Flag,
  CircleCheck,
  LayoutDashboard,
  ListChecks,
  ListFilter,
  MessagesSquare,
  Radio,
  Route,
  ScanText,
  ShieldCheck,
  TextQuote,
  Timer,
  Users,
  UserCheck,
  Workflow,
  X,
  ChevronRight,
  ChevronLeft,
  ContactRound,
  RefreshCw,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { sentimentSignal } from "@/lib/contact-center/live-sentiment.mjs";
import { interactionCapabilities } from "@/lib/acd/interaction-channels.mjs";
import CustomerJourneyReview from "./CustomerJourneyReview";
import LiveAnalysis, { clock } from "./LiveAnalysis";
import SentimentBanner from "./SentimentBanner";
import { useLiveInteraction } from "./use-live-interaction";

function questions(tUi, d) {
  const voice = d.channel === "voice",
    video = d.channel === "video";
  return [
    [
      tUi("Overview"),
      LayoutDashboard,
      "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
      [
        ...(d.closed
          ? [
              ["summary", ScanText, tUi("Summary"), tUi("How did this interaction end?")],
              ["outcome", CircleCheck, tUi("Outcome"), tUi("Was the issue resolved?")],
              ["moments", Flag, tUi("Key moments"), tUi("What changed the outcome?")],
            ]
          : [
              ["summary", ScanText, tUi("Summary"), tUi("What is happening now?")],
              ["recent", History, tUi("Recent events"), tUi("What changed in the last minute?")],
              ["queue", Users, tUi("Queue now"), tUi("What is happening in this queue?")],
            ]),
      ],
    ],
    ...(d.closed && d.canJourney
      ? [
          [
            tUi("Customer Journey"),
            ContactRound,
            "bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-400",
            [
              [
                "customer-activity",
                History,
                tUi("Activity"),
                tUi("How often did this customer get in touch?"),
              ],
              ["customer-topics", MessagesSquare, tUi("Topics"), tUi("Which issues came up repeatedly?")],
              [
                "customer-quality",
                Activity,
                tUi("Sentiment & SLA"),
                tUi("How did sentiment and service change?"),
              ],
            ],
          ],
        ]
      : []),
    [
      tUi("Routing"),
      Route,
      "bg-blue-500/10 text-blue-700 dark:text-blue-400",
      [
        ["journey", GitBranch, tUi("Journey"), tUi("How did this interaction get here?")],
        [
          "flow",
          Workflow,
          voice ? tUi("Flow path") : tUi("Entry rule"),
          voice ? tUi("Which flow and branch ran?") : tUi("How was the queue selected?"),
        ],
        ["offers", UserCheck, tUi("Assignment"), tUi("Who received the offer?")],
      ],
    ],
    ...(d.handoff
      ? [
          [
            tUi("AI handoff"),
            Bot,
            "bg-violet-500/10 text-violet-700 dark:text-violet-400",
            [
              ["handoff", ArrowRightLeft, tUi("Transfer"), tUi("Why did the assistant transfer?")],
              ["insights", ClipboardList, tUi("Insights"), tUi("What did the assistant collect?")],
              ["latency", Timer, tUi("Latency"), tUi("How fast did the assistant respond?")],
            ],
          ],
        ]
      : []),
    ...(d.turns.length
      ? [
          [
            tUi("Conversation"),
            MessagesSquare,
            "bg-cyan-500/10 text-cyan-700 dark:text-cyan-400",
            [
              [
                "transcript",
                TextQuote,
                voice || video ? tUi("Transcript") : tUi("Messages"),
                d.closed ? tUi("What did each side say?") : tUi("What has been said so far?"),
              ],
              ["sentiment", Activity, tUi("Sentiment"), tUi("How did the customer’s tone change?")],
              d.closed
                ? ["next", ListChecks, tUi("Promises"), tUi("What did the agent commit to?")]
                : ["next", ListChecks, tUi("Next steps"), tUi("What is still unresolved?")],
            ],
          ],
        ]
      : []),
    [
      tUi("Service"),
      ShieldCheck,
      "bg-amber-500/10 text-amber-700 dark:text-amber-400",
      [
        ["sla", Timer, tUi("SLA"), tUi("Did we meet the service target?")],
        [
          "channel",
          Radio,
          voice
            ? d.closed
              ? tUi("Call end")
              : tUi("Call legs")
            : video
              ? tUi("Room")
              : ["email", "whatsapp", "sms"].includes(d.channel)
                ? tUi("Delivery")
                : tUi("Channel"),
          d.closed && voice ? tUi("How did the call end?") : tUi("What does the channel confirm?"),
        ],
        ["sources", Database, tUi("Evidence"), tUi("What data is missing?")],
      ],
    ],
  ];
}

function Chips({ children, active }) {
  const ref = useRef(null);
  useEffect(() => {
    const strip = ref.current;
    const selected = strip.querySelector('[aria-pressed="true"]');
    if (!selected) return;
    const x = selected.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    if (x < 0 || x + selected.offsetWidth > strip.clientWidth) strip.scrollLeft += x - 5;
  }, [active]);
  return (
    <div
      className="flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain p-1 pb-2.5 [scrollbar-width:thin]"
      ref={ref}
    >
      {children}
    </div>
  );
}

const chip =
  "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium hover:brightness-110 aria-pressed:ring-1 aria-pressed:ring-current";
export default function LiveCopilotPanel({ interaction, section, onClose, onRecord }) {
  const closed = section === "history";
  const tUi = useUiText();
  const { can } = useAuth();
  const {
    data: d,
    brief,
    error,
    ask: askInteraction,
    asking: busy,
    messages: conversation,
    reload,
  } = useLiveInteraction(interaction.id, section, tUi.locale);
  const [days, setDays] = useState(null);
  const journey = useLiveInteraction(interaction.id, section, tUi.locale, d?.canJourney ? days : null);
  const [selected, setSelected] = useState("summary");
  const [catalog, setCatalog] = useState(false);
  const [draft, setDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const scroller = useRef(null);
  useEffect(() => {
    if (closed) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [closed]);
  useEffect(() => {
    onRecord?.({ id: interaction.id, data: d, error, brief });
  }, [onRecord, interaction.id, d, error, brief]);
  const groups = d ? questions(tUi, d) : [];
  const customer = Boolean(d?.canJourney && selected.startsWith("customer-"));
  const chat = selected === "chat" || (customer && selected === "customer-chat");
  const { messages, asking, ask } = customer
    ? journey
    : { messages: conversation, asking: busy, ask: askInteraction };
  const group =
    groups.find((g) => g[3].some((q) => q[0] === (customer && chat ? "customer-activity" : selected))) ||
    groups[0];
  const question = group?.[3].find((q) => q[0] === selected) || group?.[3][0];
  const view = chat ? "chat" : question?.[0];
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = view === "chat" && !catalog ? el.scrollHeight : 0;
  }, [view, catalog, messages.length, asking]);
  const show = (id) => {
    if (id.startsWith("customer-") && !days) setDays(7);
    setSelected(id);
    setCatalog(false);
  };
  const analysis = d && brief?.customerRevision === d.customerRevision ? brief?.result : null;
  const signal = d ? sentimentSignal(d.turns, analysis, closed, d.missingCustomerEnd) : null;
  const monitor = d?.monitor?.capabilities || interactionCapabilities(d?.monitor || interaction);
  const blocked = [401, 403, 404].includes(error);
  return (
    <aside
      aria-label={tUi("AI Copilot")}
      data-testid={closed ? "history-copilot-panel" : "live-copilot-panel"}
      className="flex h-[60%] min-h-0 w-full min-w-0 shrink-0 flex-col overflow-y-auto rounded-2xl border bg-card text-sm lg:h-full lg:w-[clamp(380px,34vw,510px)]"
    >
      <div className="shrink-0 p-3">
        <div className="flex items-center gap-2">
          <div className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-300 text-zinc-950">
            <Bot className="size-6" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold">{tUi("AI Copilot")}</h2>
            {d && (
              <p className="truncate text-xs capitalize text-muted-foreground">
                {d.channel} · {d.state}
              </p>
            )}
          </div>
          {d && (
            <button
              className="flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs hover:bg-muted"
              onClick={() => setCatalog(!catalog)}
            >
              <ListFilter className="size-4" />
              {catalog ? tUi("Analysis") : tUi("Questions")}
            </button>
          )}
          <button aria-label={tUi("Close")} className="rounded-lg p-1.5 hover:bg-muted" onClick={onClose}>
            <X className="size-4" />
          </button>
        </div>
        {d && (
          <div className="mt-2 flex justify-between gap-2 text-xs">
            <strong className="truncate">{d.contact || d.id}</strong>
            <span className="truncate text-muted-foreground">
              {[d.queue, d.agent].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}
      </div>
      {error && (
        <div
          role="alert"
          className="mx-3 mb-2 flex items-center justify-between gap-2 text-xs text-destructive"
        >
          {blocked
            ? error === 404
              ? closed
                ? tUi("Interaction not found.")
                : tUi("This interaction has ended or is no longer visible.")
              : tUi("Access denied")
            : closed
              ? tUi("Could not load this review. Refresh and try again.")
              : tUi("Live update failed. Data may be outdated.")}
          {!blocked && (
            <button onClick={reload} aria-label={tUi("Retry")}>
              <RefreshCw className="size-4" />
            </button>
          )}
        </div>
      )}
      {!d && !error && (
        <div className="space-y-3 px-3">
          <Skeleton className="h-28" />
          <div className="grid grid-cols-3 gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton className="h-16" key={i} />
            ))}
          </div>
          <Skeleton className="h-40" />
        </div>
      )}
      {d && (
        <>
          <SentimentBanner
            signal={signal}
            closed={closed}
            interaction={d.monitor}
            now={now}
            pending={!analysis && !brief?.failed && d.turns.some((t) => t.role === "customer")}
            failed={brief?.failed}
            canMonitor={
              !closed &&
              !error &&
              !!(monitor.conversation || (monitor.supervision && can("calls:supervise.listen")))
            }
            onEvidence={() => show(d.turns.length ? "sentiment" : "sources")}
          />
          <div
            aria-live="polite"
            ref={scroller}
            className="min-h-28 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-4 py-2 text-[13px] leading-relaxed [overflow-wrap:anywhere] [scrollbar-width:thin]"
          >
            {catalog ? (
              groups.map(([name, Icon, color, entries]) => (
                <section key={name}>
                  <h3
                    className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium ${color}`}
                  >
                    <Icon className="size-4" />
                    {name}
                  </h3>
                  {entries.map(([id, I, , q]) => (
                    <button
                      key={id}
                      onClick={() => show(id)}
                      className="flex w-full items-center gap-2 border-b py-3 text-left hover:bg-muted"
                    >
                      <I className="size-4 shrink-0 text-muted-foreground" />
                      <span className="flex-1">{q}</span>
                      <ChevronRight className="size-4" />
                    </button>
                  ))}
                </section>
              ))
            ) : customer && (!chat || journey.error) ? (
              <CustomerJourneyReview
                review={journey}
                days={days}
                setDays={(value) => {
                  if (value !== days) {
                    journey.reload();
                    setDays(value);
                  }
                }}
                view={view}
                selectedId={d.id}
                selectedScore={signal.value}
              />
            ) : view === "chat" ? (
              <>
                {customer && (
                  <strong>
                    {tUi("Customer Journey")} · {tUi("{value0} days", { value0: days })}
                  </strong>
                )}
                {messages.map((m, i) => (
                  <div className="space-y-2" key={i}>
                    <p className="ml-auto w-fit max-w-[90%] rounded-2xl bg-muted px-3 py-2">{m.question}</p>
                    <p className="whitespace-pre-wrap">
                      {m.answer || tUi("Unable to answer. Please try again.")}
                    </p>
                    {m.asOf && (
                      <time className="text-xs text-muted-foreground">{clock(m.asOf, tUi.locale)}</time>
                    )}
                  </div>
                ))}
                {asking && <Skeleton className="h-16" />}
              </>
            ) : (
              <>
                {view !== "summary" && <h3 className="font-semibold">{question[3]}</h3>}
                {brief?.failed && (
                  <p className="text-xs text-amber-600">
                    {tUi("AI analysis unavailable. Showing confirmed records.")}
                  </p>
                )}
                <LiveAnalysis
                  data={d}
                  view={view}
                  signal={signal}
                  brief={view === "sentiment" && !analysis ? null : brief}
                  now={now}
                  onJourney={() => show("journey")}
                />
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center justify-between border-b px-4 py-2 text-xs text-muted-foreground">
            <span>Contact Center{d.handoff?.status === "Linked" ? " · Telnyx" : ""}</span>
            <span className="flex items-center gap-2">
              {clock(customer ? journey.data?.asOf : d.asOf, tUi.locale)}
              {closed && (
                <button
                  type="button"
                  onClick={() => {
                    if (days) journey.reload();
                    reload();
                    setDays(null);
                    setSelected("summary");
                  }}
                  aria-label={tUi("Refresh analysis")}
                  className="rounded p-1 hover:bg-muted"
                >
                  <RefreshCw className="size-3.5" />
                </button>
              )}
            </span>
          </div>
          {!catalog && (
            <div className="shrink-0 p-2.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="mb-1 rounded p-1 hover:bg-muted"
                  aria-label={tUi("Previous group")}
                  onClick={() =>
                    show(groups[(groups.indexOf(group) + groups.length - 1) % groups.length][3][0][0])
                  }
                >
                  <ChevronLeft className="size-4" />
                </button>
                <Chips active={group[0]}>
                  {groups.map(([name, Icon, color, entries]) => (
                    <button
                      key={name}
                      className={chip + " " + color}
                      aria-pressed={group[0] === name}
                      onClick={() => show(entries[0][0])}
                    >
                      <Icon className="size-3.5" />
                      {name}
                    </button>
                  ))}
                </Chips>
                <button
                  className="mb-1 rounded p-1 hover:bg-muted"
                  aria-label={tUi("Next group")}
                  onClick={() => show(groups[(groups.indexOf(group) + 1) % groups.length][3][0][0])}
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
              <Chips active={view}>
                {group[3].map(([id, Icon, name, q]) => (
                  <button
                    key={id}
                    title={q}
                    aria-pressed={view === id}
                    className={chip + " border bg-muted"}
                    onClick={() => show(id)}
                  >
                    <Icon className="size-3.5 text-emerald-500" />
                    {name}
                  </button>
                ))}
              </Chips>
              <form
                className="flex items-center gap-1 rounded-xl border bg-background p-1.5 focus-within:ring-1 focus-within:ring-ring"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!draft.trim() || asking || (customer && !journey.data)) return;
                  show(customer ? "customer-chat" : "chat");
                  ask(draft.trim());
                  setDraft("");
                }}
              >
                {messages.length > 0 && (
                  <button
                    type="button"
                    className="p-1"
                    aria-label={tUi("Conversation")}
                    onClick={() => show(customer ? "customer-chat" : "chat")}
                  >
                    <MessagesSquare className="size-4" />
                  </button>
                )}
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={1500}
                  placeholder={
                    customer ? tUi("Ask about this customer journey…") : tUi("Ask about this interaction…")
                  }
                  aria-label={
                    customer ? tUi("Ask about this customer journey…") : tUi("Ask about this interaction…")
                  }
                  className="min-w-0 flex-1 bg-transparent px-1.5 text-xs outline-none"
                />
                <button
                  type="submit"
                  aria-label={tUi("Send")}
                  disabled={asking || !draft.trim() || (customer && !journey.data)}
                  className="rounded-lg bg-emerald-500 p-1.5 text-black disabled:opacity-50"
                >
                  <ArrowUp className="size-4" />
                </button>
              </form>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
