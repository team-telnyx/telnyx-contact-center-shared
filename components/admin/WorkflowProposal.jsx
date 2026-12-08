"use client";
import { useEffect, useState } from "react";
import {
  CircleCheck,
  TriangleAlert,
  GitBranch,
  ListChecks,
  SquarePen,
  Database,
  MessageCircle,
  SquareCheckBig,
  MessagesSquare,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { needsMapping } from "@/lib/agent-assist/workflow-draft.mjs";

function Mapping({ item, update }) {
  const tUi = useUiText();
  const [servers, setServers] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/mcp-servers", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        setServers(data.rows.filter((s) => s.enabled));
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  if (failed)
    return (
      <p role="alert" className="text-destructive">
        {tUi("Could not load MCP tools.")}
      </p>
    );
  if (!servers) return <Skeleton className="h-20 w-full" />;
  const b = item.mcp_binding || {};
  const tools = servers.flatMap((s) =>
    (s.tools || [])
      .filter(
        (t) =>
          t.enabled &&
          (!s.allowed_tools?.length || s.allowed_tools.includes(t.name)),
      )
      .map((t) => ({ ...t, server: s })),
  );
  const selected = tools.find(
    (t) => t.server.id === b.server_id && t.name === b.tool_name,
  );
  const schema = selected?.input_schema || {};
  const names = Object.keys(schema.properties || {}).filter(
    (k) => !schema.required?.length || schema.required.includes(k),
  );
  const out = item.lookup.output;
  const source = "{{slots." + item.slot_name + "}}";
  return (
    <div className="space-y-2 rounded-xl border p-3 text-xs" data-lookup>
      <strong className="flex gap-2">
        <Status bad={needsMapping(item)} />
        {tUi("MCP Tool Binding")}
      </strong>
      <p>{item.lookup.purpose}</p>
      <select
        aria-label={tUi("MCP tool")}
        className="w-full rounded-md border bg-background p-2"
        value={selected ? tools.indexOf(selected) : ""}
        onChange={(e) => {
          const tool = tools[e.target.value];
          if (!tool) return;
          const keys = tool.input_schema?.required?.length
            ? tool.input_schema.required
            : Object.keys(tool.input_schema?.properties || {});
          update({
            server_id: tool.server.id,
            tool_name: tool.name,
            trigger: "on_fill",
            arguments: keys.length === 1 ? { [keys[0]]: source } : {},
            outputs: {},
          });
        }}
      >
        <option value="" disabled>
          {tools.length
            ? tUi("Choose a lookup tool")
            : tUi("No MCP tools available")}
        </option>
        {tools.map((t, n) => (
          <option
            key={n}
            value={n}
            disabled={
              t.input_schema?.required?.length > 1 ||
              !Object.keys(t.input_schema?.properties || {}).length
            }
          >
            {t.server.name} · {t.name}
          </option>
        ))}
      </select>
      <p className="text-muted-foreground">
        {tUi(
          "Choose a read-only tool with one input. It will run when the slot is filled during a conversation.",
        )}
      </p>
      {selected && (
        <>
          <label className="block">
            {source} →
            <select
              className="w-full rounded-md border bg-background p-2"
              value={Object.keys(b.arguments || {})[0] || ""}
              onChange={(e) =>
                update({ ...b, arguments: { [e.target.value]: source } })
              }
            >
              <option value="" disabled>
                {tUi("Choose an argument")}
              </option>
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label className="block">
            {tUi("Response path")} → {out}
            <Input
              className="mt-1"
              placeholder="data.model"
              value={b.outputs?.[out] || ""}
              onChange={(e) =>
                update({ ...b, outputs: { [out]: e.target.value } })
              }
            />
          </label>
        </>
      )}
    </div>
  );
}
function Status({ bad }) {
  return bad ? (
    <TriangleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-300" />
  ) : (
    <CircleCheck className="size-4 shrink-0 text-emerald-600 dark:text-telnyx-green" />
  );
}
function Column({ title, icon: Icon, children, className = "" }) {
  return (
    <section
      className={
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm " +
        className
      }
    >
      <h3 className="flex h-14 shrink-0 items-center gap-2 border-b px-4 text-sm font-semibold">
        <Icon className="size-4" />
        <span className="truncate">{title}</span>
      </h3>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
    </section>
  );
}
function choice(active) {
  return (
    "flex w-full items-start gap-2 rounded-xl border px-2.5 py-3.5 text-left text-sm " +
    (active
      ? "border-emerald-500 bg-emerald-500/10"
      : "border-transparent hover:bg-muted")
  );
}
export default function WorkflowProposal({
  draft,
  selection,
  select,
  onChange,
  locked,
}) {
  const tUi = useUiText();
  const { s, k, tab } = selection;
  const stage = draft.stages[s],
    item = stage.items[k];
  const types = {
    action: [SquareCheckBig, tUi("Action")],
    slot: [Database, tUi("Data Slot")],
    question: [MessageCircle, tUi("Question")],
    topic: [MessagesSquare, tUi("Topic")],
  };
  const speaker = {
    agent: tUi("Agent"),
    customer: tUi("Customer"),
    either: tUi("Either"),
  };
  const kind = {
    text: tUi("Text"),
    select: tUi("Select (options)"),
    number: tUi("Number"),
    email: tUi("Email"),
    phone: tUi("Phone"),
    date: tUi("Date"),
    boolean: tUi("Yes/No"),
  };
  const detail = tab === "details";
  useEffect(() => {
    if (detail)
      document
        .querySelector("[data-lookup]")
        ?.scrollIntoView({ block: "nearest" });
  }, [k, s, detail]);
  const row = (name, value) =>
    value ? (
      <div>
        <dt className="mb-1.5 text-xs font-medium">{name}</dt>
        <dd className="rounded-lg border bg-muted/35 p-2 text-sm [overflow-wrap:anywhere]">
          {value}
        </dd>
      </div>
    ) : null;
  const chips = (arr) =>
    arr?.length ? (
      <div className="flex flex-wrap gap-1">
        {arr.map((v, n) => (
          <span className="rounded-md bg-muted px-2 py-1 text-xs" key={n}>
            {v}
          </span>
        ))}
      </div>
    ) : null;
  return (
    <div
      className="@container flex h-full min-w-0 flex-1 flex-col gap-2"
      data-workflow-preview
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <b>{draft.name}</b>
        <span className="rounded-md border border-emerald-500 px-2 py-0.5 text-xs">
          {locked ? tUi("Draft") : tUi("Preview changes")}
        </span>
        <span className="text-xs text-muted-foreground">{tUi("Inactive")}</span>
      </div>
      <Tabs
        className="@[820px]:hidden"
        value={tab}
        onValueChange={(tab) => select({ ...selection, tab })}
      >
        <TabsList>
          <TabsTrigger value="stages" className="@[520px]:hidden">
            {tUi("Stages")}
          </TabsTrigger>
          <TabsTrigger value="items">{tUi("Items")}</TabsTrigger>
          <TabsTrigger value="details" disabled={!item}>
            {tUi("Item Details")}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 @[520px]:grid-cols-[0.9fr_1.25fr] @[820px]:grid-cols-[0.9fr_1fr_1.3fr]">
        <Column
          title={tUi("Stages")}
          icon={GitBranch}
          className={tab === "stages" ? "" : "@max-[520px]:hidden"}
        >
          {draft.stages.map((a, j) => (
            <button
              key={j}
              className={choice(s === j)}
              onClick={() => select({ s: j, k: 0, tab: "items" })}
            >
              <span className="rounded-md bg-muted px-2 py-0.5 text-xs">
                {j + 1}
              </span>
              <span className="min-w-0 flex-1 break-words font-medium">
                {a.name}
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  {a.description}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {tUi("Items")} · {a.items.length}
                </span>
              </span>
              <Status bad={a.items.some(needsMapping)} />
            </button>
          ))}
        </Column>
        <Column
          title={stage.name}
          icon={ListChecks}
          className={
            detail
              ? "@max-[820px]:hidden"
              : tab === "stages"
                ? "@max-[520px]:hidden"
                : ""
          }
        >
          {!stage.items.length && (
            <p className="p-2 text-sm text-muted-foreground">
              {tUi("No items in this stage")}
            </p>
          )}
          {stage.items.map((i, n) => {
            const [Icon, label] = types[i.type];
            return (
              <button
                key={n}
                className={choice(n === k)}
                onClick={() => select({ s, k: n, tab: "details" })}
              >
                <span className="min-w-0 flex-1 break-words font-medium">
                  <span
                    className={
                      "mb-1 flex items-center gap-1 text-xs " +
                      (i.type === "slot"
                        ? "text-violet-600 dark:text-violet-300"
                        : "text-emerald-700 dark:text-telnyx-green")
                    }
                  >
                    <Icon className="size-3.5" />
                    {label}
                  </span>
                  {i.label}
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    {i.is_required ? tUi("Required") : tUi("Optional")} ·{" "}
                    {speaker[i.completion_trigger]}
                  </span>
                  <code className="text-xs font-normal text-muted-foreground">
                    {i.slot_name}
                  </code>
                </span>
                <Status bad={needsMapping(i)} />
              </button>
            );
          })}
        </Column>
        <Column
          title={tUi("Item Details")}
          icon={SquarePen}
          className={detail ? "" : "@max-[820px]:hidden"}
        >
          {item && (
            <dl className="space-y-3 p-2" key={s + "-" + k}>
              {item.lookup && !locked && (
                <Mapping
                  item={item}
                  update={(b) => {
                    const next = structuredClone(draft);
                    next.stages[s].items[k].mcp_binding = b;
                    onChange(next);
                  }}
                />
              )}
              {row(tUi("Type"), types[item.type][1])}
              {row(tUi("Label"), item.label)}
              {row(tUi("Description"), item.description)}
              <div className="grid grid-cols-2 gap-2">
                {row(
                  tUi("Required"),
                  item.is_required ? tUi("Yes") : tUi("No"),
                )}
                {row(
                  tUi("Completion Trigger"),
                  speaker[item.completion_trigger],
                )}
              </div>
              {item.slot_name && (
                <div className="grid grid-cols-2 gap-2">
                  {row(tUi("Slot Name"), item.slot_name)}
                  {row(tUi("Data Type"), kind[item.slot_type])}
                </div>
              )}
              {row(tUi("Options"), chips(item.slot_options))}
              {row(tUi("Validation"), item.slot_validation)}
              {row(tUi("Prompt Hints"), chips(item.hints))}
              {row(tUi("MCP Tool Binding"), item.mcp_binding?.tool_name)}
            </dl>
          )}
        </Column>
      </div>
    </div>
  );
}
