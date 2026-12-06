"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Eraser,
  RotateCcw,
  Square,
  Undo2,
  X,
  PhoneIncoming,
  LayoutGrid,
  Users,
  SquarePen,
  ClipboardCheck,
  FileText,
  Globe,
  Database,
  GitBranch,
  BriefcaseBusiness,
  ClipboardList,
  Clock,
  Unplug,
  Check,
  TriangleAlert,
  BookOpen,
  ArrowRight,
} from "lucide-react";
import AIModels from "@/components/assistants/AIModels";
import { useAuth } from "@/components/auth-provider";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Avatar, AvatarImage } from "@/components/ui/avatar";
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
import { flowPromptGroups } from "./flow-copilot-prompts.mjs";
import { createCallFlowDirtySnapshot } from "@/lib/voice-flow-dirty-state";

const groupIcons = {
  phone: PhoneIncoming,
  menu: LayoutGrid,
  queue: Users,
  pencil: SquarePen,
  check: ClipboardCheck,
  form: FileText,
  http: Globe,
  database: Database,
  branch: GitBranch,
  case: BriefcaseBusiness,
  task: ClipboardList,
  time: Clock,
  link: Unplug,
};
const kindNames = {
  call: "Call Flow",
  app: "App Flow",
  process: "Process Flow",
};
function CopilotAvatar() {
  return (
    <Avatar className="size-9 shrink-0">
      <AvatarImage src="/images/copilot-robot.webp" alt="" />
    </Avatar>
  );
}

