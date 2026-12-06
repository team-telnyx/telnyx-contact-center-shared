"use client";

import { memo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Braces,
  Check,
  CheckCircle2,
  ChevronsDown,
  ChevronsUp,
  FileText,
  FlaskConical,
  Layers3,
  LockKeyhole,
  Pencil,
  ShieldCheck,
  SquareTerminal,
  Target,
  Timer,
} from "lucide-react";
import AIModels, { ProviderIcon } from "@/components/assistants/AIModels";
import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { useUiText } from "@/components/i18n/use-ui-text";
import { AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { displayContent, promptSection, workflowExtractions } from "@/lib/ai-operations/lab-display.mjs";
import { cn } from "@/lib/utils";
import styles from "./AiOperationLab.module.css";

const tile =
  "flex min-w-0 items-center gap-2 rounded-xl border bg-card p-2.5 text-start sm:gap-3 sm:px-3.5 sm:py-2.5 sm:min-h-[68px]";
const glyph = "flex size-8 shrink-0 items-center justify-center rounded-[10px] sm:size-9 [&_svg]:size-5";
const caption = "block wrap-anywhere text-xs font-medium text-muted-foreground";
const pane = cn(styles.section, "min-w-0 overflow-clip rounded-xl border bg-card last:border-b");
const bar =
  "sticky top-0 z-20 flex min-h-12 items-center gap-1 bg-card ps-3 pe-2 sm:ps-4 sm:pe-3 [&>h3]:min-w-0 [&>h3]:flex-1";
const trigger = "min-h-12 items-center gap-2 py-2 font-semibold tracking-tight hover:no-underline [&>svg]:translate-y-0";
const previewLines = 7;
const status =
  "flex min-h-9 shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground sm:px-4 [&_svg]:size-3.5 [&_svg]:shrink-0";
const positive = "text-emerald-700 dark:text-telnyx-green";
const warning = "text-amber-800 dark:text-amber-300";

function Metric({ icon: Icon, color, label, running, children }) {
  return (
    <div className={tile}>
      <span className={cn(glyph, color)}>
        <Icon />
      </span>
      <div className="min-w-0">
        <span className={caption}>{label}</span>
        {running ? (
          <Skeleton className="mt-1 h-6 w-16" />
        ) : (
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-base font-semibold tracking-tight tabular-nums wrap-anywhere sm:text-lg">
            {children}
          </div>
        )}
      </div>
    </div>
  );
}

export function LabMetrics({
  model,
  selected,
  models,
  catalogLoading,
  onChange,
  running,
  result,
  stale,
  runError,
  className,
}) {
  const tUi = useUiText();
  const [provider, ...path] = (selected || "").split("/");
  const catalogName = models?.find((item) => item.id === selected)?.name;
  const name = catalogName && catalogName !== selected ? catalogName : path.join("/") || provider;
  const { inputTokens, outputTokens } = result?.usage || {};
  const format = (value) => (value == null ? "—" : value.toLocaleString(tUi.locale));
  const review = result && !result.validation.valid;
  const check = runError
    ? tUi("Failed")
    : stale
      ? tUi("Previous test")
      : !result
        ? tUi("Not run")
        : review
          ? tUi("Review required")
          : tUi("Passed");
  const modelTile = (
    <>
      <span className={cn(glyph, "bg-zinc-900 text-white")}>
        <ProviderIcon provider={provider} size={22} className="size-5 sm:size-[22px]" />
      </span>
      <span className="min-w-0 flex-1" title={selected}>
        <span className={caption}>{tUi("Test model")}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold tracking-tight sm:text-[17px]">
            {name || tUi("Select a model")}
          </span>
          {selected && (
            <span className="hidden shrink-0 rounded-md border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground sm:inline">
              {model ? tUi("Test only") : tUi("Default")}
            </span>
          )}
        </span>
      </span>
    </>
  );
  return (
    <div className={cn("grid shrink-0 grid-cols-2 gap-2 sm:gap-2.5", className)}>
      {catalogLoading ? (
        <Skeleton className="min-h-16 rounded-xl" />
      ) : (
        <AIModels
          value={selected || ""}
          models={models}
          disabled={running || !models?.length}
          triggerValue={modelTile}
          placeholder={modelTile}
          onValueChange={onChange}
          triggerClassName={cn(
            tile,
            "border-solid text-foreground data-[size=default]:h-auto *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1 *:data-[slot=select-value]:gap-2 sm:*:data-[slot=select-value]:gap-3",
          )}
          contentClassName="max-w-[94vw] min-w-[min(310px,94vw)] rounded-xl [&_img]:rounded [&_img]:bg-zinc-900 [&_img]:p-0.5"
        />
      )}
      <Metric
        running={running}
        label={tUi("Structural checks")}
        icon={review || runError ? AlertTriangle : ShieldCheck}
        color={
          review || runError || stale
            ? cn("bg-amber-500/10", warning)
            : result
              ? cn("bg-telnyx-green/15", positive)
              : "bg-muted text-muted-foreground"
        }
      >
        {check}
      </Metric>
      <Metric running={running} label={tUi("Latency")} icon={Timer} color="bg-blue-500/10 text-blue-600 dark:text-blue-400">
        {result ? (
          <span>
            {format(result.elapsedMs)} <small className="text-sm font-medium">{tUi("ms")}</small>
          </span>
        ) : (
          "—"
        )}
      </Metric>
      <Metric
        running={running}
        label={tUi("Total tokens")}
        icon={Layers3}
        color="bg-violet-500/10 text-violet-600 dark:text-violet-400"
      >
        {inputTokens != null && outputTokens != null ? format(inputTokens + outputTokens) : "—"}
        {result && (
          <span className="flex flex-wrap gap-x-2 text-xs font-normal tracking-normal text-muted-foreground">
            <span className="flex items-center gap-0.5">
              <ArrowUpRight className="size-3.5" />
              {tUi("{value0} in", { value0: format(inputTokens) })}
            </span>
            <span className="flex items-center gap-0.5">
              <ArrowDownLeft className="size-3.5" />
              {tUi("{value0} out", { value0: format(outputTokens) })}
            </span>
          </span>
        )}
      </Metric>
    </div>
  );
}

function Copy({ text }) {
  const tUi = useUiText();
  const [failed, setFailed] = useState(false);
  if (!text) return null;
  return (
    <>
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          {tUi("Copy failed")}
        </span>
      )}
      <CodeBlockCopyButton
        code={text}
        type="button"
        aria-label={tUi("Copy")}
        title={tUi("Copy")}
        onCopy={() => setFailed(false)}
        onError={() => setFailed(true)}
        className="size-8 border-0 bg-transparent shadow-none"
      />
    </>
  );
}

