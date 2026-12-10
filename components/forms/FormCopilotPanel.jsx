"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Eraser, FileText, Files, Headset, LayoutGrid, RotateCcw, Square, TextCursorInput, Undo2, X } from "lucide-react";
import AIModels from "@/components/assistants/AIModels";
import { useAuth } from "@/components/auth-provider";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Avatar, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { flattenFieldTree, normalizeFormDefinition } from "@/lib/forms/form-schema";
import { PromptTemplateSheet } from "@/components/ui/prompt-template-sheet";
import { PromptGroupRows } from "@/components/ui/prompt-group-rows";
import { formPromptGroups } from "./form-copilot-prompts.mjs";

const groupIcons = { single: FileText, multi: Files, fields: TextCursorInput, layouts: LayoutGrid, agents: Headset };

function CopilotAvatar() {
  return <Avatar className="size-9 shrink-0"><AvatarImage src="/images/copilot-robot.webp" alt="" /></Avatar>;
}

export function FormCopilotPanel({ open, onClose, form, page, selectedField, saving, onApply }) {
  const tUi = useUiText();
  const { can } = useAuth();
  const canSelectModel = can("ai_models:read");
  const [models, setModels] = useState(null);
  const [model, setModel] = useState("");
  const [messages, setMessages] = useState([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState(null);
  const input = useRef(null);
  const lastTemplate = useRef("");
  const transcript = useRef(null);
  const pending = useRef(null);
  const current = useRef(form);
  useLayoutEffect(() => { current.current = saving ? null : form; }, [form, saving]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!open || !canSelectModel || models !== null) return;
    const controller = new AbortController();
    fetch("/api/ai/models?capability=text-generation", { signal: controller.signal })
      .then(response => response.json())
      .then(data => { if (!controller.signal.aborted) setModels(data.ok ? data.models : []); })
      .catch(() => { if (!controller.signal.aborted) setModels([]); });
    return () => controller.abort();
  }, [open, canSelectModel, models]);
  useEffect(() => {
    if (!open) return;
    const log = transcript.current;
    const scroll = () => { log.scrollTop = log.scrollHeight; };
    scroll();
    const observer = new ResizeObserver(scroll);
    observer.observe(log);
    return () => observer.disconnect();
  }, [open, messages, busy]);

  function compose(text) {
    setPrompt(text);
    input.current?.focus();
  }

  function chooseTemplate(text) {
    const suffix = lastTemplate.current;
    const draft = suffix && prompt.endsWith(suffix) ? prompt.slice(0, -suffix.length).trimEnd() : prompt.trimEnd();
    compose(draft ? `${draft}\n${text}` : text);
    lastTemplate.current = text;
  }

  async function send(event) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || pending.current || saving) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    lastTemplate.current = "";
    setPrompt("");
    setMessages(previous => [...previous, { role: "user", text }]);
    const history = messages.filter(message => !message.error).slice(-6)
      .map(message => ({ role: message.role, text: message.text.slice(0, 2000) }));
    try {
      const response = await fetch(`/api/admin/forms/${form.id || "draft"}/ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: text, currentForm: form, history, activePageId: page.id,
          selectedFieldId: selectedField?.id, model: canSelectModel && model ? model : undefined,
        }),
      });
      const data = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok || !data.ok) throw new Error(data.error || tUi("The AI request failed. Please try again."));
      const changed = data.operations.length > 0;
      if (changed) {
        if (current.current !== form) throw new Error(tUi("The draft changed. Retry with the latest version."));
        const next = normalizeFormDefinition(data.form);
        setUndo({ before: form, after: next, pageId: page.id, fieldId: selectedField?.id });
        const edits = data.operations.filter(op => ["addField", "updateField", "moveField"].includes(op.type));
        const onlyEdit = edits.length === 1 ? edits[0] : null;
        const focusId = onlyEdit?.fieldId || onlyEdit?.field?.id || onlyEdit?.id;
        const target = focusId && next.schema.pages.find(item => flattenFieldTree(item.fields, next.schema.fields).includes(focusId));
        onApply(next, target?.id, target ? focusId : undefined);
      }
      setMessages(previous => [...previous, {
        role: "assistant", model: data.ai.model, changed,
        text: data.ai.outOfScope ? tUi("Describe a form or ask for an edit…") : data.ai.reason || tUi("Updated the draft form."),
      }]);
    } catch (error) {
      const message = controller.signal.aborted ? tUi("Generation stopped.") : error.message;
      setMessages(previous => [...previous, { role: "assistant", text: message, error: true, retry: text }]);
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  function undoEdit() {
    if (undo?.after !== form || busy || saving) return;
    onApply(undo.before, undo.pageId, undo.fieldId);
    setUndo(null);
    setMessages(previous => [...previous, { role: "assistant", text: tUi("Last AI edit undone.") }]);
  }

  const groups = formPromptGroups(tUi, form.schema.fields.length > 0 || form.schema.pages.length > 1);

  return <aside aria-label={tUi("AI Copilot")} className={`${open ? "flex" : "hidden"} min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card text-sm shadow-sm`}>
    <header className="flex shrink-0 items-center gap-2.5 border-b p-3">
      <CopilotAvatar />
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold">{tUi("AI Copilot")}</h2>
        <p className="truncate text-xs text-muted-foreground">{page.title}{selectedField && ` · ${selectedField.label}`}</p>
      </div>
      <PromptTemplateSheet title={tUi("Forms")} groups={groups} icons={groupIcons} onChoose={chooseTemplate} input={input} />
      <Button size="icon" className="size-8 shrink-0" variant="ghost" aria-label={tUi("Clear conversation")} title={tUi("Clear conversation")}
        disabled={busy || !messages.length} onClick={() => { setMessages([]); setUndo(null); compose(""); }}><Eraser /></Button>
      <Button size="icon" className="size-8 shrink-0" variant="ghost" aria-label={tUi("Close")} onClick={onClose}><X /></Button>
    </header>
    <div ref={transcript} role="log" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      {!messages.length && <div className="flex items-start gap-2.5">
        <CopilotAvatar />
        <p className="pt-2 leading-relaxed">{tUi("What should this form collect?")}</p>
      </div>}
      {messages.map((message, index) => message.role === "user"
        ? <div key={index} className="ms-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-2xl bg-muted px-3.5 py-2.5 [overflow-wrap:anywhere]">{message.text}</div>
        : <div key={index} className="flex items-start gap-2.5">
          <CopilotAvatar />
          <div className="min-w-0 space-y-2 pt-1">
            <p role={message.error ? "alert" : undefined} className={`whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere] ${message.error ? "text-destructive" : ""}`}>{message.text}</p>
            {message.model && <p className="break-all text-xs text-muted-foreground">{!message.changed && tUi("No changes") + " · "}{message.model}</p>}
            {message.retry && <Button variant="outline" size="sm" disabled={busy} onClick={() => compose(message.retry)}><RotateCcw />{tUi("Retry")}</Button>}
            {message.changed && undo?.after === form && index === messages.findLastIndex(item => item.changed) &&
              <Button size="sm" variant="outline" disabled={busy || saving} onClick={undoEdit}><Undo2 />{tUi("Undo")}</Button>}
          </div>
        </div>)}
      {busy && <div role="status" aria-label={tUi("Generating form changes")} className="flex gap-3">
        <CopilotAvatar /><div className="flex-1 space-y-2 pt-1"><Skeleton className="h-3 w-5/6" /><Skeleton className="h-3 w-2/3" /></div>
      </div>}
    </div>
    <form className="flex max-h-[65%] min-w-0 shrink-0 flex-col gap-2 overflow-y-auto border-t p-3" onSubmit={send}>
      <PromptGroupRows groups={groups} icons={groupIcons} onChoose={chooseTemplate} />
      <div className="rounded-xl border bg-background p-2 focus-within:ring-2 focus-within:ring-ring/40">
        <Textarea id="form-copilot-prompt" ref={input} aria-label={tUi("Ask AI Copilot")} value={prompt}
          className="max-h-44 min-h-20 resize-none border-0 bg-transparent p-2 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 dark:bg-transparent"
          placeholder={tUi("Describe a form or ask for an edit…")} maxLength={12000}
          onChange={event => { lastTemplate.current = ""; setPrompt(event.target.value); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form.requestSubmit();
            }
          }} />
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            {canSelectModel && (models === null ? <Skeleton className="h-8 w-32" /> : models.length
              ? <AIModels models={models} value={model} onValueChange={setModel} disabled={busy}
                placeholder="Configured model" triggerClassName="max-w-full overflow-hidden text-xs" contentClassName="w-72" />
              : <span className="px-2 text-xs text-muted-foreground">{tUi("Model catalog unavailable.")}</span>)}
          </div>
          {model && <Button type="button" size="icon" className="size-8 shrink-0" variant="ghost" disabled={busy}
            title={tUi("Use configured model")} aria-label={tUi("Use configured model")} onClick={() => setModel("")}><RotateCcw /></Button>}
          {busy ? <Button type="button" size="icon" className="size-8 shrink-0" aria-label={tUi("Stop")} onClick={() => pending.current?.abort()}><Square /></Button>
            : <Button type="submit" size="icon" className="size-8 shrink-0" aria-label={tUi("Send")} disabled={!prompt.trim() || saving}><ArrowUp /></Button>}
        </div>
      </div>
    </form>
  </aside>;
}
