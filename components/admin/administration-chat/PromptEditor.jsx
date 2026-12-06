'use client';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { reportTemplates } from '@/lib/admin-chat/report-templates.mjs';
import { ChartParameter, DateParameter } from './ReportParameters';
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { useUiText } from '@/components/i18n/use-ui-text';
import { editDraft, promptVariables, selectPromptObject } from '@/lib/admin-chat/prompt-variables.mjs';

const endpoint = '/api/admin/administration-chat/objects';
const pageSize = 25;

function ObjectList({ workspace,dataset,variable, onChoose, onEdit, remaining, maxItems }) {
  const tUi = useUiText();
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState([]);
  const multiple = variable.kind === 'reportQueue';
  const selectionLength = selection.map((item) => item.name).join(', ').length;
  const [limit, setLimit] = useState(pageSize);
  const [items, setItems] = useState([]);
  const [pages, setPages] = useState(() =>
    (variable.kind === 'application' ? ['voice', 'texml'] : [variable.kind]).map((kind) => ({
      kind,
      page: 1,
    })),
  );
  const [error, setError] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const visible = items.filter((item) => (item.name + ' ' + item.id).toLocaleLowerCase().includes(needle));
  const pending = pages.length > 0 && visible.length < limit && !error;
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const [page, ...rest] = pages;
    async function load() {
      const result = await fetch(endpoint + '?' + new URLSearchParams({...page,workspace,...(dataset && {dataset})}), {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!result.ok) {
        if (!controller.signal.aborted) setError(result.status === 403 ? 'forbidden' : 'error');
        return;
      }
      const { items, next } = await result.json();
      if (controller.signal.aborted) return;
      setItems((previous) => [...previous, ...items.map((item) => ({ ...item, source: page.kind }))]);
      setPages(next == null ? rest : [...rest, { ...page, page: next }]);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setError('error');
    });
    return () => controller.abort();
  }, [pages, pending,workspace,dataset]);

  return (
    <>
      <Command shouldFilter={false} label={variable.token}>
        <CommandInput
          autoFocus
          placeholder={tUi('Type to filter…')}
          value={query}
          onValueChange={(value) => {
            setQuery(value);
            setLimit(pageSize);
          }}
        />
        <CommandList aria-label={variable.token}>
          {visible.slice(0, limit).map((item) => (
            <CommandItem
              key={item.source + ':' + item.id}
              value={item.source + ':' + item.id}
              disabled={
                multiple
                  ? !selection.some((s) => s.id === item.id) &&
                    (selection.length >= maxItems ||
                      (selection.length ? selectionLength + 2 : 0) + item.name.length > remaining)
                  : (variable.useId ? item.id : item.name).length > remaining
              }
              onSelect={() =>
                multiple
                  ? setSelection((current) =>
                      current.some((s) => s.id === item.id)
                        ? current.filter((s) => s.id !== item.id)
                        : [...current, item],
                    )
                  : onChoose(item)
              }
            >
              {multiple && (
                <Check
                  aria-hidden
                  className={selection.some((s) => s.id === item.id) ? 'size-4' : 'size-4 opacity-0'}
                />
              )}
              <span className="min-w-0">
                <span className="block truncate">{item.name}</span>
                <span title={item.id} className="block truncate font-mono text-xs text-muted-foreground">
                  {item.id}
                </span>
              </span>
            </CommandItem>
          ))}
          {pending && (
            <div aria-busy="true" className="space-y-2 p-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          )}
          {!pending && !error && !visible.length && (
            <p role="status" className="p-3 text-sm text-muted-foreground">
              {tUi('No results')}
            </p>
          )}
        </CommandList>
      </Command>
      {error && (
        <div role="alert" className="p-2 text-sm">
          {error === 'forbidden' ? tUi('Access denied') : tUi('Could not load data.')}
          {error !== 'forbidden' && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setError('')}>
              {tUi('Retry')}
            </Button>
          )}
        </div>
      )}
      <div className="flex items-center justify-between border-t p-1">
        <Button type="button" size="sm" variant="ghost" onClick={onEdit}>
          {tUi('Edit as text')}
        </Button>
        {multiple && (
          <Button type="button" size="sm" disabled={!selection.length} onClick={() => onChoose(selection)}>
            {tUi('Apply')} ({selection.length})
          </Button>
        )}
        {!pending && !error && (visible.length > limit || pages.length > 0) && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setLimit((n) => n + pageSize)}>
            {tUi('Load more')}
          </Button>
        )}
      </div>
    </>
  );
}

