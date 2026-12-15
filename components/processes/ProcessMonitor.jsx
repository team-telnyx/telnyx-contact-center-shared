"use client";
import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/components/auth-provider";
import {
  IconActivity,
  IconClock,
  IconUsers,
  IconAlertTriangle,
} from "@tabler/icons-react";
import { SupervisorActions } from "@/components/contact-center/SupervisorPageLayout";
import { Choice } from "./ProcessFieldControls";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  quickCallHistoryDateRange,
  toIsoDateTime,
} from "@/lib/contact-center/call-history-date-range.mjs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiText } from "@/components/i18n/use-ui-text";
import { processFetch } from "./AgentProcessWork";

const stateLabels = {
  running: "Running",
  waiting_external: "Waiting for external result",
  waiting_human: "Waiting for an agent",
  incident: "Needs intervention",
  completed: "Completed",
  cancelled: "Cancelled",
  ready: "Ready",
  working: "Processing",
  sending: "Sending request",
  awaiting: "Awaiting response",
  human: "Form pending",
};
function Deadline({ clock, observedAt }) {
  const tUi = useUiText();
  if (!clock) return <span>—</span>;
  if (clock.paused_at)
    return (
      <span>
        {tUi("Paused")} · {Math.ceil(Number(clock.remaining_target_ms) / 60000)}{" "}
        {tUi("min remaining")}
      </span>
    );
  const end = clock.ended_at ? Date.parse(clock.ended_at) : observedAt,
    due = Date.parse(clock.due_at);
  const risk = end >= Date.parse(clock.warning_at),
    late = end > due;
  const minutes = Math.ceil(Math.abs(due - end) / 60000);
  const label = clock.ended_at
    ? late
      ? "Completed late"
      : "Met"
    : late
      ? "Breached"
      : risk
        ? "At risk"
        : "On track";
  return (
    <div className="whitespace-nowrap">
      <strong
        className={
          late
            ? "text-red-600"
            : risk && !clock.ended_at
              ? "text-amber-600"
              : "text-emerald-600"
        }
      >
        {tUi(label)}
      </strong>
      <div>{new Date(due).toLocaleString()}</div>
      {!clock.ended_at && (
        <small>
          {minutes} {tUi(late ? "min overdue" : "min remaining")}
        </small>
      )}
    </div>
  );
}
const states = [
  "running",
  "waiting_human",
  "waiting_external",
  "incident",
  "completed",
  "cancelled",
];
const allDates = { range: "all", from: "", to: "" };
const filterLabels = {
  process: "Process",
  state: "Process state",
  status: "Business status",
  stage: "Stage",
  queue: "Queue",
  assignee: "Assignee",
  sla: "SLA",
};
const stateColors = {
  incident: "border-red-500/30 text-red-600 dark:text-red-400",
  completed: "border-emerald-500/30 text-emerald-700 dark:text-emerald-300",
  waiting_external: "border-violet-500/30 text-violet-700 dark:text-violet-300",
  waiting_human: "border-amber-500/30 text-amber-700 dark:text-amber-300",
  running: "border-sky-500/30 text-sky-700 dark:text-sky-300",
};
export function ProcessMonitor({ MetricCard }) {
  const [page, setPage] = useState(1),
    [queueId, setQueueId] = useState("");
  const tUi = useUiText(),
    { can } = useAuth(),
    [snapshot, setSnapshot] = useState(null),
    [error, setError] = useState(""),
    [filter, setFilter] = useState(""),
    [search, setSearch] = useState(""),
    [filters, setFilters] = useState({}),
    [dates, setDates] = useState(allDates),
    [selected, setSelected] = useState(""),
    [history, setHistory] = useState(null),
    [reason, setReason] = useState(""),
    [priority, setPriority] = useState("1"),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(filter.trim());
      setPage(1);
      setSelected("");
    }, 250);
    return () => clearTimeout(timer);
  }, [filter]);
  function changeFilters(next) {
    setFilters(next);
    setPage(1);
    setSelected("");
  }
  function changeDates(next) {
    setDates(next);
    setPage(1);
    setSelected("");
  }
  const query = new URLSearchParams({
    ...filters,
    page: String(page),
    q: search,
    from: toIsoDateTime(dates.from) || "",
    to: toIsoDateTime(dates.to) || "",
  }).toString();
  const invalidDates = dates.from && dates.to && dates.from >= dates.to;
  const data = snapshot?.query === query ? snapshot : null;
  const refresh = useCallback(
    async (signal) => {
      const next = await processFetch(
        "/api/processes/monitor?" + query,
        null,
        {},
        signal,
      );
      if (!signal?.aborted) {
        setSnapshot({ ...next, query, observedAt: Date.now() });
        setError("");
      }
    },
    [query],
  );
  useEffect(() => {
    if (invalidDates) return;
    const controller = new AbortController();
    const tick = () =>
      refresh(controller.signal).catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    let timer;
    const poll = async () => {
      await tick();
      if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
    };
    poll();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [refresh, invalidDates]);
  useEffect(() => {
    if (!selected) return;
    const ac = new AbortController();
    processFetch("/api/processes/monitor/" + selected, null, {}, ac.signal)
      .then(setHistory)
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [selected]);
  const stage = data?.instances.find((row) => row.step_id === selected);
  const queuedTask =
    stage?.stage_state === "human" &&
    stage.work_state === "queued" &&
    !stage.assignee;
  const canMove = queuedTask && can("process_instances:reassign");
  const canPrioritize = queuedTask && can("process_instances:reprioritize");
  const actions =
    stage && !stage.ended_at && !stage.stage_ended_at
      ? [
          [
            "notify",
            "Notify owner or queue",
            (stage.assignee || stage.queue_id) &&
              can("process_instances:notify"),
          ],
          [
            "retry",
            "Retry reconciled incident",
            stage.stage_state === "incident" && can("process_instances:retry"),
          ],
          [
            "cancel",
            "Cancel process",
            !stage.work_state &&
              !["working", "sending"].includes(stage.stage_state) &&
              can("process_instances:cancel"),
          ],
          ["priority", "Set task priority", canPrioritize],
          ["reassign", "Move to queue", canMove],
        ].filter(([, , available]) => available)
      : [];
  async function act(action) {
    setBusy(true);
    setError("");
    try {
      await processFetch("/api/processes/monitor/" + selected, {
        action,
        reason,
        priority,
        queueId,
        expectedState: stage.stage_state,
      });
      await refresh();
      setHistory(await processFetch("/api/processes/monitor/" + selected));
      setReason("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const choices = {
    ...snapshot?.choices,
    state: states.map((value) => ({ value, label: tUi(stateLabels[value]) })),
    sla: [
      ["risk", "At risk"],
      ["breach", "Breached"],
      ["paused", "Paused"],
    ].map(([value, label]) => ({ value, label: tUi(label) })),
  };
  const metrics = data && [
    [
      IconActivity,
      tUi("Total processes"),
      data.total,
      tUi("{value0} completed", { value0: data.counts.completed || 0 }),
      "slate",
      data.counts.completed || 0,
    ],
    [
      IconUsers,
      tUi("Waiting for an agent"),
      data.counts.waiting_human || 0,
      tUi("Human form stages"),
      "sky",
    ],
    [
      IconClock,
      tUi("Waiting for external result"),
      data.counts.waiting_external || 0,
      tUi("External processing"),
      "violet",
    ],
    [
      IconAlertTriangle,
      tUi("Needs intervention"),
      data.counts.incident || 0,
      tUi("Process incidents"),
      "amber",
    ],
  ];
  return (
    <section
      aria-label={tUi("Processes")}
      className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto"
    >
      <div className="grid shrink-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics
          ? metrics.map(([Icon, label, value, detail, tone, share = value]) => (
              <MetricCard
                key={label}
                icon={Icon}
                label={label}
                value={value}
                detail={detail}
                progress={
                  data.total ? Math.round((share * 100) / data.total) : 0
                }
                tone={tone}
                chip={tUi("Filtered")}
              />
            ))
          : !error &&
            !invalidDates &&
            Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-40" />
            ))}
      </div>
      <div className="flex flex-none flex-col rounded-xl border bg-card shadow-sm xl:min-h-[33rem] xl:flex-1 xl:overflow-hidden">
        <div className="shrink-0 space-y-3 border-b p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{tUi("Processes")}</h2>
            <SupervisorActions>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !filter &&
                  !Object.values(filters).some(Boolean) &&
                  dates.range === "all"
                }
                onClick={() => {
                  setFilter("");
                  setSearch("");
                  changeFilters({});
                  changeDates(allDates);
                }}
              >
                {tUi("Reset filters")}
              </Button>
            </SupervisorActions>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Object.entries(filterLabels).map(([key, title]) => (
              <div key={key} className="min-w-0 space-y-1">
                <Label htmlFor={"process-filter-" + key}>{tUi(title)}</Label>
                <Choice
                  id={"process-filter-" + key}
                  options={choices[key] || []}
                  value={filters[key] || ""}
                  placeholder={tUi("All")}
                  onValueChange={(v) => changeFilters({ ...filters, [key]: v })}
                />
              </div>
            ))}
            <div className="space-y-1">
              <Label htmlFor="process-started-range">
                {tUi("Start date range")}
              </Label>
              <Choice
                id="process-started-range"
                clearable={false}
                value={dates.range}
                options={[
                  ["all", "All time"],
                  ["1d", "Today"],
                  ["7d", "Last 7 days"],
                  ["30d", "Last 30 days"],
                  ["custom", "Custom range"],
                ].map(([value, label]) => ({ value, label: tUi(label) }))}
                onValueChange={(range) =>
                  changeDates(
                    range === "all"
                      ? allDates
                      : range === "custom"
                        ? { ...dates, range }
                        : quickCallHistoryDateRange(parseInt(range, 10)),
                  )
                }
              />
            </div>
            {dates.range === "custom" &&
              [
                ["from", "From"],
                ["to", "To"],
              ].map(([key, title]) => (
                <div key={key} className="space-y-1">
                  <Label htmlFor={"process-" + key}>{tUi(title)}</Label>
                  <Input
                    id={"process-" + key}
                    type="datetime-local"
                    value={dates[key]}
                    onChange={(e) =>
                      changeDates({ ...dates, [key]: e.target.value })
                    }
                  />
                </div>
              ))}
            <Input
              className="sm:col-span-2"
              aria-label={tUi("Filter processes")}
              placeholder={tUi("Search by case ID or name")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        </div>
        {invalidDates && (
          <p className="p-3 text-sm text-destructive" role="alert">
            {tUi("The end must be after the start.")}
          </p>
        )}
        {error && (
          <p className="p-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        {data?.alerts?.length > 0 && (
          <div
            className="max-h-20 shrink-0 overflow-y-auto border-b px-4 py-2 text-sm"
            role="status"
          >
            {data.alerts.map((a) => (
              <p key={a.id}>
                <span
                  className={
                    a.kind === "breach"
                      ? "text-destructive"
                      : "text-amber-700 dark:text-amber-300"
                  }
                >
                  {tUi(a.kind === "breach" ? "SLA breached" : "SLA at risk")}
                </span>{" "}
                · {a.instance_id}
              </p>
            ))}
          </div>
        )}
        {!data && !error && !invalidDates && <Skeleton className="h-40" />}
        {data && (
          <div className="max-h-[65vh] min-h-44 overflow-auto xl:max-h-none xl:flex-1">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
                <tr>
                  {[
                    "Process",
                    "Stage",
                    "Queue / assignee",
                    "Process SLA",
                    "Stage SLA",
                  ].map((v) => (
                    <th className="p-2" key={v}>
                      {tUi(v)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.instances.map((row) => (
                  <tr
                    key={row.id}
                    className="border-t align-top hover:bg-muted/40"
                  >
                    <td className="p-2">
                      <button
                        className="text-left font-medium hover:underline"
                        onClick={() => {
                          if (selected === row.step_id) return;
                          setHistory(null);
                          setReason("");
                          setQueueId("");
                          setPriority("1");
                          setSelected(row.step_id);
                        }}
                      >
                        {row.name}
                      </button>
                      <div>
                        v{row.version} ·{" "}
                        <Badge
                          variant="outline"
                          className={stateColors[row.state]}
                        >
                          {tUi(stateLabels[row.state] || row.state)}
                        </Badge>
                      </div>
                      <small>{row.id}</small>
                    </td>
                    <td className="p-2">
                      {row.stage}
                      <div>{row.business_status}</div>
                      <small>
                        {tUi(stateLabels[row.stage_state] || row.stage_state)}
                      </small>
                    </td>
                    <td className="p-2">
                      {row.queue_name || "—"}
                      <div className="text-xs text-muted-foreground">
                        {row.assignee_name}
                      </div>
                    </td>
                    <td className="p-2">
                      <Deadline
                        clock={row.case_sla}
                        observedAt={data.observedAt}
                      />
                    </td>
                    <td className="p-2">
                      <Deadline
                        clock={row.stage_sla}
                        observedAt={data.observedAt}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.instances.length && (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {tUi("No process instances")}
              </p>
            )}
          </div>
        )}
        {data && (page > 1 || data.hasMore) && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={page <= 1}
              onClick={() => {
                setSelected("");
                setPage(page - 1);
              }}
            >
              {tUi("Previous")}
            </Button>
            <Button
              variant="outline"
              disabled={!data.hasMore}
              onClick={() => {
                setSelected("");
                setPage(page + 1);
              }}
            >
              {tUi("Next")}
            </Button>
          </div>
        )}
        {selected && (
          <aside className="max-h-[45%] space-y-2 overflow-auto border-t pt-2">
            <Button variant="ghost" onClick={() => setSelected("")}>
              {tUi("Close history")}
            </Button>
            {stage?.error && <p>{stage.error}</p>}
            {!history && !error && <Skeleton className="h-14" />}
            {history?.events.map((e) => (
              <div key={e.id} className="text-sm">
                {new Date(e.occurred_at).toLocaleString()} · {e.kind} ·{" "}
                {e.node_id} · {e.reason}
                {e.usage && (
                  <span>
                    {" "}
                    {e.usage.model} · {e.usage.latencyMs} ms ·{" "}
                    {tUi("Input tokens")} {e.usage.promptTokens} ·{" "}
                    {tUi("Output tokens")} {e.usage.completionTokens}
                  </span>
                )}
              </div>
            ))}
            {actions.length > 0 && (
              <>
                <Input
                  aria-label={tUi("Intervention reason")}
                  placeholder={tUi("Intervention reason")}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  {actions.map(([a, label]) => (
                    <Button
                      key={a}
                      variant="outline"
                      disabled={
                        busy || !reason.trim() || (a === "reassign" && !queueId)
                      }
                      onClick={() => act(a)}
                    >
                      {tUi(label)}
                    </Button>
                  ))}
                  {canMove && (
                    <div className="w-52">
                      <Choice
                        label={tUi("Destination queue")}
                        placeholder={tUi("Destination queue")}
                        value={queueId}
                        options={data.destinations.filter(
                          (q) => q.value !== stage.queue_id,
                        )}
                        onValueChange={setQueueId}
                      />
                    </div>
                  )}{" "}
                  {canPrioritize && (
                    <Input
                      className="w-20"
                      aria-label={tUi("Priority")}
                      type="number"
                      min={0}
                      max={100}
                      value={priority}
                      onChange={(e) => setPriority(e.target.value)}
                    />
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
