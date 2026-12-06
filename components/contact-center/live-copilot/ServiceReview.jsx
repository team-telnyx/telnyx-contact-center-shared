"use client";

import { CheckCircle2, CircleAlert, Clock3, Flag, MinusCircle } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { slaTiming } from "@/lib/contact-center/sla-display.mjs";

export function SlaBadge({ state }) {
  const tUi = useUiText();
  const [label, Icon, tone] = {
    met: [tUi("Met"), CheckCircle2, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"],
    breached: [tUi("Breached"), CircleAlert, "bg-red-500/10 text-red-700 dark:text-red-400"],
    pending: [tUi("Pending"), Clock3, "bg-blue-500/10 text-blue-700 dark:text-blue-400"],
    unserved: [tUi("Unserved"), MinusCircle, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
  }[state] || [
    { excluded: tUi("Excluded"), disabled: tUi("Disabled"), not_configured: tUi("Not configured") }[state] ||
      tUi("Unavailable"),
    MinusCircle,
    "bg-muted text-muted-foreground",
  ];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${tone}`}
    >
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

function interval(seconds) {
  const whole = Math.floor(Math.abs(seconds));
  const fraction = Math.round((Math.abs(seconds) - whole) * 1000);
  if (whole < 60) return Math.round(Math.abs(seconds) * 1000) / 1000 + "s";
  return (
    [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
      .slice(whole >= 3600 ? 0 : 1)
      .map((n) => String(n).padStart(2, "0"))
      .join(":") + (fraction ? "." + String(fraction).padStart(3, "0") : "")
  );
}

export default function ServiceReview({ data, now }) {
  const tUi = useUiText();
  const rows =
    data.measurements ||
    (data.sla
      ? [{ ...data.sla, started: data.sla.started || data.enqueued || data.started, ended: data.ended }]
      : []);
  const time = (at) =>
    at
      ? new Date(at).toLocaleString(tUi.locale, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      : "—";
  const voice = ["voice", "video"].includes(data.channel);
  return (
    <>
      {rows.length === 0 && <p className="text-muted-foreground">{tUi("No SLA measurement recorded")}</p>}
      {rows.length > 1 && (
        <p className="text-xs text-muted-foreground">{tUi("Each queue visit has its own service target.")}</p>
      )}
      {rows.map((m, i) => {
        const timing = slaTiming(m, now);
        const late = m.state === "breached";
        const neutral = m.state === "unserved" || m.state === "pending";
        const fill = late ? "bg-red-500" : neutral ? "bg-amber-500" : "bg-emerald-500";
        const title = late
          ? tUi("Over by")
          : m.state === "pending"
            ? tUi("Time remaining")
            : m.state === "unserved"
              ? tUi("Ended before deadline")
              : tUi("Within target by");
        const details = [
          [tUi("Started"), time(m.started)],
          [tUi("Deadline"), time(m.deadline)],
          [
            m.served
              ? voice
                ? tUi("Answered")
                : tUi("First human reply")
              : m.ended
                ? tUi("Closed")
                : tUi("Service event"),
            time(m.served || m.ended),
          ],
          [tUi("Policy"), m.source === "queue" ? tUi("Queue") : m.source === "global" ? tUi("Global") : null],
          [tUi("Exclusion reason"), m.reason],
        ];
        return (
          <section
            key={i}
            className="space-y-3 rounded-xl border bg-muted/30 p-3"
            data-testid="sla-measurement"
          >
            <header className="flex items-center justify-between gap-2">
              <strong className="flex min-w-0 items-center gap-2">
                <Flag className="size-4 shrink-0 text-muted-foreground" />
                {rows.length > 1 && `#${i + 1} · `}
                {m.queue || data.queue || tUi("SLA")}
              </strong>
              <SlaBadge state={m.state} />
            </header>
            {timing && (
              <>
                <div className="grid grid-cols-3 gap-1 text-xs text-muted-foreground">
                  {[
                    [tUi("Target"), timing.target],
                    [m.served ? tUi("Response time") : tUi("Elapsed"), timing.elapsed],
                    [title, timing.margin],
                  ].map(([label, n], j) => (
                    <div key={label}>
                      {label}
                      <div
                        className={`mt-1 text-base font-semibold tabular-nums ${j !== 2 || neutral ? "text-foreground" : late ? "text-red-500" : "text-emerald-600 dark:text-emerald-400"}`}
                      >
                        {interval(n)}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="relative h-2 rounded bg-muted">
                  <div
                    className={`h-full rounded ${fill}`}
                    style={{ width: Math.min(100, timing.used / Math.max(1.2, timing.used / 100)) + "%" }}
                  />
                  <span
                    className="absolute -top-1 h-4 w-0.5 bg-foreground"
                    style={{ left: 100 / Math.max(1.2, timing.used / 100) + "%" }}
                  />
                </div>
                <div className="text-xs text-muted-foreground">
                  {tUi("{value0}% of target time used", { value0: Math.round(timing.used) })}
                </div>
              </>
            )}
            {!m.served && m.ended && ["breached", "unserved"].includes(m.state) && (
              <p className="text-xs">{tUi("No human response was recorded before this stage ended.")}</p>
            )}
            <dl className="divide-y text-xs">
              {details
                .filter(([, v]) => v && v !== "—")
                .map(([name, v]) => (
                  <div key={name} className="flex justify-between gap-2 py-1.5">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="text-right tabular-nums">{v}</dd>
                  </div>
                ))}
            </dl>
          </section>
        );
      })}
      <p className="text-xs text-muted-foreground">
        {tUi(
          "Voice and video measure answer time. Messaging measures the first human response, not delivery.",
        )}
      </p>
    </>
  );
}