const box =
  'block w-full p-3 pe-12 text-start text-sm leading-5 whitespace-pre-wrap [overflow-wrap:break-word]';

export function PromptEditor({ workspace="admin",draft, setDraft, editor, children }) {
  const tUi = useUiText();
  const mirror = useRef(null);
  const restoreEditor = useRef(false);
  const [active, setActive] = useState(null);
  const template = reportTemplates.find((t) => t.id === draft.template && t.dataset);
  const variables = promptVariables(draft.text, draft.group);
  function focusRange(start, end) {
    restoreEditor.current = true;
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(start, end);
    });
  }
  function choose(variable, item) {
    const next = selectPromptObject(draft, variable, item);
    if (next === draft) return;
    setActive(null);
    setDraft(next);
    const caret = variable.end + next.text.length - draft.text.length;
    focusRange(caret, caret);
  }
  return (
    <div className="relative min-w-0">
      <textarea
        ref={editor}
        value={draft.text}
        maxLength={4000}
        rows={2}
        aria-label={tUi('Message')}
        placeholder={tUi('Ask about your Contact Center configuration…')}
        className={
          box +
          ' resize-none rounded-t-xl bg-transparent outline-none focus-visible:ring-1 focus-visible:ring-ring'
        }
        onScroll={(e) => {
          if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onChange={(e) => {
          setActive(null);
          const value = e.target.value;
          const edited = editDraft(draft, value, e.target.selectionEnd);
          setDraft(value.trim() ? { ...edited, edited: true } : { text: '', group: null, references: [] });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form.requestSubmit();
          }
        }}
      />
      <div
        ref={mirror}
        className={box + ' pointer-events-none absolute inset-0 overflow-hidden text-transparent'}
      >
        {variables.map((variable, i) => {
          const { start, end, token } = variable;
          const key = start + ':' + token;
          return (
            <Fragment key={key}>
              <span aria-hidden="true">{draft.text.slice(i ? variables[i - 1].end : 0, start)}</span>
              <Popover open={active === key} onOpenChange={(open) => setActive(open ? key : null)}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="pointer-events-auto inline cursor-pointer rounded bg-accent p-0 align-baseline text-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-ring"
                  >
                    {token}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  side="top"
                  align="start"
                  collisionPadding={8}
                  className={
                    (variable.kind === 'chart' ? 'w-[32rem]' : 'w-80') + ' max-w-[calc(100vw-1rem)] p-0'
                  }
                  onCloseAutoFocus={(event) => {
                    if (restoreEditor.current) event.preventDefault();
                    restoreEditor.current = false;
                  }}
                >
                  {['period', 'chart'].includes(variable.kind) ? (
                    <>
                      {variable.kind === 'period' ? (
                        <DateParameter onChoose={(item) => choose(variable, item)} />
                      ) : (
                        <ChartParameter template={template} onChoose={(item) => choose(variable, item)} />
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setActive(null);
                          focusRange(start, end);
                        }}
                      >
                        {tUi('Edit as text')}
                      </Button>
                    </>
                  ) : (
                    <ObjectList workspace={workspace} dataset={template?.dataset}
                      variable={variable}
                      maxItems={Math.min(96, 100 - draft.references.length)}
                      remaining={4000 - draft.text.length + end - start}
                      onChoose={(item) => choose(variable, item)}
                      onEdit={() => {
                        setActive(null);
                        focusRange(start, end);
                      }}
                    />
                  )}
                </PopoverContent>
              </Popover>
            </Fragment>
          );
        })}
        <span aria-hidden="true">
          {draft.text.slice(variables.at(-1)?.end || 0)}
          {'\u200b'}
        </span>
      </div>
      {children}
    </div>
  );
}
