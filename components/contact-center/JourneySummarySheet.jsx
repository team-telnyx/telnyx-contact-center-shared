"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, CheckCheck, CircleHelp, ListChecks, MessagesSquare, Sparkles } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import AIModels from "@/components/assistants/AIModels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import { JOURNEY_SUMMARY_LIMIT } from "@/lib/contact-center/journey-summary-limits.mjs";

function ModelChoice({ value, onChange, disabled }) {
  const tUi = useUiText();
  const pickerId = useId();
  const [models, setModels] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/ai/models?capability=text-generation", { signal: controller.signal });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!Array.isArray(data.models)) throw Error();
        if (!controller.signal.aborted) setModels(data.models);
      } catch {
        if (!controller.signal.aborted) setModels(undefined);
      }
    }
    void load();
    return () => controller.abort();
  }, []);
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={pickerId}>{tUi("Model")}</Label>
      {value && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onChange("")}>{tUi("Use default")}</Button>}
    </div>
    {models === null ? <Skeleton className="h-10 w-full" aria-label={tUi("Loading models...")} /> : (
      <AIModels id={pickerId} value={value} onValueChange={onChange} models={models}
        placeholder="Workspace default" triggerClassName="border bg-background" disabled={disabled || !models?.length} />
    )}
    {models === undefined && <p role="status" className="text-xs text-muted-foreground">{tUi("Load failed")}</p>}
  </div>;
}

