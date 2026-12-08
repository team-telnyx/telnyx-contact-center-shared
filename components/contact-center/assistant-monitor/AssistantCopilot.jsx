"use client";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ArrowUp, CircleAlert, LockKeyhole, Sparkles, X } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { sentimentSignal } from "@/lib/contact-center/live-sentiment.mjs";
import { useLiveInteraction } from "../live-copilot/use-live-interaction";

function Sentiment({ signal }) {
  const tUi = useUiText();
  const { value, points, level, reason } = signal;
  const x = (i) => (points.length === 1 ? 120 : 6 + (228 * i) / (points.length - 1));
  const y = (score) => 31 - score * 0.25;
  return (
    <div className="rounded-xl border px-3 py-2.5">
      <div className="flex flex-wrap justify-between gap-1 font-medium">
        <span>{tUi("Caller sentiment")}</span>
        <span
          className={
            value < -15
              ? "text-rose-600 dark:text-rose-400"
              : value > 15
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-muted-foreground"
          }
        >
          {tUi(level)} {value != null && (value > 0 ? "+" + value : value)}
        </span>
      </div>
      {points.some((p) => p.score != null) && (
        <svg
          viewBox="0 0 240 62"
          role="img"
          aria-label={tUi("Sentiment for recent caller messages")}
          className="my-1 w-full text-emerald-600 dark:text-emerald-400"
        >
          <path d="M 0 31 H 240" className="stroke-muted-foreground/40" strokeDasharray="4 4" />
          {points.map(
            ({ score, text }, i) =>
              score != null && (
                <g key={i}>
                  <title>
                    {text} · {score}
                  </title>
                  {points[i - 1]?.score != null && (
                    <line
                      x1={x(i - 1)}
                      y1={y(points[i - 1].score)}
                      x2={x(i)}
                      y2={y(score)}
                      stroke="currentColor"
                      strokeWidth="2"
                    />
                  )}
                  <circle
                    cx={x(i)}
                    cy={y(score)}
                    r="3.5"
                    className={score < -15 ? "fill-rose-500" : "fill-current"}
                  />
                </g>
              ),
          )}
        </svg>
      )}
      {reason && <p className="text-xs leading-relaxed text-muted-foreground">{reason}</p>}
    </div>
  );
}
function Insight({ label, children }) {
  return children ? (
    <section className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
      <p>{children}</p>
    </section>
  ) : null;
}
function Loading() {
  return (
    <div className="space-y-3" aria-busy="true">
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
export default function AssistantCopilot({ call, close }) {
  const tUi = useUiText();
  const { data, brief, error, ask, asking, messages, reload } = useLiveInteraction(
    call.id,
    "ai-assistants",
    tUi.locale,
  );
  const [question, set] = useState("");
  const feed = useRef(null);
  useEffect(() => {
    if (feed.current && (messages.length || asking)) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messages, asking]);
  const analysis = brief?.result;
  const current = analysis && brief.customerRevision === data?.customerRevision;
  const signal = current ? sentimentSignal(data.turns, analysis) : null;
  const alert = signal?.request
    ? tUi("Caller requested a supervisor")
    : call.needsAttention
      ? tUi("Check the event timeline for errors.")
      : signal?.review || signal?.watch
        ? tUi("Review caller sentiment")
        : null;
  const ready = !error && data?.turns.length > 0 && !asking;
  const submit = (q) => {
    if (!ready || !q.trim()) return;
    set("");
    ask(q.trim());
  };
  return (
    <aside
      data-testid="assistant-copilot"
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm"
    >
      <header className="flex items-center gap-2.5 border-b px-4 py-3">
        <Image
          src="/images/copilot-robot.webp"
          unoptimized
          alt=""
          width={36}
          height={36}
          className="size-9 rounded-full object-cover"
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold tracking-tight">{tUi("AI Copilot")}</h2>
          <p className="text-xs text-muted-foreground">
            {!analysis
              ? tUi("Live analysis")
              : brief.revision !== data?.revision
                ? tUi("Updating analysis…")
                : tUi("Updated {value0}", { value0: new Date(brief.asOf).toLocaleTimeString(tUi.locale) })}
          </p>
        </div>
        <Button size="icon" variant="ghost" className="size-7" aria-label={tUi("Close AI Copilot")} onClick={close}>
          <X />
        </Button>
      </header>
      <div
        ref={feed}
        className="min-h-0 flex-1 space-y-4 overflow-auto overscroll-contain p-4 text-[13px] leading-relaxed [overflow-wrap:anywhere] [scrollbar-width:thin]"
      >
        {alert && (
          <div
            role="status"
            className="flex gap-2 rounded-lg border border-amber-500/30 p-3 font-medium text-amber-700 dark:text-amber-400"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            {alert}
          </div>
        )}
        {error || brief?.failed ? (
          <div className="space-y-2">
            <p>{tUi("Live analysis unavailable")}</p>
            <Button variant="outline" size="sm" onClick={reload}>
              {tUi("Retry")}
            </Button>
          </div>
        ) : !data ? (
          <Loading />
        ) : !data.turns.length ? (
          <p className="text-muted-foreground">{tUi("Analysis starts with the first confirmed message.")}</p>
        ) : !analysis ? (
          <Loading />
        ) : (
          <>
            {data.partial && (
              <p className="text-xs text-amber-700 dark:text-amber-400">{tUi("Based on a partial transcript")}</p>
            )}
            <section className="space-y-1.5">
              <h3 className="flex items-start gap-2 text-sm font-semibold">
                <Sparkles className="mt-0.5 size-4 shrink-0 text-violet-500" />
                {analysis.topic || tUi("Summary")}
              </h3>
              <p>{analysis.summary}</p>
            </section>
            {signal && <Sentiment signal={{ ...signal, reason: analysis.reason }} />}
            <Insight label={tUi("Commitments")}>{analysis.commitments}</Insight>
            <Insight label={tUi("Handoff")}>{analysis.handoff}</Insight>
            <Insight label={tUi("Suggested next step")}>{analysis.next}</Insight>
          </>
        )}
        {messages.map((m, i) => (
          <div key={i} className="space-y-2">
            <p className="ml-5 rounded-xl rounded-tr-sm bg-muted p-2.5">{m.question}</p>
            <p className={cn("whitespace-pre-wrap", m.error && "text-destructive")}>
              {m.error ? tUi("Unable to answer this question.") : m.answer}
            </p>
          </div>
        ))}
        {asking && <Skeleton className="h-10 w-4/5" />}
      </div>
      <form
        className="space-y-2 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit(question);
        }}
      >
        {ready && !messages.length && !question && (
          <div className="flex flex-wrap gap-1.5">
            {[tUi("What is unresolved?"), tUi("Any risks?")].map((q) => (
              <button
                type="button"
                className="rounded-lg border px-2 py-1 text-xs hover:bg-muted"
                key={q}
                onClick={() => submit(q)}
              >
                {q}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-1 rounded-xl border p-1.5 focus-within:ring-1 focus-within:ring-ring">
          <textarea
            className="min-h-8 flex-1 resize-none px-1.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60"
            disabled={!ready}
            aria-label={tUi("Ask about this call")}
            rows={1}
            maxLength={1500}
            value={question}
            placeholder={tUi("Ask about this call")}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit(question);
              }
            }}
          />
          <Button
            size="icon"
            type="submit"
            className="size-8 rounded-lg"
            aria-label={tUi("Send question")}
            disabled={!ready || !question.trim()}
          >
            <ArrowUp />
          </Button>
        </div>
        <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
          <LockKeyhole className="size-3" />
          {tUi("Private to you")}
        </p>
      </form>
    </aside>
  );
}
