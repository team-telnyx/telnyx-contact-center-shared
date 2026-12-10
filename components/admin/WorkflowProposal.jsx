"use client";
import { useEffect, useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import {
  IconGitBranch,
  IconCheck,
  IconEdit,
  IconChevronRight,
} from "@tabler/icons-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import WorkflowItemFields, { WorkflowRowText } from "./WorkflowItemFields";
import { itemFields } from "./workflow-item-fields.mjs";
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
function Column({
  title,
  icon: Icon,
  children,
  className = "",
  details = false,
}) {
  return (
    <Card
      className={"flex min-h-0 min-w-0 flex-col overflow-hidden " + className}
    >
      <CardHeader className="flex h-14 shrink-0 justify-center border-b px-4 py-3">
        <CardTitle className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Icon className="size-4 shrink-0" />
          <span className="line-clamp-2 break-words" title={title}>
            {title}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent
        className={
          "min-h-0 flex-1 overflow-y-auto " +
          (details ? "p-0" : "space-y-1 p-2")
        }
      >
        {children}
      </CardContent>
    </Card>
  );
}

function PreviewRow({ active, title, subtitle, bad, onClick }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={
        "flex w-full min-w-0 items-center gap-2 rounded-md p-2 text-left transition-colors " +
        (active
          ? "border border-telnyx-green bg-telnyx-green/10"
          : "hover:bg-muted")
      }
    >
      <Status bad={bad} />
      <WorkflowRowText title={title} subtitle={subtitle} />
      <IconChevronRight
        className={
          "size-4 shrink-0 " +
          (active ? "text-telnyx-green" : "text-muted-foreground")
        }
      />
    </button>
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
  const detail = tab === "details";
  useEffect(() => {
    if (detail)
      document
        .querySelector("[data-lookup]")
        ?.scrollIntoView({ block: "nearest" });
  }, [k, s, detail]);
  return (
    <div
      className="@container flex h-full min-w-0 flex-1 flex-col gap-2"
      data-workflow-preview
    >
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
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 @[520px]:grid-cols-2 @[820px]:grid-cols-3">
        <Column
          title={tUi("Stages")}
          icon={IconGitBranch}
          className={tab === "stages" ? "" : "@max-[520px]:hidden"}
        >
          {draft.stages.map((a, j) => (
            <PreviewRow
              key={j}
              active={s === j}
              title={a.name}
              subtitle={String(a.items.length) + tUi(" items")}
              bad={a.items.some(needsMapping)}
              onClick={() => select({ s: j, k: 0, tab: "items" })}
            />
          ))}
        </Column>
        <Column
          title={tUi('Items in "{value0}"', { value0: stage.name })}
          icon={IconCheck}
          className={
            detail
              ? "@max-[820px]:hidden"
              : tab === "stages"
                ? "@max-[520px]:hidden"
                : ""
          }
        >
          {!stage.items.length && (
            <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {tUi("No items in this stage")}
            </p>
          )}
          {stage.items.map((i, n) => (
            <PreviewRow
              key={n}
              active={n === k}
              title={i.label}
              subtitle={i.description}
              bad={needsMapping(i)}
              onClick={() => select({ s, k: n, tab: "details" })}
            />
          ))}
        </Column>
        <Column
          title={tUi("Item Details")}
          details
          icon={IconEdit}
          className={detail ? "" : "@max-[820px]:hidden"}
          key={s + "-" + k}
        >
          {item && (
            <>
              {item.lookup && !locked && (
                <div className="p-4 pb-0">
                  <Mapping
                    item={item}
                    update={(b) => {
                      const next = structuredClone(draft);
                      next.stages[s].items[k].mcp_binding = b;
                      onChange(next);
                    }}
                  />
                </div>
              )}
              <WorkflowItemFields form={itemFields(item)} itemId={item.id}>
                {item.mcp_binding?.tool_name && (
                  <p className="break-words text-sm">
                    {tUi("MCP Tool Binding")} · {item.mcp_binding.tool_name}
                  </p>
                )}
              </WorkflowItemFields>
            </>
          )}
        </Column>
      </div>
    </div>
  );
}
