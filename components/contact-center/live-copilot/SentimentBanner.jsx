"use client";

import { ChevronRight, CircleAlert, MoveRight, TrendingDown, TrendingUp } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Skeleton } from "@/components/ui/skeleton";
import InteractionPreviewAction from "../InteractionPreviewAction";

export const signed = (n) => (n == null ? "—" : n > 0 ? "+" + n : String(n).replace("-", "−"));

export default function SentimentBanner({
  signal,
  interaction,
  onEvidence,
  pending,
  failed,
  now,
  canMonitor,
  closed = false,
}) {
  const tUi = useUiText();
  const { value, level, delta, review, watch, request, at } = signal;
  const tone = review
    ? "text-red-600 dark:text-red-400"
    : watch
      ? "text-amber-700 dark:text-amber-400"
      : value == null
        ? "text-muted-foreground"
        : value > 15
          ? "text-emerald-700 dark:text-emerald-400"
          : "text-sky-700 dark:text-sky-400";
  const Trend = delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : MoveRight;
  const elapsed = at ? Math.max(0, Math.floor((now - Date.parse(at)) / 1000)) : null;
  const age =
    elapsed == null
      ? ""
      : elapsed >= 60
        ? tUi("{value0} min ago", { value0: Math.floor(elapsed / 60) })
        : tUi("{value0}s ago", { value0: elapsed });
  const labels = {
    "Very positive": tUi("Very positive"),
    Positive: tUi("Positive"),
    Neutral: tUi("Neutral"),
    Negative: tUi("Negative"),
    "Very negative": tUi("Very negative"),
  };
  const reason = request
    ? tUi("Customer asked for a supervisor.")
    : review
      ? tUi("Strong negative wording. Review the latest statements.")
      : watch
        ? tUi("Review the change in customer wording.")
        : delta > 0
          ? tUi("Customer sentiment is improving.")
          : delta < 0
            ? tUi("Customer sentiment is declining.")
            : tUi("Based on customer wording only.");
  return (
    <section
      data-testid={closed ? "history-sentiment" : "live-sentiment"}
      className={`mx-3 mb-2 shrink-0 rounded-xl border-l-4 border-current bg-muted/60 px-3 py-2.5 ${tone}`}
    >
      <button className="block w-full text-left" onClick={onEvidence} type="button">
        <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
          <span className="font-semibold uppercase tracking-wider">
            {closed ? tUi("Final customer sentiment") : tUi("Customer sentiment")}
          </span>
          <span className="inline-flex items-center gap-1">
            {at && (
              <time dateTime={at}>
                {new Date(at).toLocaleTimeString(tUi.locale, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}{" "}
                {!closed && <>· {age}</>}
              </time>
            )}
            <ChevronRight className="size-3.5" />
          </span>
        </div>
        {pending && value == null ? (
          <Skeleton className="mt-2 h-9 w-full" />
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <strong className="text-3xl font-bold tabular-nums tracking-tight">{signed(value)}</strong>
            {value == null ? (
              <span className="flex-1 text-xs">
                {failed
                  ? tUi("Sentiment analysis unavailable")
                  : tUi("Not enough customer speech or messages")}
              </span>
            ) : (
              <>
                <div className="text-sm font-semibold">
                  {labels[level]}
                  {delta != null && (
                    <div className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                      <Trend className="size-3.5" />
                      {signed(delta)} {closed ? tUi("vs start") : tUi("pts")}
                    </div>
                  )}
                </div>
                <div className="ml-auto min-w-20 max-w-40 flex-1" aria-hidden="true">
                  <div className="relative flex gap-0.5">
                    {Array.from({ length: 12 }, (_, i) => (
                      <span
                        key={i}
                        className={`h-1.5 flex-1 rounded-sm ${i < 3 ? "bg-red-400" : i < 5 ? "bg-amber-400" : i < 7 ? "bg-zinc-400" : "bg-emerald-500"}`}
                      />
                    ))}
                    <span
                      style={{ left: (value + 100) / 2 + "%" }}
                      className="absolute -top-1 h-3.5 w-1 -translate-x-1/2 rounded bg-foreground ring-2 ring-card"
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                    <span>−100</span>
                    <span>0</span>
                    <span>+100</span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </button>
      {closed && signal.low && (
        <button
          type="button"
          onClick={onEvidence}
          className="mt-2 flex w-full flex-wrap items-center justify-between gap-1 border-t pt-2 text-left text-xs text-foreground"
        >
          <span
            className={
              signal.low.score < -15 ? "font-medium text-red-600 dark:text-red-400" : "text-muted-foreground"
            }
          >
            {tUi("Lowest score")} {signed(signal.low.score)}
            {signal.low.at && " · " + new Date(signal.low.at).toLocaleTimeString(tUi.locale)}
          </span>
          <span className="rounded-lg border bg-card px-2 py-1">{tUi("Quotes")}</span>
        </button>
      )}
      {!closed && (value != null || request) && (
        <div className="mt-2 flex items-center gap-2 border-t pt-2 text-xs">
          <div className="flex-1">
            {(review || watch) && (
              <div className="mb-0.5 flex items-center gap-1 font-semibold">
                <CircleAlert className="size-3.5" />
                {review ? tUi("Review now") : tUi("Watch closely")}
              </div>
            )}
            <span className="text-foreground">{reason}</span>
          </div>
          {review && canMonitor ? (
            <div className="shrink-0 rounded-lg bg-red-500 [&_button]:inline-flex [&_button]:items-center [&_button]:text-white [&_button:hover]:bg-red-600">
              <InteractionPreviewAction interaction={interaction} monitorLabel />
            </div>
          ) : (
            <button
              className="shrink-0 rounded-lg border bg-card px-2 py-1.5 text-foreground"
              onClick={onEvidence}
            >
              {tUi("Evidence")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