export function FlowCopilotPanel({
  open,
  onClose,
  kind,
  flowId,
  name,
  selectedId,
  nodes,
  edges,
  revision,
  saving,
  preview,
  setPreview,
  validation,
  onApply,
  onConfigure,
  library,
  setLibrary,
}) {
  const tUi = useUiText();
  const { can } = useAuth();
  const canSelectModel = can("ai_models:read");
  const [models, setModels] = useState(null);
  const [model, setModel] = useState("");
  const [messages, setMessages] = useState([]);
  const [prompt, setPrompt] = useState(() =>
    typeof window === "undefined"
      ? ""
      : sessionStorage.getItem("flow-copilot:" + flowId) || "",
  );
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState(null);
  const input = useRef(null);
  const lastTemplate = useRef("");
  const transcript = useRef(null);
  const pending = useRef(null);
  const current = useRef(revision);
  useLayoutEffect(() => {
    current.current = saving ? null : revision;
  }, [revision, saving]);
  useEffect(() => () => pending.current?.abort(), []);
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
  useEffect(() => {
    if (!open) return;
    const log = transcript.current;
    log.scrollTop = log.scrollHeight;
  }, [open, messages, busy, preview, undo]);
  const groups = flowPromptGroups(kind, tUi);
  function compose(text) {
    setPrompt(text);
    requestAnimationFrame(() => input.current?.focus());
  }
  function chooseTemplate(text) {
    const suffix = lastTemplate.current;
    const draft =
      suffix && prompt.endsWith(suffix)
        ? prompt.slice(0, -suffix.length).trimEnd()
        : prompt.trimEnd();
    lastTemplate.current = text;
    setLibrary(false);
    compose(draft ? draft + "\n" + text : text);
  }
  function append(message) {
    setMessages((prev) => [...prev, { role: "assistant", ...message }]);
  }
  async function send(event) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || busy || saving || preview) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    lastTemplate.current = "";
    setPrompt("");
    append({ role: "user", text });
    try {
      const history = messages
        .filter((m) => !m.error)
        .slice(-6)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
      const templateId = groups
        .flatMap((g) => g.prompts)
        .find((p) => p.prompt === text)?.id;
      const res = await fetch("/api/voice/flows/" + flowId + "/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          kind,
          prompt: text,
          templateId,
          nodes,
          edges,
          selectedId,
          history,
          model: canSelectModel && model ? model : undefined,
        }),
      });
      const data = await res.json();
      controller.signal.throwIfAborted();
      if (!res.ok || !data.ok)
        throw Error(
          data.error || tUi("The AI request failed. Please try again."),
        );
      if (current.current !== revision)
        throw Error(tUi("The diagram changed. Retry with the latest draft."));
      const { result } = data;
      if (result.nodes) setPreview({ ...result, revision });
      append({
        text: result.message,
        model: data.model,
        suggestedKind: result.suggestedKind,
        request: text,
      });
    } catch (error) {
      if (controller.signal.aborted) compose(text);
      else append({ text: error.message, retry: text, error: true });
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }
  function apply() {
    if (revision !== preview.revision || saving) return;
    const after = onApply(preview);
    setUndo({
      before: { nodes, edges },
      after: JSON.stringify(createCallFlowDirtySnapshot(after)),
    });
    setPreview(null);
    append({
      text: tUi("Applied to the draft. Review the settings before saving."),
    });
  }
  function discard() {
    setPreview(null);
    append({ text: tUi("Proposal discarded. The draft is unchanged.") });
  }
  async function createDraft(target, text) {
    if (busy) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      append({
        error: true,
        text: tUi("Allow pop-ups to open a separate draft."),
      });
      return;
    }
    tab.opener = null;
    setBusy(true);
    try {
      const res = await fetch("/api/voice/flows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          metadata: { flowKind: target },
          name: "New " + kindNames[target],
          nodes: [],
          edges: [],
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.flow?.id)
        throw Error(data.error || tUi("Request failed"));
      tab.sessionStorage.setItem("flow-copilot:" + data.flow.id, text);
      tab.location.replace("/admin/call-flows/" + data.flow.id);
    } catch (e) {
      tab.close();
      append({ text: e.message, error: true });
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const key = "flow-copilot:" + flowId,
      text = sessionStorage.getItem(key);
    if (text) {
      sessionStorage.removeItem(key);
      input.current?.focus();
    }
  }, [flowId]);
  const selected = nodes.find((n) => n.id === selectedId);
  const issues = validation.issues || [];
  return (
    <aside
      aria-label={tUi("AI Copilot")}
      className={`${open ? "flex animate-in slide-in-from-right-8" : "hidden"} z-10 min-h-0 min-w-0 w-[clamp(370px,31vw,460px)] max-w-full shrink-0 flex-col overflow-hidden rounded-2xl border bg-card text-sm shadow-sm max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:shadow-xl`}
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b p-3">
        <CopilotAvatar />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{tUi("AI Copilot")}</h2>
          <p className="truncate text-xs text-muted-foreground">
            {kindNames[kind]} · {selected?.data.label || name}
          </p>
        </div>
        <Button
          size="icon"
          className="size-8 shrink-0"
          variant="ghost"
          title={tUi("Prompt templates")}
          aria-label={tUi("Prompt templates")}
          onClick={() => setLibrary(true)}
        >
          <BookOpen />
        </Button>
        <Button
          size="icon"
          className="size-8 shrink-0"
          variant="ghost"
          aria-label={tUi("Clear conversation")}
          title={tUi("Clear conversation")}
          disabled={busy || !messages.length}
          onClick={() => {
            setMessages([]);
            setUndo(null);
            setPreview(null);
            compose("");
          }}
        >
          <Eraser />
        </Button>
        <Button
          size="icon"
          className="size-8 shrink-0"
          variant="ghost"
          aria-label={tUi("Close")}
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      <div
        ref={transcript}
        role="log"
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
      >
        {!messages.length && (
          <div className="flex items-start gap-2.5">
            <CopilotAvatar />
            <p className="pt-2 leading-relaxed">
              {kind === "call"
                ? tUi("How should the call be handled?")
                : kind === "app"
                  ? tUi(
                      "What should happen after a form submission or HTTP request?",
                    )
                  : tUi("What steps should the case go through?")}
            </p>
          </div>
        )}
        {messages.map((message, index) =>
          message.role === "user" ? (
            <div
              key={index}
              className="ms-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-2xl bg-muted px-3.5 py-2.5 [overflow-wrap:anywhere]"
            >
              {message.text}
            </div>
          ) : (
            <div key={index} className="flex items-start gap-2.5">
              <CopilotAvatar />
              <div className="min-w-0 space-y-2 pt-1">
                <p
                  role={message.error ? "alert" : undefined}
                  className={`whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere] ${message.error ? "text-destructive" : ""}`}
                >
                  {message.text}
                </p>
                {message.model && (
                  <p className="break-all text-xs text-muted-foreground">
                    {message.model}
                  </p>
                )}
                {message.retry && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => compose(message.retry)}
                  >
                    <RotateCcw />
                    {tUi("Retry")}
                  </Button>
                )}
                {index === messages.length - 1 &&
                  message.suggestedKind &&
                  can(
                    message.suggestedKind === "process"
                      ? "process_definitions:update"
                      : "call_flows:create",
                  ) && (
                    <>
                      {message.suggestedKind === "call" && (
                        <p className="text-xs text-muted-foreground">
                          {tUi(
                            "Creating a Call Flow also provisions a Telnyx voice application.",
                          )}
                        </p>
                      )}
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          createDraft(message.suggestedKind, message.request)
                        }
                      >
                        {tUi("Create draft")} ·{" "}
                        {kindNames[message.suggestedKind]}
                        <ArrowRight />
                      </Button>
                    </>
                  )}
              </div>
            </div>
          ),
        )}
        {busy && (
          <div
            role="status"
            aria-label={tUi("Generating flow changes")}
            className="flex gap-3"
          >
            <CopilotAvatar />
            <div className="flex-1 space-y-2 pt-1">
              <Skeleton className="h-3 w-5/6" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        )}
        {preview && (
          <div className="space-y-2 text-xs">
            <strong>{tUi("Preview changes")}</strong>
            <ul className="space-y-1">
              {preview.changes.map((c) => (
                <li key={c.id}>
                  {c.action === "remove" ? "−" : c.action === "add" ? "+" : "↻"}{" "}
                  {c.label}
                </li>
              ))}
            </ul>
            {validation.warnings.map((w, i) => (
              <p className="text-amber-700 dark:text-amber-300" key={i}>
                {w}
              </p>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={saving || preview.revision !== revision}
                onClick={apply}
              >
                <Check />
                {tUi("Apply to draft")}
              </Button>
              <Button size="sm" variant="outline" onClick={discard}>
                {tUi("Discard")}
              </Button>
            </div>
            {preview.revision !== revision && (
              <p>{tUi("The diagram changed. Retry with the latest draft.")}</p>
            )}
          </div>
        )}
        {!preview && undo?.after === revision && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || saving}
            onClick={() => {
              onApply(undo.before);
              setUndo(null);
              append({ text: tUi("Changes undone.") });
            }}
          >
            <Undo2 />
            {tUi("Undo")}
          </Button>
        )}
        {issues.length > 0 && (
          <div className="space-y-1 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
              <TriangleAlert className="size-4" />
              {tUi("Configure before saving")}
            </div>
            {issues.map((i) => (
              <button
                type="button"
                key={i.nodeId + i.field}
                className="block w-full rounded-md px-2 py-1 text-left hover:bg-muted enabled:underline"
                disabled={!!preview}
                onClick={() => onConfigure(i.nodeId)}
              >
                {i.nodeLabel} · {tUi(i.label)}
              </button>
            ))}
          </div>
        )}
      </div>
      <Dialog open={library} onOpenChange={setLibrary}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>
            {tUi("Prompt templates")} · {kindNames[kind]}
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
            id="flow-copilot-prompt"
            ref={input}
            aria-label={tUi("Ask AI Copilot")}
            value={prompt}
            className="max-h-44 min-h-20 resize-none border-0 bg-transparent p-2 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 dark:bg-transparent"
            placeholder={tUi("Describe the flow or ask for a change…")}
            maxLength={12000}
            onChange={(event) => {
              lastTemplate.current = "";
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
                disabled={!prompt.trim() || saving || !!preview}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}
