"use client";
import { sourceText } from "@/lib/i18n/source-text.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
} from "react";
import DashboardWorkspace from "@/components/contact-center/DashboardWorkspace";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  IconAlertTriangle,
  IconCloud,
  IconDatabase,
  IconGitBranch,
  IconPhone,
  IconRefresh,
  IconRobot,
  IconRoute,
  IconServer,
  IconShieldCheck,
  IconSparkles,
  IconUsers,
} from "@tabler/icons-react";

import { SystemSectionPage } from "@/components/admin/SystemSectionNav";
import {
  AdminPageHeader,
  AdminPageShell,
} from "@/components/contact-center/WorkspacePageLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const RANGE_OPTIONS = [
  { id: "24h", label: "24 hours" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
];

const INVENTORY_TILES = [
  {
    key: "users",
    label: "Users",
    icon: IconUsers,
    detail: (inventory, tUi) =>
      inventory.usersActive == null
        ? tUi("Verification status unavailable")
        : tUi("Verified accounts: {value0}", { value0: inventory.usersActive }),
    tone: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  {
    key: "queues",
    label: "Queues",
    icon: IconRoute,
    detail: (inventory, tUi) =>
      inventory.queuesActive == null
        ? tUi("Queue status unavailable")
        : tUi("Active queues: {value0}", { value0: inventory.queuesActive }),
    tone: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  },
  {
    key: "numbers",
    label: "Numbers",
    icon: IconPhone,
    detail: (_inventory, tUi) => tUi("Telnyx number inventory"),
    tone: "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
  },
  {
    key: "assistants",
    label: "AI Assistants",
    icon: IconRobot,
    detail: (_inventory, tUi) => tUi("Assistants available in Telnyx"),
    tone: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  {
    key: "flows",
    label: "Call & App Flows",
    icon: IconGitBranch,
    detail: (_inventory, tUi) => tUi("Locally configured flows"),
    tone: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  {
    key: "skills",
    label: "Skills",
    icon: IconSparkles,
    detail: (inventory, tUi) =>
      inventory.skillsActive == null
        ? tUi("Skill status unavailable")
        : tUi("Active skills: {value0}", { value0: inventory.skillsActive }),
    tone: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  },
];

function formatValue(value) {
  return value == null ? "—" : Number(value).toLocaleString();
}

function formatTimestamp(value, tUi = sourceText) {
  if (!value) return tUi("Not available");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return tUi("Not available");
  return new Intl.DateTimeFormat(tUi.locale || "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatActivityType(value, tUi = sourceText) {
  const labels = {
    login: tUi("Login", undefined, "audit event"),
    logout: tUi("Logout", undefined, "audit event"),
  };
  if (labels[value]) return labels[value];
  return String(value || "activity")
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function DashboardTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-xl">
      <div className="mb-1 font-semibold">{label}</div>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div
            key={entry.dataKey || entry.name}
            className="flex min-w-36 items-center justify-between gap-4"
          >
            <span className="capitalize text-muted-foreground">
              {String(entry.name || entry.dataKey)}
            </span>
            <span className="font-semibold">
              {Number(entry.value || 0).toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function InventoryTile({ item, inventory }) {
  const tUi = useUiText();
  const Icon = item.icon;
  return (
    <Card className="overflow-hidden border bg-card shadow-sm transition hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-md">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <span className={`rounded-2xl p-3 ${item.tone}`}>
            <Icon className="size-5" />
          </span>
          <span className="text-3xl font-semibold tracking-tight">
            {formatValue(inventory[item.key])}
          </span>
        </div>
        <div className="mt-5">
          <h3 className="font-semibold">{tUi(item.label)}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {item.detail(inventory, tUi)}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function ServiceCard({ icon: Icon, label, service }) {
  const tUi = useUiText();
  const ready = service?.ready === true;
  const unavailable = service?.status === "not_configured";
  return (
    <Card className="border bg-card shadow-sm">
      <CardContent className="flex items-start gap-4 p-5">
        <span
          className={`flex size-11 shrink-0 items-center justify-center rounded-2xl ${
            ready
              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
              : "bg-amber-500/15 text-amber-600 dark:text-amber-300"
          }`}
        >
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{label}</h3>
            <Badge
              variant="outline"
              className={
                ready
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }
            >
              {ready
                ? tUi("Connected")
                : unavailable
                  ? tUi("Not configured")
                  : tUi("Attention")}
            </Badge>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            {service?.detail || tUi("Status unavailable")}
          </p>
          {service?.latencyMs != null ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {service.latencyMs}
              {tUi(" ms query latency")}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function DashboardLoading() {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-36 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-32 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}

export default function SystemDashboardPage() {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <SystemDashboard />
    </Suspense>
  );
}

function SystemDashboard() {
  const [actions, setActions] = useState(null);
  const request = useRef(null);
  const tUi = useUiText();
  const [range, setRange] = useState("24h");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        `/api/admin/system-dashboard?range=${encodeURIComponent(range)}`,
        { cache: "no-store", signal: controller.signal },
      );
      const payload = await response.json();
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error || "Could not load dashboard");
      }
      if (!controller.signal.aborted) setData(payload);
    } catch (loadError) {
      if (!controller.signal.aborted)
        setError(loadError?.message || "Could not load dashboard");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    const timer = setTimeout(loadDashboard, 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
    };
  }, [loadDashboard]);

  const totalActivity = useMemo(
    () =>
      (data?.traffic || []).reduce(
        (total, item) =>
          total + Number(item.interactions || 0) + Number(item.executions || 0),
        0,
      ),
    [data],
  );

  const viewActions = (
    <>
      {RANGE_OPTIONS.map((option) => (
        <Button
          key={option.id}
          size="sm"
          variant={range === option.id ? "default" : "outline"}
          onClick={() => setRange(option.id)}
        >
          {tUi(option.label)}
        </Button>
      ))}
      <Button variant="outline" onClick={loadDashboard} disabled={loading}>
        <IconRefresh className={`size-4 ${loading ? "animate-spin" : ""}`} />
        {tUi("Refresh")}
      </Button>
    </>
  );

  return (
    <AdminPageShell>
      <AdminPageHeader
        title={tUi("System Dashboard")}
        icon={IconShieldCheck}
        badges={
          data && (
            <Badge variant="secondary">
              {tUi("Updated ")}
              {formatTimestamp(data?.generatedAt, tUi)}
            </Badge>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2" ref={setActions} />
        }
      />
      <SystemSectionPage activeId="dashboard">
        <DashboardWorkspace
          scope="admin"
          title={tUi("System overview")}
          actions={actions}
          viewActions={viewActions}
        >
          {(cards) => (
            <div className="space-y-4">
              {error ? (
                <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                  <IconAlertTriangle className="mt-0.5 size-5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">
                      {tUi("Dashboard unavailable")}
                    </div>
                    <div className="mt-1 opacity-90">{error}</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={loadDashboard}>
                    {tUi("Retry")}
                  </Button>
                </div>
              ) : null}

              {loading && !data ? (
                <DashboardLoading />
              ) : data ? (
                <div className="grid min-w-0 gap-4 @2xl:grid-cols-2">
                  {cards.map((card) => (
                    <div
                      key={card.id}
                      className={
                        card.width === "full"
                          ? "col-span-full min-w-0"
                          : "min-w-0"
                      }
                    >
                      <SystemCard
                        {...card}
                        data={data}
                        totalActivity={totalActivity}
                      />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </DashboardWorkspace>
      </SystemSectionPage>
    </AdminPageShell>
  );
}

function SystemCard({ id, format, data, totalActivity }) {
  const tUi = useUiText();
  const item = INVENTORY_TILES.find((tile) => tile.key === id);
  if (item)
    return <InventoryTile item={item} inventory={data.inventory || {}} />;
  if (id === "database")
    return (
      <ServiceCard
        icon={IconDatabase}
        label={tUi("Primary database")}
        service={data.services?.database}
      />
    );
  if (id === "telnyx")
    return (
      <ServiceCard
        icon={IconCloud}
        label={tUi("Telnyx account")}
        service={data.services?.telnyx}
      />
    );
  if (id === "application")
    return (
      <ServiceCard
        icon={IconServer}
        label={tUi("Application API")}
        service={data.services?.application}
      />
    );
  if (id === "traffic") {
    const columns = format === "Columns";
    const Chart = columns ? BarChart : AreaChart;
    const Series = columns ? Bar : Area;
    return (
      <Card className="border bg-card shadow-sm">
        <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
          <div>
            <CardTitle>{tUi("Platform activity")}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {tUi(
                "Interactions, flow executions, and exceptions in the selected range.",
              )}
            </p>
          </div>
          <Badge variant="outline">
            {formatValue(totalActivity)}
            {tUi(" operations")}
          </Badge>
        </CardHeader>
        <CardContent>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <Chart
                data={data.traffic || []}
                margin={{ left: -20, right: 10, top: 8 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip content={<DashboardTooltip />} />
                <Series
                  type="monotone"
                  dataKey="interactions"
                  name={tUi("Interactions")}
                  stroke="#10b981"
                  fill="#10b981"
                  fillOpacity={columns ? 1 : 0.15}
                  strokeWidth={2}
                />
                <Series
                  type="monotone"
                  dataKey="executions"
                  name={tUi("Flow executions")}
                  stroke="#38bdf8"
                  fill={columns ? "#38bdf8" : "transparent"}
                  strokeWidth={2}
                />
                <Series
                  type="monotone"
                  dataKey="exceptions"
                  name={tUi("Exceptions")}
                  stroke="#f97316"
                  fill={columns ? "#f97316" : "transparent"}
                  strokeWidth={2}
                />
              </Chart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    );
  }
  if (id === "roles")
    return (
      <Card className="border bg-card shadow-sm">
        <CardHeader>
          <CardTitle>{tUi("Role distribution")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {tUi("Assigned roles across all user accounts.")}
          </p>
        </CardHeader>
        <CardContent>
          {format === "Table" ? (
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th>{tUi("Role")}</th>
                  <th className="text-right">{tUi("Users")}</th>
                </tr>
              </thead>
              <tbody>
                {(data.roleDistribution || []).map((row) => (
                  <tr key={row.role} className="border-t">
                    <td className="py-2">{row.role}</td>
                    <td className="text-right">{formatValue(row.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.roleDistribution || []}
                  layout="vertical"
                  margin={{ left: 12, right: 10 }}
                >
                  <CartesianGrid
                    horizontal={false}
                    stroke="var(--border)"
                    strokeDasharray="3 3"
                  />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="role"
                    width={78}
                    tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip content={<DashboardTooltip />} />
                  <Bar
                    dataKey="total"
                    name={tUi("Users")}
                    fill="#a78bfa"
                    radius={[0, 6, 6, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>
    );
  if (id === "events")
    return (
      <Card className="border bg-card shadow-sm">
        <CardHeader>
          <CardTitle>{tUi("Recent platform activity")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {tUi(
              "Latest authenticated user and queue events recorded by the contact center.",
            )}
          </p>
        </CardHeader>
        <CardContent>
          {data.recentActivity?.length ? (
            <div className="divide-y rounded-xl border">
              {data.recentActivity.map((event, index) => (
                <div
                  key={`${event.createdAt || "event"}-${index}`}
                  className="flex flex-col justify-between gap-2 px-4 py-3 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                    <div className="min-w-0">
                      <div className="font-medium">
                        {formatActivityType(event.type, tUi)}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {event.actor}
                        {event.value
                          ? tUi(" · {value0}", { value0: event.value })
                          : ""}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatTimestamp(event.createdAt, tUi)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
              {tUi("No recent platform activity is available.")}
            </div>
          )}
        </CardContent>
      </Card>
    );
  return null;
}
