"use client";

import { useRef, useState } from "react";
import { ArrowUpRight, BookOpen, ChevronsDownUp, ChevronsUpDown, ListChecks, Search, SearchX, X } from "lucide-react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { promptGroupPalettes } from "@/components/ui/prompt-group-rows";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

const normalize = (text) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l");

function TemplateList({ groups, icons, onChoose }) {
  const tUi = useUiText();
  const search = useRef(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => groups.slice(0, 1).map(group => group.id));
  const [searchExpanded, setSearchExpanded] = useState(null);
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const matches = groups.map((group, index) => ({
    ...group,
    color: promptGroupPalettes[index % promptGroupPalettes.length],
    prompts: group.prompts.filter(item => {
      const text = normalize([group.label, item.title, item.prompt].join(" "));
      return terms.every(term => text.includes(term));
    }),
  })).filter(group => group.prompts.length);
  const ids = matches.map(group => group.id);
  const open = terms.length ? searchExpanded ?? ids : expanded;
  const setOpen = terms.length ? setSearchExpanded : setExpanded;
  const allOpen = ids.every(id => open.includes(id));
  function filter(value) {
    setQuery(value);
    setSearchExpanded(null);
  }

  return (
    <>
      <div className="shrink-0 border-b px-5 pb-2">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            ref={search}
            value={query}
            aria-label={tUi("Search templates")}
            placeholder={tUi("Search templates")}
            className="rounded-xl bg-background px-10"
            onChange={event => filter(event.target.value)}
          />
          {query && (
            <Button
              type="button" variant="ghost" size="icon"
              className="absolute end-1 top-1 size-8"
              aria-label={tUi("Clear search")}
              onClick={() => { filter(""); search.current?.focus(); }}
            >
              <X />
            </Button>
          )}
        </div>
        <div className="mt-2 flex h-8 items-center justify-between">
          <span role="status" className="text-xs font-medium text-muted-foreground">
            {tUi("Prompt templates")} · {matches.reduce((sum, group) => sum + group.prompts.length, 0)}
          </span>
          {ids.length > 0 && (
            <Button type="button" size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setOpen(allOpen ? [] : ids)}>
              {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
              {allOpen ? tUi("Collapse") : tUi("Expand all")}
            </Button>
          )}
        </div>
      </div>
      <div key={query} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
        {!ids.length ? (
          <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
            <SearchX aria-hidden className="size-7" />
            {tUi("No results")}
          </div>
        ) : (
          <Accordion type="multiple" value={open} onValueChange={setOpen} className="space-y-3">
            {matches.map(group => {
              const Icon = icons[group.id] || ListChecks;
              return (
                <AccordionItem key={group.id} value={group.id} className="rounded-xl border bg-card shadow-xs last:border-b">
                  <AccordionTrigger className="items-center gap-3 rounded-xl px-3 py-3 hover:bg-muted/60 hover:no-underline">
                    <span className={group.color + " grid size-9 shrink-0 place-items-center rounded-lg"}>
                      <Icon aria-hidden className="size-5" />
                    </span>
                    <span className="flex-1 text-sm font-semibold">{group.label}</span>
                    <span className="rounded-md bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">{group.prompts.length}</span>
                  </AccordionTrigger>
                  <AccordionContent className="divide-y border-t pb-0">
                    {group.prompts.map(item => (
                      <SheetClose key={item.id} asChild>
                        <button
                          type="button"
                          className="group flex w-full items-start gap-3 px-4 py-3.5 text-start transition-colors last:rounded-b-xl hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                          onClick={() => onChoose(item.prompt)}
                        >
                          <span className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                            <span className="block font-semibold">{item.title}</span>
                            <span className="block text-[13px] leading-5 text-muted-foreground">{item.prompt}</span>
                          </span>
                          <ArrowUpRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                        </button>
                      </SheetClose>
                    ))}
                  </AccordionContent>
                </AccordionItem>
              );
            })}
          </Accordion>
        )}
      </div>
    </>
  );
}

export function PromptTemplateSheet({ title, groups, icons, onChoose, input }) {
  const tUi = useUiText();
  const chosen = useRef(false);
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" title={tUi("Prompt templates")} aria-label={tUi("Prompt templates")}>
          <BookOpen />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="w-full gap-0 sm:max-w-[560px]"
        onCloseAutoFocus={event => {
          if (chosen.current && input.current) {
            event.preventDefault();
            input.current.focus();
          }
          chosen.current = false;
        }}
      >
        <SheetHeader className="shrink-0 px-5 pe-12">
          <SheetTitle className="flex items-center gap-2 text-lg">
            <BookOpen aria-hidden className="size-5 shrink-0 text-emerald-700 dark:text-teal-300" />
            {tUi("Prompt templates")} · {title}
          </SheetTitle>
          <SheetDescription>{tUi("Choose a template and edit the prompt before sending.")}</SheetDescription>
        </SheetHeader>
        <TemplateList groups={groups} icons={icons} onChoose={text => {
          chosen.current = true;
          onChoose(text);
        }} />
      </SheetContent>
    </Sheet>
  );
}
