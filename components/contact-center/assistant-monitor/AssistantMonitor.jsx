"use client";

import { useEffect, useState } from "react";
import { Activity, Bot, Check, ChevronsUpDown, CircleAlert, Radio, RefreshCw, Search, Unplug } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { enabledHere, useAssistantCalls, useAssistantDirectory } from "./use-assistant-monitor";
import CallDetails, { duration, callerName } from "./CallDetails";
import AssistantCopilot from "./AssistantCopilot";
import styles from "./monitor.module.css";

const card = "min-w-0 min-h-0 flex flex-col overflow-hidden rounded-2xl border bg-card shadow-sm";
const ok = "text-emerald-700 dark:text-emerald-400";
const warn = "text-amber-700 dark:text-amber-400";
function Destination({ assistant }) {
  const tUi = useUiText();
  const ready = enabledHere(assistant);
  return (
    <Badge
      variant="secondary"
      className={cn(
        "gap-1.5 border-0 text-[11px]",
        ready
          ? "bg-emerald-500/10 " + ok
          : assistant.state === "remote" || assistant.state === "mismatch"
            ? "bg-amber-500/10 " + warn
            : "text-muted-foreground",
      )}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {ready
        ? tUi("This instance")
        : assistant.state === "remote"
          ? tUi("Other instance")
          : assistant.state === "mismatch"
            ? tUi("Secret mismatch")
            : assistant.state === "unavailable"
              ? tUi("Unverified")
              : tUi("Off")}
    </Badge>
  );
}
function Picker({ assistants, assistant, choose }) {
  const tUi = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={tUi("Select AI assistant")}
          data-testid="monitor-assistant-picker"
          className="flex w-full items-center gap-3 rounded-xl border p-2.5 text-left shadow-xs hover:bg-muted/50"
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300">
            <Bot className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold tracking-tight" title={assistant.name}>
              {assistant.name}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{tUi("AI Assistant")}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(400px,88vw)] p-0">
        <Command>
          <CommandInput placeholder={tUi("Search assistants…")} />
          <CommandList>
            <CommandEmpty>{tUi("No matching assistants")}</CommandEmpty>
            {assistants.map((a) => (
              <CommandItem
                key={a.id}
                value={a.id}
                keywords={[a.name]}
                onSelect={() => {
                  choose(a.id);
                  setOpen(false);
                }}
                className="gap-2 px-3 py-3"
              >
                <Check className={cn("size-4", a.id !== assistant.id && "invisible")} />
                <span className="min-w-0 flex-1 break-words">{a.name}</span>
                <Destination assistant={a} />
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function Message({ title, children, retry, Icon = Radio, error = false }) {
  const tUi = useUiText();
  return (
    <section
      role={error ? "alert" : "status"}
      className={cn(card, "items-center justify-center gap-3 overflow-auto p-6 text-center")}
    >
      <span className={cn("grid size-12 shrink-0 place-items-center rounded-xl bg-muted", error ? warn : ok)}>
        <Icon className="size-6" />
      </span>
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children && (
        <div className="max-w-lg space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
      )}
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          <RefreshCw />
          {tUi("Refresh")}
        </Button>
      )}
    </section>
  );
}
function MissingFeed({ assistant, retry }) {
  const tUi = useUiText();
  const remote = assistant.state === "remote";
  return (
    <Message
      Icon={Unplug}
      retry={retry}
      title={
        remote
          ? tUi("Monitoring is configured on another instance")
          : assistant.state === "mismatch"
            ? tUi("Authentication secret mismatch")
            : assistant.state === "unavailable"
              ? tUi("Unable to verify this receiver")
              : tUi("Live monitoring is off")
      }
    >
      <p>
        {remote
          ? tUi("This Contact Center does not receive the selected assistant’s events.")
          : tUi("Ask an administrator to check Conversation WebSocket under the assistant’s Integrations tab.")}
      </p>
      {assistant.currentUrl && (
        <div>
          <p>{tUi("Current destination")}</p>
          <code className="break-all text-xs">{assistant.currentUrl}</code>
        </div>
      )}
      {remote && assistant.targetUrl && (
        <div>
          <p>{tUi("This instance")}</p>
          <code className="break-all text-xs">{assistant.targetUrl}</code>
        </div>
      )}
    </Message>
  );
}
function Loading({ list = false }) {
  const tUi = useUiText();
  return (
    <div
      aria-busy="true"
      aria-label={tUi("Loading live calls")}
      className={cn(list ? "space-y-4 p-4" : card + " gap-5 p-5")}
    >
      <Skeleton className="h-12 w-2/3" />
      <Skeleton className="h-6 w-full" />
      {[0, 1, 2, 3].map((n) => (
        <Skeleton key={n} className={cn("h-16 rounded-xl", !list && "w-3/4", n % 2 === 0 && "ml-auto")} />
      ))}
    </div>
  );
}
function CallRow({ call, now, selected, onSelect }) {
  const tUi = useUiText();
  const stale = !call.connected;
  const reply = call.lastRole === "assistant" && call.lastMessageFinal === false;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-testid="assistant-call-row"
      className="w-full border-b px-4 py-3.5 text-left hover:bg-muted/50 aria-pressed:bg-emerald-500/[.06] aria-pressed:shadow-[inset_3px_0_0_var(--color-telnyx-green)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold tabular-nums">{callerName(call, tUi)}</span>
        <time className="shrink-0 text-xs tabular-nums text-muted-foreground">{duration(call.startedAt, now)}</time>
      </div>
      <div className="mt-1 truncate text-[13px] text-muted-foreground">
        {call.lastMessage || tUi("Waiting for speech…")}
      </div>
      <div
        className={cn(
          "mt-2 flex items-center gap-1.5 text-xs font-medium",
          stale || call.needsAttention ? warn : reply ? ok : "text-sky-700 dark:text-sky-400",
        )}
      >
        {call.needsAttention || stale ? <CircleAlert className="size-3.5" /> : <Activity className="size-3.5" />}
        {stale
          ? tUi("Reconnecting")
          : call.needsAttention
            ? tUi("Needs attention")
            : reply
              ? tUi("Assistant replying")
              : call.lastRole === "customer"
                ? tUi("Caller message")
                : tUi("Live")}
      </div>
    </button>
  );
}