const JsonViewer = memo(function JsonViewer({ text, label }) {
  return (
    <CodeBlock
      language="json"
      code={text}
      showLineNumbers
      fontSize="12.5px"
      maxHeight="none"
      dir="ltr"
      tabIndex={0}
      aria-label={label}
      className={cn(styles.viewer, "overflow-visible rounded-none border-0 bg-muted/30")}
    />
  );
});

export function ContextPanel({ sample, draft, setDraft, onEdit, onApply, running, showAll, setShowAll }) {
  const tUi = useUiText();
  const context = useRef(null);
  const editing = draft !== null;
  const text = draft ?? JSON.stringify(sample, null, 2);
  const lines = text.split("\n");
  let parsed, error;
  if (editing) {
    try {
      parsed = JSON.parse(text);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") error = tUi("Expected a JSON object.");
    } catch {
      error = tUi("Sample data must be valid JSON.");
    }
  }
  return (
    <AccordionItem value="context" ref={context} className={pane}>
      <div className={bar}>
        <AccordionTrigger className={cn(trigger, "after:absolute after:inset-0 [&>svg]:absolute [&>svg]:end-4")}>
          <span className="flex min-w-0 flex-wrap items-center gap-2.5 wrap-anywhere">
            <span className="flex items-center gap-2">
              <Braces className="size-[18px] shrink-0 text-muted-foreground" />
              {editing ? tUi("Edit context") : tUi("Example context")}
            </span>
            {!error && (
              <span
                className={cn(
                  "hidden items-center gap-1 rounded-md bg-telnyx-green/15 px-1.5 py-0.5 text-[11px] font-medium tracking-normal sm:flex",
                  positive,
                )}
              >
                <CheckCircle2 className="size-3" />
                {tUi("Valid JSON")}
              </span>
            )}
          </span>
        </AccordionTrigger>
        <div className="relative me-7 flex shrink-0 items-center text-muted-foreground">
          {editing ? (
            <>
              <Button size="sm" variant="ghost" className="px-2 text-xs" onClick={() => setDraft(null)}>
                {tUi("Cancel")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="h-8 gap-1 px-2 text-xs"
                disabled={!!error}
                onClick={() => onApply(parsed)}
              >
                <Check />
                {tUi("Apply")}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="gap-1.5 px-2 text-[13px]"
                disabled={running}
                onClick={() => onEdit(text)}
              >
                <Pencil className="size-3.5!" />
                {tUi("Edit")}
              </Button>
              <span className="mx-1 h-4 border-s" />
              <Copy text={text} />
            </>
          )}
        </div>
      </div>
      <AccordionContent className="border-t pb-0">
        {editing ? (
          <>
            <Textarea
              id="ai-lab-sample"
              dir="ltr"
              aria-label={tUi("Example context · JSON")}
              autoFocus
              aria-invalid={!!error}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              maxLength={40000}
              className="h-[min(40dvh,320px)] field-sizing-fixed resize-y rounded-none border-0 bg-muted/20 p-4 font-mono text-[13px] leading-relaxed shadow-none focus-visible:ring-inset md:text-[13px]"
            />
            {error && (
              <div role="alert" className={cn(status, "text-destructive")}>
                {error}
              </div>
            )}
          </>
        ) : (
          <>
            <JsonViewer
              text={showAll ? text : lines.slice(0, previewLines).join("\n")}
              label={tUi("Example context · JSON")}
            />
            {lines.length > previewLines && (
              <Button
                variant="ghost"
                className="h-8 w-full gap-1 rounded-none border-t text-xs text-muted-foreground"
                aria-expanded={showAll}
                onClick={() => {
                  if (showAll) context.current?.scrollIntoView({ block: "start" });
                  setShowAll(!showAll);
                }}
              >
                {showAll ? <ChevronsUp className="size-3.5!" /> : <ChevronsDown className="size-3.5!" />}
                {showAll ? tUi("Show fewer lines") : tUi("Show all {value0} lines", { value0: lines.length })}
              </Button>
            )}
          </>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}

function Extractions({ fields }) {
  const tUi = useUiText();
  if (!fields.length) return null;
  return (
    <div className="divide-y border-t">
      {fields.map(({ label, value, confidence }, index) => (
        <div key={index} className="flex items-center justify-between gap-3 px-4 py-3">
          <span className={cn(glyph, positive, "bg-telnyx-green/15")}>
            <Target />
          </span>
          <div className="min-w-0 flex-1 wrap-anywhere">
            <div className="text-xs text-muted-foreground">{label}</div>
            <strong className="font-semibold">{value}</strong>
          </div>
          {confidence !== null && (
            <div className="w-36 max-w-[45%]">
              <div className="flex flex-wrap justify-between gap-1 text-xs">
                <span className="text-muted-foreground">{tUi("Confidence")}</span>
                <b>{confidence}%</b>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-telnyx-green" style={{ width: confidence + "%" }} />
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// Only format headings and standalone JSON examples. Keep untrusted prompt text
// literal, including markup, URLs, placeholders and incomplete JSON templates.
function Instructions({ text }) {
  const tUi = useUiText();
  return (
    <div tabIndex={0} className="bg-muted/20 p-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere sm:p-5">
      {text.split(/(^## [^\n]+|^\{\n[\s\S]*?^\}$)/gm).map((part, i) => {
        if (part.startsWith("## "))
          return (
            <strong key={i} className="text-base font-semibold">
              {part.slice(3)}
            </strong>
          );
        if (part.startsWith("{")) {
          const content = displayContent(part);
          if (content.json)
            return (
              <div key={i} className="my-2 overflow-hidden rounded-lg border">
                <JsonViewer text={content.text} label={tUi("JSON example")} />
              </div>
            );
        }
        return part.split(/(\*\*[^*\n]+\*\*)/g).map((piece, j) =>
          j % 2 ? (
            <strong key={j} className="font-semibold">
              {piece.slice(2, -2)}
            </strong>
          ) : (
            piece
          ),
        );
      })}
    </div>
  );
}

function PromptPanel({ preview, section, setSection }) {
  const tUi = useUiText();
  const { text, json } = displayContent(promptSection(preview, section));
  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-muted-foreground">
        <select
          aria-label={tUi("Prompt section")}
          className="h-8 min-w-0 rounded-md border bg-card px-2 text-[13px] text-foreground"
          value={section}
          onChange={(e) => setSection(e.target.value)}
        >
          <option value="effective">{tUi("Current draft")}</option>
          <option value="baseline">{tUi("Built-in instructions")}</option>
          <option value="messages">{tUi("User messages & dynamic context")}</option>
          <option value="parameters">{tUi("Request parameters & schemas")}</option>
        </select>
        <Copy key={section} text={text} />
      </div>
      {json ? (
        <JsonViewer key={section} text={text} label={tUi("Prompt section")} />
      ) : (
        <Instructions key={section} text={text} />
      )}
      <div className={cn(status, "justify-start")}>
        <LockKeyhole />
        {preview.note || tUi("Read-only instructions")}
      </div>
    </>
  );
}

export function InspectionPanel({
  inspector,
  operation,
  preview,
  previewError,
  tab,
  setTab,
  result,
  stale,
  running,
  runError,
  expanded,
}) {
  const tUi = useUiText();
  const heading = useRef(null);
  const [section, setSection] = useState("effective");
  const fields = operation.id === "workflow-analysis" ? workflowExtractions(result) : [];
  const request = result?.request || preview?.request;
  const response = result && displayContent(result.validation.parsed ?? result.output);
  const requestText = tab === "request" && request ? JSON.stringify(request, null, 2) : "";
  const tabs = [
    ["response", ArrowDownLeft, tUi("Response")],
    ["request", ArrowUpRight, tUi("Request")],
    ["prompt", FileText, tUi("Full prompt")],
  ];
  const content = "flex min-h-0 flex-col data-[state=inactive]:hidden";
  const pending = previewError ? (
    <div className="m-auto p-4 text-sm text-muted-foreground">{tUi("Check the example context and model.")}</div>
  ) : (
    <Skeleton className="m-3 h-36" />
  );
  return (
    <AccordionItem value="results" ref={inspector} className={pane}>
      <div ref={heading} className={bar}>
        <AccordionTrigger className={cn(trigger, "h-12")}>
          <span className="flex shrink-0 items-center gap-2">
            <SquareTerminal className="size-[18px] text-muted-foreground" />
            {tUi("Test results")}
          </span>
          {result && (
            <span
              className="ms-auto flex min-w-0 items-center gap-1.5 text-xs font-normal tracking-normal text-muted-foreground"
              title={result.validation.label}
            >
              {stale ? (
                tUi("Previous test")
              ) : !expanded && fields.length ? (
                <span className="truncate">
                  {fields[0].value}
                  {fields[0].confidence !== null && " · " + fields[0].confidence + "%"}
                </span>
              ) : (
                <>
                  <span className="hidden sm:inline">{tUi("Finish reason")}</span>
                  <code className="truncate rounded border bg-muted/50 px-1.5 py-0.5 text-[11px]">
                    {result.finishReason || tUi("unknown")}
                  </code>
                </>
              )}
            </span>
          )}
        </AccordionTrigger>
      </div>
      <AccordionContent className="border-t pb-0">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value);
            const panel = inspector.current;
            if (heading.current.getBoundingClientRect().top > panel.getBoundingClientRect().top + 1) {
              panel.scrollIntoView({ block: "start" });
            }
          }}
          className="gap-0"
        >
          <div className="sticky top-12 z-10 flex min-h-[42px] items-center justify-between gap-1 border-b bg-card ps-3 pe-2 sm:ps-4 sm:pe-3">
            <TabsList
              aria-label={tUi("AI test result")}
              className="h-auto w-auto min-w-0 shrink self-stretch items-stretch gap-3 overflow-y-hidden border-0 sm:gap-6"
            >
              {tabs.map(([id, Icon, label]) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className="mb-0 min-h-0 gap-1.5 border-b-2 pt-0.5 pb-0 text-xs sm:text-[13px]"
                >
                  <Icon className="hidden size-3.5 min-[390px]:block" />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="flex shrink-0 items-center text-muted-foreground">
              <Copy key={tab} text={tab === "response" ? response?.text : requestText} />
            </div>
          </div>
          {stale && tab !== "prompt" && (
            <div role="status" className={cn("border-b bg-amber-500/5 px-4 py-2 text-xs wrap-anywhere", warning)}>
              {tUi("Inputs changed. This result belongs to the previous test.")} {result.model}
            </div>
          )}
          <TabsContent className={content} value="response">
            {running ? (
              <Skeleton role="status" aria-label={tUi("Testing…")} className="m-3 h-36" />
            ) : runError ? (
              <p role="alert" className="m-auto p-5 text-sm text-destructive">
                {runError}
              </p>
            ) : !result ? (
              <div className="m-auto flex flex-col items-center gap-3 p-5 text-sm text-muted-foreground">
                <FlaskConical />
                {tUi("No test has been run yet.")}
              </div>
            ) : (
              <>
                {!result.validation.valid && (
                  <div role="alert" className={cn("border-b bg-amber-500/5 px-4 py-2 text-sm", warning)}>
                    {result.validation.issues.map((issue) => (
                      <p key={issue}>{issue}</p>
                    ))}
                  </div>
                )}
                {response.json ? (
                  <JsonViewer text={response.text} label={tUi("Response")} />
                ) : (
                  <div tabIndex={0} className="bg-muted/20 p-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                    {response.text || tUi("(No response text)")}
                  </div>
                )}
                <Extractions fields={fields} />
              </>
            )}
          </TabsContent>
          <TabsContent className={content} value="request">
            {request ? (
              <>
                <JsonViewer text={requestText} label={tUi("Request")} />
                <div className={status}>
                  <span>{result ? tUi("Exact request used by this test") : tUi("Current draft")}</span>
                  <span className="min-w-0 truncate" title={request.model}>
                    {request.model}
                  </span>
                </div>
              </>
            ) : (
              pending
            )}
          </TabsContent>
          <TabsContent className={content} value="prompt">
            {preview ? <PromptPanel {...{ preview, section, setSection }} /> : pending}
          </TabsContent>
        </Tabs>
      </AccordionContent>
    </AccordionItem>
  );
}
