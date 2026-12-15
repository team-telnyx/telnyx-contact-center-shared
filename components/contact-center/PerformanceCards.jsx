"use client";
import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import { useUiText } from "@/components/i18n/use-ui-text";
import { usePublishedSchedule } from "@/components/workforce/use-published-schedule";
import {
  activityColors,
  activityLabels,
} from "@/components/workforce/personal-calendar.mjs";
import { useAuth } from "@/components/auth-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { dashboardCatalogs } from "@/lib/contact-center/dashboard-layout.mjs";
import AgentShiftSchedule from "./AgentShiftSchedule";

const tones = [
  "#10b981",
  "#38bdf8",
  "#a78bfa",
  "#eab308",
  "#fb7185",
  "#14b8a6",
  "#64748b",
];

function ScheduleSummary({ current, format }) {
  const tUi = useUiText();
  const { user } = useAuth();
  const [now, tick] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  const schedule = usePublishedSchedule(
    user.id,
    now,
    Math.floor(+now / 300000),
  );
  if (schedule.loading) return <Skeleton className="h-28" />;
  if (schedule.error) return <p role="alert">{tUi("Schedule unavailable.")}</p>;
  const shifts = schedule.shifts
    .filter(
      (s) =>
        Date.parse(s.end) > +now && (!current || Date.parse(s.start) <= +now),
    )
    .slice(0, 7);
  if (!shifts.length)
    return (
      <p className="text-sm text-muted-foreground">
        {current
          ? tUi("No shift in progress.")
          : tUi("No upcoming shifts in this period.")}
      </p>
    );
  const clock = new Intl.DateTimeFormat(tUi.locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <div className="space-y-4 text-sm">
      {shifts.map((s) => (
        <div key={s.key} className="space-y-2">
          <b>
            {new Date(s.start).toLocaleDateString(tUi.locale, {
              dateStyle: "medium",
            })}{" "}
            · {clock.format(new Date(s.start))} –{" "}
            {clock.format(new Date(s.end))}
          </b>
          {format === "Timeline" && (
            <div className="relative h-3 overflow-hidden rounded bg-muted">
              {s.activities.map((a) => {
                const percent = (value) =>
                  (100 * (Date.parse(value) - Date.parse(s.start))) /
                  (Date.parse(s.end) - Date.parse(s.start));
                return (
                  <span
                    key={a.id}
                    className="absolute inset-y-0"
                    style={{
                      left: percent(a.start) + "%",
                      width: percent(a.end) - percent(a.start) + "%",
                      backgroundColor: activityColors[a.type],
                    }}
                  />
                );
              })}
            </div>
          )}
          {current &&
            s.activities.map((a) => (
              <div className="flex items-center gap-2 text-xs" key={a.id}>
                <i
                  className="size-2 rounded-full"
                  style={{ backgroundColor: activityColors[a.type] }}
                />
                {tUi(activityLabels[a.type] || a.type)}
                <span className="ml-auto">
                  {clock.format(new Date(a.start))} –{" "}
                  {clock.format(new Date(a.end))}
                </span>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

function Breakdown({ rows, format, percentage = false, dimension, measure }) {
  const tUi = useUiText();
  const max = percentage
    ? 100
    : rows.reduce((peak, r) => Math.max(peak, r.total), 1);
  const total = rows.reduce((sum, r) => sum + r.total, 0);
  const chart = rows.map((row, i) => ({
    ...row,
    fill: tones[i % tones.length],
  }));
  if (!rows.length || (!percentage && !total))
    return (
      <p className="text-sm text-muted-foreground">
        {tUi("No closed interactions in this period.")}
      </p>
    );
  if (format === "Table") {
    return (
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="pb-2">{dimension ?? tUi("Channel")}</th>
            <th className="pb-2 text-right">
              {measure ?? (percentage ? tUi("SLA") : tUi("Closed"))}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, total }, index) => (
            <tr key={index} className="border-t">
              <td className="py-2">{label}</td>
              <td className="text-right tabular-nums">
                {total == null
                  ? "—"
                  : percentage
                    ? total.toFixed(1) + "%"
                    : total}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-4">
      {format === "Donut" && (
        <div className="relative mx-auto size-36">
          <PieChart width={144} height={144}>
            <Pie
              data={chart}
              dataKey="total"
              nameKey="label"
              innerRadius={49}
              outerRadius={70}
              isAnimationActive={false}
            />
          </PieChart>
          <strong className="absolute inset-0 grid place-items-center text-2xl">
            {total}
          </strong>
        </div>
      )}
      <div className="min-w-0 flex-[1_1_10rem] space-y-3">
        {chart.map(({ label, total, fill }, i) => (
          <div key={i} className="flex items-center gap-2 text-xs">
            <i
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: fill }}
            />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {label}
            </span>
            {format === "Bars" && (
              <div className="h-2 flex-[2] rounded-full bg-muted">
                <div
                  className="h-full rounded-full"
                  style={{
                    backgroundColor: fill,
                    width: (100 * total) / max + "%",
                  }}
                />
              </div>
            )}
            <b className="tabular-nums">
              {total == null
                ? "—"
                : percentage
                  ? total.toFixed(1) + "%"
                  : total}
            </b>
          </div>
        ))}
      </div>
    </div>
  );
}

function Series({ rows, format, label, hourly }) {
  const tUi = useUiText();
  if (!rows.length)
    return (
      <p className="text-sm text-muted-foreground">
        {tUi("No interactions in this period.")}
      </p>
    );
  if (format === "Table")
    return (
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr>
              <th>{tUi("Time")}</th>
              <th>{label}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.bucket} className="border-t">
                <td className="py-2">{row.bucket}</td>
                <td>{row.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  const Chart = format === "Columns" ? BarChart : LineChart;
  return (
    <div className="h-48">
      <ResponsiveContainer width="100%" height="100%">
        <Chart data={rows}>
          <CartesianGrid
            vertical={false}
            strokeDasharray="3 3"
            opacity={0.25}
          />
          <XAxis
            dataKey="bucket"
            tick={{ fontSize: 10 }}
            tickFormatter={(v) => (hourly ? v.slice(11) : v.slice(5, 10))}
          />
          <YAxis width={35} allowDecimals={false} tick={{ fontSize: 10 }} />
          <Tooltip
            contentStyle={{
              background: "var(--popover)",
              borderRadius: 10,
              fontSize: 12,
            }}
          />
          {format === "Columns" ? (
            <Bar name={label} dataKey="total" fill="#8b5cf6" maxBarSize={40} />
          ) : (
            <Line
              name={label}
              dataKey="total"
              stroke="#10b981"
              strokeWidth={2}
              dot={{ r: 2 }}
            />
          )}
        </Chart>
      </ResponsiveContainer>
    </div>
  );
}

function Content({ id, format, data, sections, trend, title }) {
  const tUi = useUiText();
  if (id === "schedule" || id === "shift")
    return <ScheduleSummary current={id === "shift"} format={format} />;
  if (id === "wrapup")
    return (
      <Breakdown
        rows={(data.wrapup || []).map((row) => ({
          label: [
            row.name === "No disposition" ? tUi("No disposition") : row.name,
            tUi(
              data.channels.find((c) => c.channel === row.channel)?.label ||
                row.channel,
            ),
          ].join(" · "),
          total: row.interactions,
        }))}
        dimension={tUi("Wrap-up code")}
        measure={tUi("Interactions")}
        format={format}
      />
    );
  if (id === "handlingTime" || id === "talkTime") {
    const seconds =
      id === "handlingTime"
        ? data.totals.avgHandlingSeconds
        : data.totals.totalTalkSeconds;
    const value = Math.round(seconds);
    return (
      <div className="space-y-3">
        <strong className="text-3xl tabular-nums">
          {seconds == null
            ? "—"
            : [
                Math.floor(value / 3600),
                Math.floor(value / 60) % 60,
                value % 60,
              ]
                .map((n) => String(n).padStart(2, "0"))
                .join(":")}
        </strong>
        <p className="text-xs text-muted-foreground">
          {id === "handlingTime"
            ? tUi("Elapsed handling time including wrap-up")
            : tUi("Talk time on answered calls")}
        </p>
      </div>
    );
  }
  if (id === "mix" || id === "slaChannels")
    return (
      <Breakdown
        rows={data.channels.map((c) => ({
          label: tUi(c.label),
          total: id === "mix" ? c.closed : c.sla.rate,
        }))}
        format={format}
        percentage={id === "slaChannels"}
      />
    );
  if (id === "queues" && format === "Bars")
    return (
      <Breakdown
        rows={data.queues.map((q) => ({
          label:
            q.queue_name +
            " · " +
            tUi(
              data.channels.find((c) => c.channel === q.channel)?.label ||
                q.channel,
            ),
          total: q.total,
        }))}
        format={format}
      />
    );
  if (id === "sla") {
    const rate = data.sla.rate;
    return (
      <div className="grid justify-items-center gap-2">
        {format === "Gauge" && (
          <svg viewBox="0 0 110 58" className="w-44" aria-hidden="true">
            <path
              d="M5 54a50 50 0 0 1 100 0"
              fill="none"
              stroke="currentColor"
              opacity=".12"
              strokeWidth="9"
            />
            <path
              d="M5 54a50 50 0 0 1 100 0"
              fill="none"
              stroke="#10b981"
              pathLength="100"
              strokeDasharray={(rate ?? 0) + " 100"}
              strokeWidth="9"
            />
          </svg>
        )}
        <strong className="text-3xl">
          {rate == null ? "—" : Number(rate).toFixed(1) + "%"}
        </strong>
        <p className="text-xs text-muted-foreground">
          {tUi("Evaluated measurements: {value0}", {
            value0: data.sla.denominator,
          })}
        </p>
        <details className="mt-2 w-full text-sm">
          <summary className="cursor-pointer">{tUi("Details")}</summary>
          {sections.sla}
        </details>
      </div>
    );
  }
  if (format === "KPI") {
    const value =
      id === "waiting"
        ? data.totals.waiting + data.totals.offered
        : id === "working"
          ? data.workload.interactions.length
          : data.totals[id];
    return (
      <div className="space-y-3">
        <strong className="text-4xl tabular-nums">{value}</strong>
        <p className="text-xs text-muted-foreground">
          {id === "working"
            ? tUi("All channels, including offered work and wrap-up")
            : ["abandoned", "failed"].includes(id)
              ? tUi("Closed in range")
              : id === "closed"
                ? tUi("Completed, abandoned and failed")
                : id === "received"
                  ? tUi("Distinct interactions created")
                  : id === "waiting"
                    ? tUi("Queued and offered interactions")
                    : tUi("Live interactions · all ages")}
        </p>
      </div>
    );
  }
  return (
    <Series
      rows={id === "received" ? data.receivedTrend || [] : trend}
      format={format}
      label={title}
      hourly={data.scope.bucket === "hour"}
    />
  );
}

export default function PerformanceCards({
  scope,
  cards,
  data,
  sections,
  loading,
}) {
  const { cards: dashboardCards } = dashboardCatalogs[scope];
  const tUi = useUiText();
  const totals = new Map();
  for (const row of data?.trend || [])
    totals.set(row.bucket, (totals.get(row.bucket) || 0) + Number(row.total));
  const trend = Array.from(totals, ([bucket, total]) => ({ bucket, total }));
  return (
    <div className="grid min-w-0 gap-4 @2xl:grid-cols-2">
      {cards.map(({ id, width, format }) => {
        const schedule = id === "shift" || id === "schedule";
        const section =
          (id === "working" && format === "List") ||
          (id === "queues" && format === "Table") ||
          [
            "channels",
            "slaDetails",
            "workforce",
            "agents",
            "breaches",
          ].includes(id);
        return (
          <div
            key={id}
            className={"min-w-0 " + (width === "full" ? "col-span-full" : "")}
          >
            {!schedule && loading ? (
              <Skeleton className="h-56 rounded-xl" />
            ) : !schedule && !data ? null : id === "schedule" &&
              format === "Timeline" ? (
              <AgentShiftSchedule />
            ) : (id === "working" && section) ||
              id === "capacity" ||
              id === "channelTrend" ? (
              sections[id]
            ) : (
              <Card className="h-full min-w-0 space-y-4 overflow-x-auto rounded-xl p-5">
                {section ? (
                  sections[id]
                ) : (
                  <>
                    <h3 className="text-sm font-semibold">
                      {tUi(
                        id === "mix"
                          ? "Closed interactions by channel"
                          : dashboardCards[id][0],
                      )}
                    </h3>
                    <Content
                      title={tUi(dashboardCards[id][0])}
                      id={id}
                      format={format}
                      data={data}
                      trend={trend}
                      sections={sections}
                    />
                  </>
                )}
              </Card>
            )}
          </div>
        );
      })}
    </div>
  );
}
