"use client";

import { Children, isValidElement, useEffect, useMemo, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiText } from "@/components/i18n/use-ui-text";

import { sortSpeechOptions } from "@/lib/speech/catalog-order.mjs";

function optionText(child) {
  if (!isValidElement(child)) return String(child ?? "");
  return Children.toArray(child.props.children).map(optionText).join(" ");
}

function SearchOptions({children}) {
  const tUi = useUiText();
  const [query, setQuery] = useState("");
  const input = useRef(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus({preventScroll:true}));
    return () => cancelAnimationFrame(frame);
  }, []);
  const ordered = useMemo(() => sortSpeechOptions(Children.toArray(children).map(item => ({
    item, value: item.props?.value || "", label: optionText(item).trim(),
  })), tUi.locale), [children, tUi.locale]);
  const needle = query.trim().toLocaleLowerCase(tUi.locale);
  const matches = ordered.filter(({label, value}) => (label + " " + value).toLocaleLowerCase(tUi.locale).includes(needle));
  return <>
    <div className="sticky top-0 z-10 bg-popover p-1">
      <Input ref={input} aria-label={tUi("Type to filter…")} placeholder={tUi("Type to filter…")}
        value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const options = event.currentTarget.closest('[role="listbox"]')?.querySelectorAll('[role="option"]:not([data-disabled])');
            options?.[event.key === "ArrowDown" ? 0 : options.length - 1]?.focus();
          }
          if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
        }} />
    </div>
    {matches.length ? matches.map(option => option.item) : <div className="p-2 text-sm text-muted-foreground">{tUi("No results")}</div>}
  </>;
}

export function SpeechSelectContent({children, ...props}) {
  return <SelectContent {...props} onFocusCapture={event => {
    // Radix focuses the listbox when filtering removes the selected item.
    // Keep typing in the search field. Arrow keys can still focus an option.
    if (event.target === event.currentTarget && event.relatedTarget?.tagName === "INPUT"
      && event.currentTarget.contains(event.relatedTarget)) {
      event.relatedTarget.focus({preventScroll: true});
    }
  }}><SearchOptions>{children}</SearchOptions></SelectContent>;
}

export function SpeechCatalogSelect({id, label, value, options, onChange, disabled, loading, required}) {
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
    <Label htmlFor={id}>{label}{required && <span aria-hidden="true" className="text-red-500">*</span>}</Label>
    {loading ? <Skeleton className="h-9 w-full" /> :
      <Select value={value || ""} onValueChange={onChange} disabled={disabled || !options.length}>
        <SelectTrigger id={id} aria-required={required} title={options.find(option => option.value === value)?.label} className="w-full min-w-0 overflow-hidden *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate"><SelectValue placeholder={label}/></SelectTrigger>
        <SpeechSelectContent className="w-(--radix-select-trigger-width) max-w-[calc(100vw-1rem)]">{options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SpeechSelectContent>
      </Select>}
  </div>;
}