function SummaryContent({ url, contactName, items, channel, aiPartial, mayChooseModel, onSource, onRefresh }) {
  const tUi = useUiText();
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  const sources = items.slice(0, JOURNEY_SUMMARY_LIMIT);
  const date = (value, time = false) => new Date(value).toLocaleString(tUi.locale, { dateStyle: "medium", ...(time ? { timeStyle: "short" } : {}) });
  const range = new URL(url, "http://localhost").searchParams;
  // The Analytics upper bound is exclusive.
  const first = range.get("from") || items.at(-1)?.created_at;
  const last = range.has("to") ? new Date(Date.parse(range.get("to")) - 1) : items[0]?.created_at;
  const channels = [...new Set(items.map(i => i.channel))].map(c => tUi(channelDefinition(c).label));
  async function generate() {
    if (active.current || !sources.length) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    setSummary(null);
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ channel, locale: tUi.locale, expectedKeys: sources.map(i => i.key), ...(model ? { model } : {}) }) });
      if (!response.ok) { setError(response.status); return; }
      const result = await response.json();
      if (!controller.signal.aborted) setSummary(result);
    } catch {
      if (!controller.signal.aborted) setError(500);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }
  const sections = [
    ["overview", tUi("Communication overview"), MessagesSquare, "text-sky-500"],
    ["issues", tUi("Outstanding issues"), CircleHelp, "text-amber-500"],
    ["commitments", tUi("Explicit commitments"), CheckCheck, "text-emerald-500"],
    ["nextActions", tUi("Suggested next actions"), ListChecks, "text-violet-500"],
  ];
  return <>
    <SheetHeader className="gap-2 border-b px-6 py-5 pr-12">
      <SheetTitle className="flex items-center gap-2 text-xl"><Sparkles className="size-5 text-emerald-500" />{tUi("AI history summary")}</SheetTitle>
      <SheetDescription className="break-words text-base font-medium text-foreground">{contactName}</SheetDescription>
    </SheetHeader>
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
      <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
        {first && last && <p className="flex items-center gap-2"><CalendarDays className="size-4 shrink-0 text-sky-500" />{date(first)} – {date(last)}</p>}
        <p className="text-muted-foreground">{tUi("{value0} of {value1} interactions", { value0: sources.length, value1: items.length })}</p>
        <div className="flex flex-wrap gap-1.5">{channels.map(c => <span key={c} className="rounded-md bg-muted px-2 py-1 text-xs">{c}</span>)}</div>
        {aiPartial && <p className="text-xs text-muted-foreground">{tUi("AI history is incomplete.")}</p>}
      </div>
      {mayChooseModel && <ModelChoice value={model} disabled={busy} onChange={v => { setModel(v); setSummary(null); setError(null); }} />}
      {busy ? <div role="status" aria-busy="true" className="space-y-5">
        <span className="sr-only">{tUi("Generating summary…")}</span>
        {sections.map(([key]) => <div key={key} className="space-y-2"><Skeleton className="h-5 w-2/5" /><Skeleton className="h-12 w-full" /></div>)}
      </div> : error ? <div role="alert" className="space-y-2 text-sm">
        <p>{error === 409 ? tUi("History changed. Refresh and try again.") : error === 403 || error === 404 ? tUi("Customer journey unavailable") : error === 503 ? tUi("Check the AI model configuration in AI Copilot.") : error === 429 ? tUi("Too many requests. Try again shortly.") : tUi("Could not generate a cited summary. Please retry.")}</p>
        {error === 409 && <Button variant="outline" onClick={onRefresh}>{tUi("Refresh")}</Button>}
      </div> : summary ? <>
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{summary.model} · {date(summary.generatedAt, true)}</p>
          <p>{tUi("Latest interaction")} · {date(summary.sources[0].date, true)}</p>
          <p>{tUi("Based on available excerpts. Metadata-only interactions: {value0}.", { value0: summary.sources.filter(s => s.metadataOnly).length })}</p>
          {summary.partial && <p>{tUi("Some conversation history was unavailable.")}</p>}
        </div>
        {sections.map(([key, label, Icon, color]) => <section key={key} className="space-y-3 border-t pt-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Icon className={"size-4 " + color} />{label}</h3>
          {summary.sections[key].length ? <ul className="space-y-3">{summary.sections[key].map((claim, n) => <li key={n} className="space-y-1.5">
            <p className="text-sm leading-relaxed" dir="auto">{claim.text}</p>
            <div className="flex flex-wrap gap-1.5">{claim.sources.map(id => {
              const source = summary.sources[id - 1];
              return <button type="button" key={id} data-summary-source={source.key} onClick={() => onSource(source.key)}
                className="rounded-md border bg-card px-2 py-1 text-xs text-foreground hover:border-primary focus-visible:ring-2">
                <span className="font-semibold">#{id}</span> · {tUi(channelDefinition(source.channel).label)} · {date(source.date, true)}{source.metadataOnly && <> · {tUi("Metadata only")}</>}
              </button>;
            })}</div>
          </li>)}</ul> : <p className="text-sm text-muted-foreground">{tUi("None identified in the available history.")}</p>}
        </section>)}
      </> : <p className="text-sm text-muted-foreground">{items.length ? tUi("Generate a handover from the selected history. Each finding links to its interaction.") : tUi("No interactions found")}</p>}
    </div>
    <div className="flex justify-end border-t px-6 py-4">
      <Button disabled={busy || !items.length || error === 409} onClick={generate}><Sparkles className="size-4" />
        {busy ? tUi("Generating summary…") : summary ? tUi("Regenerate summary") : tUi("Generate summary")}
      </Button>
    </div>
  </>;
}

export default function JourneySummarySheet({ onSelect, ...props }) {
  const tUi = useUiText();
  const [open, setOpen] = useState(false);
  const selectedSource = useRef(null);
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger asChild><Button type="button" variant="outline" size="sm"><Sparkles aria-hidden="true" className="size-4 text-emerald-500" />{tUi("AI history summary")}</Button></SheetTrigger>
    <SheetContent side="right" className="w-full gap-0 sm:max-w-xl" onCloseAutoFocus={event => {
      if (selectedSource.current) {
        event.preventDefault();
        onSelect(selectedSource.current);
        selectedSource.current = null;
      }
    }}>
      {open && <SummaryContent {...props} onSource={key => { selectedSource.current = key; setOpen(false); }} />}
    </SheetContent>
  </Sheet>;
}
