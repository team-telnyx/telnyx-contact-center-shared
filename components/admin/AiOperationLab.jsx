"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import {
  FlaskConical,
  Info,
  LoaderCircle,
  MapPin,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Play,
  RotateCcw,
  Sun,
  Workflow,
  X,
} from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ContextPanel, InspectionPanel, LabMetrics } from "./AiOperationLabPanels";

const defaultSections = ["context", "results"];

async function jsonRequest(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "AI preview unavailable.");
  return data;
}

function post(action, body, signal) {
  return jsonRequest(`/api/admin/ai-operations/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal,
  });
}

export default function AiOperationLab(props) {
  const tUi = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="outline" className="w-full">
          <FlaskConical />
          {tUi("Full prompt & test lab")}
        </Button>
      </SheetTrigger>
      {open && <LabContent key={props.operation.id} {...props} />}
    </Sheet>
  );
}

function LabHeader({ operation, wide, setWide }) {
  const tUi = useUiText();
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-4 sm:px-[22px]">
      <div className="flex min-w-0 items-center gap-2 sm:gap-3.5">
        <span className="hidden size-10 shrink-0 items-center justify-center rounded-xl bg-telnyx-green/15 text-emerald-700 min-[400px]:flex sm:size-11 dark:text-telnyx-green">
          <FlaskConical className="size-6" />
        </span>
        <div className="min-w-0">
          <SheetTitle className="text-base leading-tight tracking-tight sm:text-[21px]">
            {tUi("Prompt & test lab")}
          </SheetTitle>
          <SheetDescription className="mt-1 flex items-center gap-1.5 text-xs">
            <Workflow className="size-3.5 shrink-0" />
            {operation.title}
          </SheetDescription>
        </div>
      </div>
      <div className="flex shrink-0 items-center text-muted-foreground sm:gap-1">
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="sm" aria-label={tUi("Where used")} className="px-2 text-[13px]">
              <MapPin />
              <span className="hidden sm:inline">{tUi("Where used")}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="max-h-[70dvh] w-80 max-w-[90vw] space-y-3 overflow-auto rounded-xl text-sm">
            <h3 className="font-semibold">{operation.title}</h3>
            {operation.usage?.screens.map((screen) => (
              <p key={screen}>{screen}</p>
            ))}
            <p className="border-t pt-3 text-xs leading-relaxed text-muted-foreground">{operation.usage?.context}</p>
            <p className="text-xs text-muted-foreground">
              {tUi("One-off override. Choosing a test model does not save a new default.")}
            </p>
          </PopoverContent>
        </Popover>
        <span className="mx-2 hidden h-4 border-s sm:inline" />
        <Button
          size="icon"
          variant="ghost"
          className="size-8"
          aria-label={dark ? tUi("Light mode") : tUi("Dark mode")}
          onClick={() => setTheme(dark ? "light" : "dark")}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="hidden size-8 min-[701px]:inline-flex"
          aria-label={wide ? tUi("Restore panel width") : tUi("Widen panel")}
          onClick={() => setWide(!wide)}
        >
          {wide ? <PanelRightClose /> : <PanelRightOpen />}
        </Button>
        <SheetClose asChild>
          <Button size="icon" variant="ghost" className="size-8" aria-label={tUi("Close")}>
            <X className="size-5!" />
          </Button>
        </SheetClose>
      </div>
    </header>
  );
}

function LabContent({ operation, config, copilot, models, catalogLoading, catalogError, canTest, defaultModel }) {
  const tUi = useUiText();
  const [wide, setWide] = useState(false);
  const [sections, setSections] = useState(defaultSections);
  const [showAll, setShowAll] = useState(false);
  const [tab, setTab] = useState("prompt");
  const [model, setModel] = useState("");
  const [sample, setSample] = useState(null);
  const [initialSample, setInitialSample] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [previewState, setPreviewState] = useState(null);
  const [result, setResult] = useState(null);
  const [runError, setRunError] = useState("");
  const [running, setRunning] = useState(false);
  const testController = useRef(null);
  const inspector = useRef(null);
  const inputKey = sample && JSON.stringify({ id: operation.id, config, model, sample, copilot });
  const fresh = !!inputKey && previewState?.key === inputKey;
  const preview = fresh ? previewState.data : null;
  const previewError = fresh && previewState.error;
  const stale = result && result.inputKey !== inputKey;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    jsonRequest(`/api/admin/ai-operations/preview?id=${encodeURIComponent(operation.id)}`, { signal })
      .then((data) => {
        if (signal.aborted) return;
        setSample(data.sample);
        setInitialSample(data.sample);
      })
      .catch((error) => {
        if (!signal.aborted) setLoadError(error.message);
      });
    return () => controller.abort();
  }, [operation.id, reload]);

  useEffect(() => {
    if (!inputKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    post("preview", inputKey, signal)
      .then((data) => {
        if (!signal.aborted) setPreviewState({ key: inputKey, data });
      })
      .catch((error) => {
        if (!signal.aborted) setPreviewState({ key: inputKey, error: error.message });
      });
    return () => controller.abort();
  }, [inputKey]);

  useEffect(() => () => testController.current?.abort(), []);

  function expand(section) {
    setSections((current) => (current.includes(section) ? current : [...current, section]));
  }

  const ready = canTest && preview?.request && !running && draft === null;
  async function run() {
    if (!ready || testController.current) return;
    const controller = new AbortController();
    testController.current = controller;
    setRunning(true);
    setRunError("");
    setResult(null);
    setTab("response");
    expand("results");
    requestAnimationFrame(() => inspector.current?.scrollIntoView({ block: "nearest" }));
    try {
      const data = await post("test", inputKey, controller.signal);
      if (!controller.signal.aborted) setResult({ ...data, sample, inputKey });
    } catch (error) {
      if (!controller.signal.aborted) setRunError(error.message);
    } finally {
      testController.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

  function reset() {
    setSample(initialSample);
    setDraft(null);
    setModel("");
    setRunError("");
    setSections(defaultSections);
    setShowAll(false);
  }

  function escape(event) {
    if (draft !== null) setDraft(null);
    else if (wide) setWide(false);
    else return;
    event.preventDefault();
  }

  return (
    <SheetContent
      showCloseButton={false}
      onEscapeKeyDown={escape}
      side="right"
      overlayClassName="bg-black/40 backdrop-blur-[2px]"
      className={cn(
        "h-dvh w-full gap-0 overflow-hidden shadow-2xl [--sheet:var(--background)]",
        wide ? "sm:max-w-[920px]" : "sm:max-w-[672px]",
      )}
    >
      <LabHeader {...{ operation, wide, setWide }} />
      {loadError ? (
        <div role="alert" className="m-auto space-y-3 p-6 text-center">
          <p>{loadError}</p>
          <Button
            onClick={() => {
              setLoadError("");
              setReload((x) => x + 1);
            }}
          >
            {tUi("Retry")}
          </Button>
        </div>
      ) : !sample ? (
        <div
          role="status"
          aria-label={tUi("Loading prompt examples")}
          className="flex flex-1 flex-col gap-3.5 px-3 py-[18px] sm:px-[22px]"
        >
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1, 2, 3].map((key) => (
              <Skeleton className="h-[68px] rounded-xl" key={key} />
            ))}
          </div>
          <div className="grid flex-1 grid-rows-2 gap-3.5">
            <Skeleton className="rounded-xl" />
            <Skeleton className="rounded-xl" />
          </div>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-3 pb-5 sm:px-[22px]">
            <LabMetrics
              {...{ model, models, catalogLoading, running, result, stale, runError }}
              selected={model || preview?.request?.model || copilot?.model || config.model || defaultModel}
              onChange={(value) => {
                setModel(value);
                setRunError("");
              }}
              className="mt-[18px]"
            />
            {(catalogError || previewError) && (
              <div role="alert" className="shrink-0 text-sm text-destructive">
                {previewError || catalogError}
              </div>
            )}
            <Accordion type="multiple" value={sections} onValueChange={setSections} className="space-y-3.5">
              <ContextPanel
                {...{ sample, draft, setDraft, running, showAll, setShowAll }}
                onEdit={(text) => {
                  expand("context");
                  setDraft(text);
                }}
                onApply={(value) => {
                  setSample(value);
                  setDraft(null);
                  setRunError("");
                }}
              />
              <InspectionPanel
                {...{ inspector, operation, preview, previewError, tab, setTab, result, stale, running, runError }}
                expanded={sections.includes("results")}
              />
            </Accordion>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-3 py-3 sm:px-[22px] sm:py-3.5">
            <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground sm:flex-1">
              <Info className="size-4 shrink-0" />
              {!canTest
                ? tUi(
                    "Testing requires System settings update permission. Prompt inspection is available in read-only mode.",
                  )
                : draft !== null
                  ? tUi("Apply or cancel your edits before testing.")
                  : tUi("Run test sends the context and draft to Telnyx. No settings or workflow changes are saved.")}
            </p>
            <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2 sm:gap-2.5">
              <Button
                variant="outline"
                className="h-9 rounded-lg px-3 text-xs sm:h-10 sm:px-4 sm:text-sm"
                disabled={running}
                onClick={reset}
              >
                <RotateCcw />
                {tUi("Reset example")}
              </Button>
              <Button
                disabled={!ready}
                className="h-9 rounded-lg bg-telnyx-green px-4 text-xs font-semibold text-black hover:bg-telnyx-green/85 sm:h-10 sm:min-w-32 sm:text-sm"
                onClick={run}
              >
                {running ? <LoaderCircle className="animate-spin" /> : <Play className="fill-current" />}
                {running ? tUi("Testing…") : tUi("Run test")}
              </Button>
            </div>
          </footer>
        </>
      )}
    </SheetContent>
  );
}
