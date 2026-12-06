"use client";

import { useId, useMemo, useState } from "react";
import { Check, Globe } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { languageOptionPresentation } from "@/lib/speech/language-presentation.mjs";
import { sortSpeechOptions } from "@/lib/speech/catalog-order.mjs";

function LanguageIcon({flag}) {
  return flag && flag !== "🌐" ? <span aria-hidden="true">{flag}</span> : <Globe aria-hidden="true" className="size-4" />;
}

export function SpeechLanguageSelect({ id, label, value, onChange, options, modes = [], disabled, placeholder, triggerClassName = "" }) {
  const tUi = useUiText();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listId = useId();
  const ordered = useMemo(() => sortSpeechOptions(options.map(option => languageOptionPresentation(option, tUi.locale)), tUi.locale), [options, tUi.locale]);
  const all = [...modes, ...ordered];
  const selected = all.find(option => option.value === value);
  const needle = query.trim().toLocaleLowerCase(tUi.locale);
  const matches = all.filter(option => (option.label + " " + option.value).toLocaleLowerCase(tUi.locale).includes(needle));
  function changeOpen(next) {
    setOpen(next);
    if (!next) setQuery("");
  }

  return <Popover open={open} onOpenChange={changeOpen}>
    <PopoverTrigger asChild>
      <Button id={id} type="button" variant="outline" role="combobox" aria-label={label}
        aria-controls={open ? listId : undefined} aria-expanded={open} disabled={disabled}
        className={`w-full min-w-0 justify-start overflow-hidden ${triggerClassName}`}>
        <LanguageIcon flag={selected?.flag} />
        <span className="truncate" lang={selected?.lang} dir={selected?.dir}>{selected?.triggerLabel || selected?.label || placeholder || value || tUi("Select language")}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} className="w-[max(300px,var(--radix-popover-trigger-width))] max-w-[calc(100vw-1rem)] overflow-hidden p-0">
      <Command shouldFilter={false} className="max-h-(--radix-popover-content-available-height)">
        <CommandInput aria-label={tUi("Search languages...")} placeholder={tUi("Search languages...")} value={query} onValueChange={setQuery} />
        <CommandList id={listId}>
          <CommandEmpty>{tUi("No language found.")}</CommandEmpty>
          <CommandGroup>
            {matches.map(option => <CommandItem key={option.value} value={option.value || "__empty_language__"}
              onSelect={() => { onChange(option.value); changeOpen(false); }}>
              <Check aria-hidden="true" className={option.value === value ? "size-4 text-telnyx-green" : "size-4 invisible"} />
              <LanguageIcon flag={option.flag} />
              <span lang={option.lang} dir={option.dir}>{option.label}</span>
            </CommandItem>)}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
