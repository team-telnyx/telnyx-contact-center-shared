"use client";
import { useEffect, useState } from "react";
import { ArrowUp, RotateCcw, Square } from "lucide-react";
import AIModels from "@/components/assistants/AIModels";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { PromptGroupRows } from "@/components/ui/prompt-group-rows";

export function BuilderComposer({
  open,
  library,
  setLibrary,
  title,
  groups,
  groupIcons,
  chooseTemplate,
  send,
  input,
  prompt,
  setPrompt,
  lastTemplate: lastTemplateRef,
  canSelectModel,
  model,
  setModel,
  busy,
  pending,
  disabled,
  id,
  placeholder,
}) {
  const tUi = useUiText();
  const [models, setModels] = useState(null);
  useEffect(() => {
    if (!open || !canSelectModel || models !== null) return;
    const controller = new AbortController();
    fetch("/api/ai/models?capability=text-generation", {
      signal: controller.signal,
    })
      .then((response) => response.json())
      .then((data) => {
        if (!controller.signal.aborted) setModels(data.ok ? data.models : []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setModels([]);
      });
    return () => controller.abort();
  }, [open, canSelectModel, models]);

  return (
    <>
      {" "}
      <Dialog open={library} onOpenChange={setLibrary}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>
            {tUi("Prompt templates")} · {title}
          </DialogTitle>
          <DialogDescription>
            {tUi("Choose a template and edit the prompt before sending.")}
          </DialogDescription>
          {groups.map((g) => (
            <div key={g.id}>
              <h3 className="mb-1 font-semibold">{g.label}</h3>
              {g.prompts.map((p) => (
                <button
                  key={p.id}
                  className="block w-full rounded-lg p-2 text-left text-sm hover:bg-muted"
                  onClick={() => chooseTemplate(p.prompt)}
                >
                  <strong>{p.title}</strong>
                  <p className="text-muted-foreground">{p.prompt}</p>
                </button>
              ))}
            </div>
          ))}
        </DialogContent>
      </Dialog>
      <form
        className="flex max-h-[65%] min-w-0 shrink-0 flex-col gap-2 overflow-y-auto border-t p-3"
        onSubmit={send}
      >
        <PromptGroupRows
          groups={groups}
          icons={groupIcons}
          onChoose={chooseTemplate}
        />
        <div className="rounded-xl border bg-background p-2 focus-within:ring-2 focus-within:ring-ring/40">
          <Textarea
            id={id}
            ref={input}
            aria-label={tUi("Ask AI Copilot")}
            value={prompt}
            className="max-h-44 min-h-20 resize-none border-0 bg-transparent p-2 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 dark:bg-transparent"
            placeholder={placeholder}
            maxLength={12000}
            onChange={(event) => {
              lastTemplateRef.current = "";
              setPrompt(event.target.value);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                event.currentTarget.form.requestSubmit();
              }
            }}
          />
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              {canSelectModel &&
                (models === null ? (
                  <Skeleton className="h-8 w-32" />
                ) : models.length ? (
                  <AIModels
                    models={models}
                    value={model}
                    onValueChange={setModel}
                    disabled={busy}
                    placeholder="Configured model"
                    triggerClassName="max-w-full overflow-hidden text-xs"
                    contentClassName="w-72"
                  />
                ) : (
                  <span className="px-2 text-xs text-muted-foreground">
                    {tUi("Model catalog unavailable.")}
                  </span>
                ))}
            </div>
            {model && (
              <Button
                type="button"
                size="icon"
                className="size-8 shrink-0"
                variant="ghost"
                disabled={busy}
                title={tUi("Use configured model")}
                aria-label={tUi("Use configured model")}
                onClick={() => setModel("")}
              >
                <RotateCcw />
              </Button>
            )}
            {busy ? (
              <Button
                type="button"
                size="icon"
                className="size-8 shrink-0"
                aria-label={tUi("Stop")}
                onClick={() => pending.current?.abort()}
              >
                <Square />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon"
                className="size-8 shrink-0"
                aria-label={tUi("Send")}
                disabled={!prompt.trim() || disabled}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </form>
    </>
  );
}
