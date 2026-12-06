'use client';
import { useId, useRef, useState } from 'react';
import { Braces } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import { useUiText } from '@/components/i18n/use-ui-text';
import { templateTokens, variableCompletion } from '@/lib/admin-chat/prompt-variables.mjs';

export function TemplateText({ value, onChange, audience }) {
  const tUi = useUiText();
  const field = useRef(null);
  const listId = useId();
  const [cursor, setCursor] = useState(null);
  const [index, setIndex] = useState(0);
  const match = cursor == null ? null : variableCompletion(value, cursor);
  const choices = match
    ? templateTokens(audience).filter((token) => token.toUpperCase().startsWith(match.query))
    : [];
  function track(node) {
    setCursor(node.selectionStart === node.selectionEnd ? node.selectionStart : null);
    setIndex(0);
  }
  function insert(token) {
    const next = value.slice(0, match.start) + '<' + token + '>' + value.slice(match.end);
    if (next.length > 2000) return;
    onChange(next);
    setCursor(null);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(match.start + token.length + 2, match.start + token.length + 2);
    });
  }
  function keydown(event) {
    if (!choices.length || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      setCursor(null);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
      setIndex(next);
      document.getElementById(listId + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      insert(choices[index] || choices[0]);
    }
  }
  return (
    <div className="space-y-2">
      <label htmlFor={listId + 'field'} className="text-sm font-medium">
        {tUi('Request text')}
      </label>
      <Textarea
        id={listId + 'field'}
        ref={field}
        autoFocus
        rows={5}
        maxLength={2000}
        className="min-h-28 resize-y leading-relaxed"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          track(e.target);
        }}
        onClick={(e) => track(e.target)}
        onKeyUp={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) track(e.target);
        }}
        onBlur={() => setCursor(null)}
        onKeyDown={keydown}
        aria-autocomplete="list"
        aria-controls={choices.length ? listId : undefined}
        aria-activedescendant={choices.length ? listId + index : undefined}
        aria-describedby={listId + 'hint'}
      />
      <p id={listId + 'hint'} className="flex gap-2 text-xs text-muted-foreground">
        <Braces className="size-4 shrink-0" />
        {tUi('Type < to insert a variable. You can also write plain text.')}
      </p>
      {choices.length > 0 && (
        <div
          role="listbox"
          id={listId}
          aria-label={tUi('Variables')}
          className="max-h-40 overflow-auto rounded-lg border bg-popover p-1"
        >
          {choices.map((token, i) => (
            <button
              type="button"
              key={token}
              role="option"
              tabIndex={-1}
              aria-selected={i === index}
              id={listId + i}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-xs hover:bg-accent aria-selected:bg-accent"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(token)}
            >
              <Braces className="size-3.5 text-emerald-600" />
              <code>{'<' + token + '>'}</code>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
