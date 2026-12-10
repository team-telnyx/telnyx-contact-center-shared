'use client';

import { useState } from 'react';
import { ListChecks } from 'lucide-react';
import { useUiText } from '@/components/i18n/use-ui-text';

export const promptGroupPalettes = [
  'bg-teal-100 text-teal-950 dark:bg-teal-950 dark:text-teal-200',
  'bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-200',
  'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200',
  'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200',
  'bg-rose-100 text-rose-950 dark:bg-rose-950 dark:text-rose-200',
  'bg-lime-100 text-lime-950 dark:bg-lime-950 dark:text-lime-200',
];

export function PromptGroupRows({ groups, icons, onChoose }) {
  const tUi = useUiText();
  const [selected, setSelected] = useState(null);
  const group = groups.find((entry) => entry.id === selected) || groups[0];
  if (!group) return null;
  const Icon = icons[group.sourceKey || group.id] || ListChecks;
  return (
    <div className="min-w-0 shrink-0 space-y-1">
      <div
        role="group"
        aria-label={tUi('Prompt groups')}
        className="flex scroll-px-1 items-center gap-2 overflow-x-auto overflow-y-hidden px-1 pt-1 pb-3 [scrollbar-width:thin]"
      >
        {groups.map((entry, index) => {
          const GroupIcon = icons[entry.sourceKey || entry.id] || ListChecks;
          return (
            <button
              key={entry.id}
              type="button"
              aria-pressed={group.id === entry.id}
              className={promptGroupPalettes[index % promptGroupPalettes.length] + " inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-transparent px-3.5 text-xs font-semibold hover:border-current aria-pressed:ring-2 aria-pressed:ring-current focus-visible:outline-2 focus-visible:outline-offset-2"}
              onClick={(event) => {
                event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                setSelected(entry.id);
              }}
            >
              <GroupIcon aria-hidden="true" className="size-4 shrink-0" />{entry.label}
            </button>
          );
        })}
      </div>
      <div key={group.id} className="flex gap-2 overflow-x-auto overflow-y-hidden px-1 pt-1 pb-3 [scrollbar-width:thin]" role="group" aria-label={tUi('Example requests')}>
        {group.prompts.map((item) => {
          const prompt = typeof item === 'string' ? item : item.prompt;
          return (
            <button
              key={item.id || prompt}
              type="button"
              title={prompt}
              onClick={() => onChoose(prompt, group.sourceKey || group.id)}
              className="inline-flex h-9 max-w-72 shrink-0 items-center gap-2 rounded-full border bg-muted/40 px-3 py-1 text-xs hover:bg-accent"
            >
              <Icon aria-hidden="true" className="size-3.5 shrink-0 text-emerald-600 dark:text-telnyx-green" />
              <span className="truncate">{item.title || prompt}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
