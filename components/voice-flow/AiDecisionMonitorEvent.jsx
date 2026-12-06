"use client";

import { IconChevronDown, IconRobot } from "@tabler/icons-react";
import { Tool, ToolContent } from "@/components/ai-elements/tool";
import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { Badge } from "@/components/ui/badge";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import { useUiText } from "@/components/i18n/use-ui-text";

function percentage(value, locale) {
  return Number.isFinite(value) && value >= 0 && value <= 1
    ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(value)
    : null;
}

export default function AiDecisionMonitorEvent({ event }) {
  const tUi = useUiText();
  const details = event.payload?.details || {};
  const response = details.model_response;
  const answers = details.status === "ok" ? response?.payload?.answers : null;
  const queueScore = percentage(answers?.queue?.probabilities?.[answers?.queue?.choice], tUi.locale);
  const queueConfidence = percentage(answers?.queue?.confidence, tUi.locale);
  const priorityConfidence = percentage(answers?.priority?.confidence, tUi.locale);
  const skills = Object.entries(details.required_skills || {});
  const fallback = details.status === "fallback";
  const success = details.status === "ok";
  const routingResult = Object.fromEntries(Object.entries(details).filter(([key]) => key !== "model_response"));
  const timestamp = new Date(event.timestamp);
  const hasPayload = response && Object.hasOwn(response, "payload");

  return <Tool defaultOpen={false}>
    <CollapsibleTrigger className="group flex w-full flex-col items-start gap-2 p-3 text-left hover:bg-muted/50">
      <span className="flex w-full items-center gap-2">
        <IconRobot className="size-4 shrink-0 text-violet-500" />
        <span className="min-w-0 flex-1 break-words text-sm font-medium">{event.payload?.node_label || "AI Decision"}</span>
        <Badge variant={success ? "default" : fallback ? "outline" : "destructive"}>{success ? tUi("Success") : fallback ? tUi("Fallback") : tUi("Failed")}</Badge>
        <IconChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
      </span>
      <span className="w-full space-y-1 text-xs leading-relaxed">
        <span className="block break-words"><span className="font-semibold">{tUi("Queue")}:</span> {details.queue_name || "—"}
          {queueScore && <span className="text-muted-foreground"> · {tUi("Match score")}: {queueScore}</span>}
          {queueConfidence && <span className="text-muted-foreground"> · {tUi("Confidence")}: {queueConfidence}</span>}
        </span>
        <span className="block break-words"><span className="font-semibold">{tUi("Skills")}:</span> {skills.length ? skills.map(([name, level], index) => {
          const question = Object.entries(response?.skill_questions || {}).find(([, skill]) => skill.name === name)?.[0];
          const score = percentage(answers?.[question]?.noul, tUi.locale);
          return <span key={name}>{index > 0 ? "; " : ""}{name} ({tUi("Level")} {level}{score ? ` · ${tUi("Yes-score")}: ${score}` : ""})</span>;
        }) : tUi("None")}</span>
        <span className="block"><span className="font-semibold">{tUi("Priority")}:</span> {details.call_priority ?? "—"}/5
          {priorityConfidence && <span className="text-muted-foreground"> · {tUi("Confidence")}: {priorityConfidence}</span>}
        </span>
        {fallback && details.reason && <span className="block text-muted-foreground">{tUi("Fallback reason")}: {details.reason}</span>}
      </span>
      {event.timestamp && <time dateTime={Number.isNaN(timestamp.getTime()) ? undefined : timestamp.toISOString()} className="text-[10px] text-muted-foreground">{Number.isNaN(timestamp.getTime()) ? event.timestamp : timestamp.toLocaleString(tUi.locale, { fractionalSecondDigits: 3, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}</time>}
    </CollapsibleTrigger>
    <ToolContent>
      <div className="space-y-3 border-t p-3 text-sm">
        <div className="space-y-1">
          <h3 className="text-xs font-semibold uppercase text-muted-foreground">{tUi("Model response payload")}{response?.http_status != null && ` · HTTP ${response.http_status}`}</h3>
          {hasPayload ? <CodeBlock code={typeof response.payload === "string" ? response.payload : JSON.stringify(response.payload, null, 2)} language="json" maxHeight={360}><CodeBlockCopyButton aria-label={tUi("Copy model response payload")} /></CodeBlock> : <p className="text-xs text-muted-foreground">{tUi("No model response was recorded for this event.")}</p>}
        </div>
        <p className="text-xs text-muted-foreground">{tUi("Model scores describe relative preference, not measured routing accuracy.")}</p>
        <div className="space-y-1">
          <h3 className="text-xs font-semibold uppercase text-muted-foreground">{tUi("Routing result")}</h3>
          <CodeBlock code={JSON.stringify(routingResult, null, 2)} language="json" maxHeight={240}><CodeBlockCopyButton aria-label={tUi("Copy routing result")} /></CodeBlock>
        </div>
        {response && <div className="space-y-1">
          <h3 className="text-xs font-semibold uppercase text-muted-foreground">{tUi("Question mapping")}</h3>
          <CodeBlock code={JSON.stringify({ queue_options: response.queue_options, skill_questions: response.skill_questions }, null, 2)} language="json" maxHeight={240}><CodeBlockCopyButton aria-label={tUi("Copy question mapping")} /></CodeBlock>
        </div>}
      </div>
    </ToolContent>
  </Tool>;
}
