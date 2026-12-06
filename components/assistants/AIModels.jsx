"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { Cpu, Info, Search } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const PROVIDER_ICONS = {
  openai: "openai",
  nvidia: "nvidia",
  poolside: "poolside",
  "fixie-ai": "fixie-ai",
  anthropic: "anthropic",
  "meta-llama": "meta-llama",
  qwen: "qwen",
  moonshotai: "moonshotai",
  mistral: "mistral",
  mistralai: "mistralai",
  google: "google",
  groq: "groq",
  xai: "xai-org",
  "xai-org": "xai-org",
  deepseek: "deepseek-ai",
  "deepseek-ai": "deepseek-ai",
  minimaxai: "minimaxai",
  "zai-org": "zai-org",
};

export function ProviderIcon({ provider, size, className }) {
  const slug = PROVIDER_ICONS[String(provider).toLowerCase()];
  return typeof slug === "string"
    ? <Image alt="" src={`/brands/${slug}.svg`} width={size} height={size} className={className} />
    : <Cpu aria-hidden="true" width={size} height={size} className={className} />;
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
}

function ModelDetails({ model, provider, modelName }) {
  const tUi = useUiText();
  const raw = model.raw;
  if (!raw) return null;
  return <HoverCard openDelay={150} closeDelay={100}><HoverCardTrigger asChild><span className="inline-flex cursor-default items-center gap-1 rounded px-1 py-0.5 text-[10px] text-muted-foreground/70 hover:text-foreground" onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}><Info className="size-3" />{tUi("Details")}</span></HoverCardTrigger><HoverCardContent side="right" align="start" sideOffset={8} collisionPadding={16} className="z-[110] w-80 max-w-[calc(100vw-2rem)]"><div className="mb-2 flex min-w-0 items-center gap-2"><ProviderIcon provider={provider} size={24} className="size-6 shrink-0" /><div className="min-w-0 break-words text-xs font-medium lowercase">{modelName}</div></div><div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] gap-y-2 text-xs"><span className="text-muted-foreground">{tUi("Provider")}</span><span className="break-words font-medium">{provider}</span><span className="text-muted-foreground">{tUi("Org")}</span><span className="break-words font-medium">{raw.organization || "-"}</span><span className="text-muted-foreground">{tUi("Task")}</span><span className="break-words font-medium">{raw.task || "-"}</span><span className="text-muted-foreground">{tUi("Context")}</span><span className="break-words font-medium">{raw.context_length || "-"}</span><span className="text-muted-foreground">{tUi("Parameters")}</span><span className="break-words font-medium">{raw.parameters_str || raw.parameters || "-"}</span><span className="text-muted-foreground">{tUi("Tier")}</span><span className="break-words font-medium">{raw.tier || "-"}</span><span className="text-muted-foreground">{tUi("Languages")}</span><span className="break-words font-medium">{Array.isArray(raw.languages) && raw.languages.length ? raw.languages.join(", ") : "-"}</span><span className="text-muted-foreground">{tUi("License")}</span><span className="break-words font-medium">{raw.license || "-"}</span><span className="text-muted-foreground">{tUi("Owned by")}</span><span className="break-words font-medium">{raw.owned_by || "-"}</span><span className="text-muted-foreground">{tUi("Created")}</span><span className="break-words font-medium">{formatDate(raw.created)}</span><span className="text-muted-foreground">{tUi("Fine tunable")}</span><span className="break-words font-medium">{String(raw.is_fine_tunable ?? "-")}</span><span className="text-muted-foreground">{tUi("For assistants")}</span><span className="break-words font-medium">{String(raw.recommended_for_assistants ?? "-")}</span></div></HoverCardContent></HoverCard>;
}

export default function AIModels({ id, value, onValueChange, models, placeholder = "Select a model", searchable = true, disabled = false, triggerValue, triggerClassName, contentClassName, emptyMessage = "No recommended assistant models found." }) {
  const tUi = useUiText();
  const [query, setQuery] = useState("");
  const inputRef = useRef(null);
  const filtered = useMemo(() => { const list = Array.isArray(models) ? models : []; const needle = query.trim().toLowerCase(); return needle ? list.filter((model) => String(model.id).toLowerCase().includes(needle) || String(model.name).toLowerCase().includes(needle)) : list; }, [models, query]);
  const groups = useMemo(() => { const map = new Map(); for (const model of filtered) { const provider = String(model.id || "").split("/")[0].toUpperCase(); if (!map.has(provider)) map.set(provider, []); map.get(provider).push(model); } return [...map.entries()]; }, [filtered]);
  useEffect(() => { if (!searchable || !inputRef.current) return; const timeout = window.setTimeout(() => inputRef.current?.focus(), 0); return () => window.clearTimeout(timeout); }, [query, searchable]);
  return <Select value={value} onValueChange={onValueChange} disabled={disabled}><SelectTrigger id={id} className={cn("w-full border-none bg-transparent font-medium text-muted-foreground shadow-none transition-colors hover:bg-accent hover:text-foreground", triggerClassName)}><SelectValue placeholder={tUi(placeholder)}>{triggerValue ?? (value && !(models || []).some(model => model.id === value) ? value : undefined)}</SelectValue></SelectTrigger><SelectContent side="top" className={contentClassName} onCloseAutoFocus={(event) => event.preventDefault()}>{searchable ? <div className="sticky top-0 z-10 border-b bg-popover p-2"><div className="flex h-8 items-center gap-2 rounded-md border px-2"><Search className="size-3.5 shrink-0 text-muted-foreground" /><input ref={inputRef} type="text" placeholder={tUi("Search models...")} className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus onKeyDown={(event) => event.stopPropagation()} /></div></div> : null}<div className="max-h-[50vh] overflow-y-auto">{groups.map(([provider, items], groupIndex) => <Fragment key={provider}>{groupIndex > 0 ? <SelectSeparator /> : null}<SelectGroup data-model-provider={provider}><SelectLabel className="text-xs font-bold uppercase text-muted-foreground"><span className="inline-flex items-center gap-2"><ProviderIcon provider={provider} size={20} className="size-5 shrink-0" />{provider}</span></SelectLabel>{items.map((model) => { const [providerName, name = providerName] = String(model.id).split("/"); return <SelectItem key={model.id} data-model-id={model.id} value={model.id} textValue={model.id} className="py-2 pl-3 pr-8"><div className="flex w-full items-center justify-between gap-3 pr-1"><span className="text-[12px] lowercase text-foreground/90">{name.toLowerCase()}</span><ModelDetails model={model} provider={providerName} modelName={name.toLowerCase()} /></div></SelectItem>; })}</SelectGroup></Fragment>)}{!groups.length ? <div className="p-6 text-center text-xs text-muted-foreground">{tUi(emptyMessage)}</div> : null}</div></SelectContent></Select>;
}