function Workspace({ assistants, assistant, choose, refresh }) {
  const tUi = useUiText();
  const { can, canScreen } = useAuth();
  const [callId, select] = useState(null);
  const [search, filter] = useState("");
  const [copilot, showCopilot] = useState(true);
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const enabled = enabledHere(assistant);
  const { calls, detail, error, retry, loading } = useAssistantCalls(enabled ? assistant.id : null, callId);
  const rows = calls?.filter((c) =>
    [c.caller, c.lastMessage, c.conversationId].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const canAnalyze = can("copilot:use") && canScreen("supervisor.ai-copilot") && detail?.status !== "ended";
  const panel = enabled && !error && detail && canAnalyze && copilot;
  return (
    <div className={cn(styles.layout, panel && styles.withCopilot)}>
      <section className={cn(card, styles.list)}>
        <div className="shrink-0 space-y-4 border-b p-4">
          <Picker {...{ assistants, assistant, choose }} />
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h2 className="flex items-center gap-2 font-semibold tracking-tight">
              {tUi("Live calls")}{" "}
              {enabled && calls && (
                <Badge variant="secondary" className="tabular-nums">
                  {calls.length}
                </Badge>
              )}
            </h2>
            <Destination assistant={assistant} />
          </div>
          {enabled && (
            <label className="flex items-center gap-2 rounded-lg border bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
              <Search className="size-4 shrink-0" />
              <input
                type="search"
                aria-label={tUi("Search live calls")}
                className="min-w-0 flex-1 bg-transparent text-foreground outline-none"
                placeholder={tUi("Search number or message")}
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
            </label>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
          {enabled &&
            !error &&
            (!calls ? (
              <Loading list />
            ) : rows.length ? (
              rows.map((c) => (
                <CallRow
                  key={c.id}
                  call={c}
                  now={now}
                  selected={c.id === (detail?.id || callId)}
                  onSelect={() => {
                    if (c.id !== detail?.id) select(c.id);
                  }}
                />
              ))
            ) : (
              <p className="p-5 text-sm text-muted-foreground">
                {calls.length ? tUi("No matching calls.") : tUi("No active calls")}
              </p>
            ))}
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
          <Radio className={cn("size-4 shrink-0", enabled && calls && !error && ok)} />
          {!enabled
            ? tUi("No local feed")
            : error
              ? tUi("Disconnected")
              : calls
                ? tUi("Monitor connected")
                : tUi("Connecting…")}
          <Button
            className="ml-auto size-7"
            size="icon"
            variant="ghost"
            aria-label={tUi("Refresh assistants")}
            onClick={refresh}
          >
            <RefreshCw />
          </Button>
        </footer>
      </section>
      {!enabled ? (
        <MissingFeed assistant={assistant} retry={refresh} />
      ) : error ? (
        <Message
          error
          Icon={CircleAlert}
          retry={error === "disabled" || error === "access" ? refresh : retry}
          title={
            error === "reconnecting"
              ? tUi("Reconnecting to live calls…")
              : error === "disabled"
                ? tUi("Monitoring settings changed")
                : error === "access"
                  ? tUi("Access changed")
                  : tUi("Live calls unavailable")
          }
        />
      ) : !calls || loading ? (
        <Loading />
      ) : detail ? (
        <CallDetails key={detail.id} {...{ assistant, call: detail, now, canAnalyze, copilot, showCopilot }} />
      ) : callId ? (
        <Message title={tUi("Call no longer available")}>
          <Button variant="outline" size="sm" onClick={() => select(null)}>
            {tUi("Back to live calls")}
          </Button>
        </Message>
      ) : (
        <Message title={tUi("Waiting for calls")}>
          <p>{tUi("New phone calls handled by {value0} will appear here.", { value0: assistant.name })}</p>
        </Message>
      )}
      {panel && (
        <AssistantCopilot
          key={detail.id + ":" + (detail.events.findLast((e) => e.type === "conversation.item.deleted")?.id || "")}
          call={detail}
          close={() => showCopilot(false)}
        />
      )}
    </div>
  );
}
export default function AssistantMonitor() {
  const { assistants, error, refresh } = useAssistantDirectory();
  const [selected, choose] = useState(null);
  const tUi = useUiText();
  const assistant = assistants?.find((a) => a.id === selected) || assistants?.find(enabledHere) || assistants?.[0];
  return (
    <div className={styles.monitor} data-testid="assistant-monitor">
      {error ? (
        <Message
          error
          Icon={CircleAlert}
          retry={refresh}
          title={[401, 403].includes(error) ? tUi("Access denied") : tUi("Could not load AI assistants.")}
        />
      ) : !assistants ? (
        <div className={styles.layout}>
          <div className={card}>
            <Loading list />
          </div>
          <Loading />
        </div>
      ) : !assistant ? (
        <Message retry={refresh} title={tUi("No assistants available")} />
      ) : (
        <Workspace key={assistant.id} {...{ assistants, assistant, choose, refresh }} />
      )}
    </div>
  );
}
