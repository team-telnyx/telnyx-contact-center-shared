"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  MessageCircle,
  BookOpen,
  Eraser,
  X,
  Check,
  Undo2,
  Save,
  TriangleAlert,
  Headset,
  MessagesSquare,
  BriefcaseBusiness,
  CalendarDays,
  WandSparkles,
} from "lucide-react";
import { AutomationsSectionPage } from "./AutomationsSectionNav";
import WorkflowProposal from "./WorkflowProposal";
import { workflowPromptGroups } from "./workflow-copilot-prompts.mjs";
import { BuilderComposer } from "@/components/ui/builder-composer";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiText } from "@/components/i18n/use-ui-text";
import { useAuth } from "@/components/auth-provider";
import {
  needsMapping,
  revisionOf,
} from "@/lib/agent-assist/workflow-draft.mjs";

const groupIcons = {
  it: Headset,
  care: MessagesSquare,
  sales: BriefcaseBusiness,
  bookings: CalendarDays,
  edit: WandSparkles,
};
const first = { s: 0, k: 0, tab: "items" };
function Robot() {
  return (
    <Avatar className="size-9 shrink-0">
      <AvatarImage src="/images/copilot-robot.webp" alt="" />
    </Avatar>
  );
}
async function post(body, signal) {
  const response = await fetch("/api/admin/workflows/copilot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw Error(data.error || "Request failed");
  return data;
}
export default function WorkflowCopilotWorkspace({
  children,
  workflow,
  blocked,
  onNavigate,
  onReview,
  onSaved,
  selectedItemId,
}) {
  const tUi = useUiText(),
    router = useRouter(),
    { can } = useAuth();
  const existing = !!workflow.id,
    copy = workflow.is_active || workflow.ai_assistant_id;
  const enabled =
    can("workflows:ai") &&
    can(existing ? "workflows:update" : "workflows:create");
  const [open, setOpen] = useState(false),
    [library, setLibrary] = useState(false),
    [model, setModel] = useState(""),
    [prompt, setPrompt] = useState(""),
    [messages, setMessages] = useState([]),
    [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false);
  const [proposal, setProposal] = useState(null),
    [applied, setApplied] = useState(null),
    [selection, select] = useState(first);
  const draft = proposal || applied;
  const [previous, setPrevious] = useState(null);
  const input = useRef(null),
    lastTemplate = useRef(""),
    pending = useRef(null),
    log = useRef(null);
  const revision = revisionOf(workflow);
  const snapshot = JSON.stringify([
    revision,
    workflow.name,
    workflow.description,
    workflow.category,
    blocked,
  ]);
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    current.current = snapshot;
  }, [snapshot]);
  const groups = workflowPromptGroups(tUi);
  const items = draft?.stages.flatMap((s) => s.items) || [];
  const removed =
    draft && existing
      ? workflow.stages.flatMap((stage) =>
          stage.items
            .filter((old) => !items.some((item) => item.id === old.id))
            .map((item) => ({
              id: item.id,
              label: stage.name + " → " + item.label,
            })),
        )
      : [];
  const issues =
    draft?.stages.flatMap((stage, s) =>
      stage.items.flatMap((item, k) =>
        needsMapping(item)
          ? [{ s, k, label: stage.name + " → " + item.label }]
          : [],
      ),
    ) || [];
  const add = (m) => setMessages((prev) => [...prev, m]);
  const review = !!draft;
  useEffect(() => {
    onReview(review);
  }, [review, onReview]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"],[role="listbox"]')
      )
        setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, messages, busy, proposal, applied]);
  useEffect(() => {
    if (!review) return;
    const guard = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const guardLink = (e) => {
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      const link = e.target?.closest?.("a[href]");
      if (
        !link ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const url = new URL(link.href, window.location.href);
      if (
        url.origin !== location.origin ||
        (url.pathname === location.pathname && url.search === location.search)
      )
        return;
      if (!window.confirm(tUi("Discard the unsaved workflow proposal?"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", guard);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", guard);
      document.removeEventListener("click", guardLink, true);
    };
  }, [review, tUi]);
  const editorTools = enabled
    ? {
        items: [
          { id: "copilot", label: "AI Copilot", icon: MessageCircle },
          { id: "templates", label: "Prompt templates", icon: BookOpen },
        ],
        activeId: open ? "copilot" : null,
        onSelect: (id) => {
          if (id === "templates") {
            setLibrary(true);
            setOpen(true);
          } else setOpen((v) => !v);
        },
      }
    : undefined;
  function chooseTemplate(text) {
    const suffix = lastTemplate.current;
    const prefix = (
      suffix && prompt.endsWith(suffix)
        ? prompt.slice(0, -suffix.length)
        : prompt
    ).trimEnd();
    lastTemplate.current = text;
    setPrompt(prefix ? prefix + "\n" + text : text);
    setLibrary(false);
    requestAnimationFrame(() => input.current?.focus());
  }
  function discard() {
    setProposal(null);
    select(first);
    add({ text: tUi("Proposal discarded. The draft is unchanged.") });
  }
  function clear() {
    if (draft && !window.confirm(tUi("Discard the unsaved workflow proposal?")))
      return;
    setMessages([]);
    setProposal(null);
    setApplied(null);
    setPrevious(null);
    setPrompt("");
    select(first);
  }
  async function send(e) {
    e.preventDefault();
    const text = prompt.trim();
    if (!text || busy || blocked || saving) return;
    const templateId = groups
      .flatMap((g) => g.prompts)
      .find((p) => p.prompt === text)?.id;
    if (templateId?.startsWith("edit") && !(draft || workflow).stages.length) {
      add({
        error: true,
        text: tUi(
          "Create a workflow or open an existing one before using an editing template.",
        ),
      });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setPrompt("");
    lastTemplate.current = "";
    add({ user: true, text });
    try {
      const { name, description, category, stages } = draft || workflow;
      const selected = draft
        ? "i" + selection.s + "_" + selection.k
        : stages
            .flatMap((s, j) =>
              s.items.map((i, k) =>
                i.id === selectedItemId ? "i" + j + "_" + k : null,
              ),
            )
            .find(Boolean);
      const data = await post(
        {
          action: "generate",
          workflowId: workflow.id,
          workflow: { name, description, category, stages },
          prompt: text,
          templateId,
          selected,
          history: messages
            .filter((m) => !m.error)
            .slice(-6)
            .map((m) => ({
              role: m.user ? "user" : "assistant",
              text: m.text.slice(0, 2000),
            })),
          model: can("ai_models:read") && model ? model : undefined,
        },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      if (current.current !== snapshot)
        throw Error(tUi("The workflow has changed. Reload before saving."));
      if (data.result.draft) {
        setProposal(data.result.draft);
        select(first);
      }
      add({ text: data.result.message, model: data.model });
    } catch (err) {
      if (!controller.signal.aborted) add({ error: true, text: err.message });
      setPrompt(text);
    } finally {
      setBusy(false);
      pending.current = null;
    }
  }
  async function save() {
    if (!applied || proposal || saving || busy || blocked) return;
    setSaving(true);
    try {
      const { id } = await post({
        action: "save",
        workflowId: workflow.id,
        revision,
        draft: applied,
      });
      setApplied(null);
      setPrevious(null);
      onReview(false);
      if (id === workflow.id) {
        await onSaved();
        setSaving(false);
        add({ text: tUi("Draft saved.") });
      } else router.push("/admin/workflows/" + id);
    } catch (err) {
      add({ error: true, text: err.message });
      setSaving(false);
    }
  }
  const navigate = (href) => {
    if (!draft || window.confirm(tUi("Discard the unsaved workflow proposal?")))
      onNavigate ? onNavigate(href) : router.push(href);
  };
  const action = (Icon, title, fn, disabled = false) => (
    <Button
      size="icon"
      className="size-8 shrink-0"
      variant="ghost"
      title={title}
      aria-label={title}
      onClick={fn}
      disabled={disabled}
    >
      <Icon />
    </Button>
  );
  return (
    <AutomationsSectionPage
      activeId="workflows"
      editorTools={editorTools}
      onNavigate={navigate}
    >
      <div className="relative flex h-full min-h-0 min-w-0 gap-3">
        <div
          className={
            "min-h-0 min-w-0 flex-1 flex-col " + (draft ? "hidden" : "flex")
          }
        >
          {enabled && (
            <Button
              size="sm"
              className="mb-2 self-start lg:hidden"
              variant="outline"
              onClick={() => setOpen(true)}
            >
              <MessageCircle />
              {tUi("AI Copilot")}
            </Button>
          )}
          {children}
        </div>
        {draft && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            {!open && (
              <Button
                size="sm"
                variant="outline"
                className="self-end"
                onClick={() => setOpen(true)}
              >
                <MessageCircle />
                {tUi("AI Copilot")}
              </Button>
            )}
            <WorkflowProposal
              {...{ draft, selection, select }}
              locked={!proposal}
              onChange={setProposal}
            />
          </div>
        )}
        {enabled && (
          <aside
            className={
              (open ? "flex animate-in slide-in-from-right-8" : "hidden") +
              " z-10 min-h-0 min-w-0 w-[clamp(370px,31vw,460px)] max-w-full shrink-0 flex-col overflow-hidden rounded-2xl border bg-card text-sm shadow-sm max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:shadow-xl"
            }
            aria-label={tUi("AI Copilot")}
          >
            <header className="flex shrink-0 items-center gap-2.5 border-b p-3">
              <Robot />
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold">{tUi("AI Copilot")}</h2>
                <p className="truncate text-xs text-muted-foreground">
                  {tUi("Workflow")} ·{" "}
                  {draft?.name || workflow.name || tUi("Agent Assist")}
                </p>
              </div>
              {action(BookOpen, tUi("Prompt templates"), () =>
                setLibrary(true),
              )}
              {action(
                Eraser,
                tUi("Clear conversation"),
                clear,
                busy || saving || !messages.length,
              )}
              {action(X, tUi("Close"), () => setOpen(false))}
            </header>
            <div
              role="log"
              ref={log}
              className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
            >
              {!messages.length && (
                <div className="mx-auto flex max-w-sm flex-col items-center gap-3 py-8 text-center">
                  <Robot />
                  <h3 className="text-lg font-semibold">
                    {tUi("How should the conversation go?")}
                  </h3>
                  <p className="leading-relaxed text-muted-foreground">
                    {tUi(
                      "Describe the goal, data to collect and team rules. I’ll draft the stages, items and validation rules for Agent Assist.",
                    )}
                  </p>
                </div>
              )}
              {messages.map((m, j) =>
                m.user ? (
                  <div
                    key={j}
                    className="ms-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-2xl bg-muted px-3.5 py-2.5 [overflow-wrap:anywhere]"
                  >
                    {m.text}
                  </div>
                ) : (
                  <div key={j} className="flex gap-2.5">
                    <Robot />
                    <div className="min-w-0 space-y-2">
                      <p
                        role={m.error ? "alert" : undefined}
                        className={
                          "whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere] " +
                          (m.error ? "text-destructive" : "")
                        }
                      >
                        {m.text}
                      </p>
                      {m.model && (
                        <p className="break-all text-xs text-muted-foreground">
                          {m.model}
                        </p>
                      )}
                    </div>
                  </div>
                ),
              )}
              {busy && (
                <div role="status" className="space-y-2">
                  <Skeleton className="h-3 w-5/6" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              )}
              {blocked && (
                <p className="text-amber-600">
                  {tUi("Finish your manual changes before asking AI Copilot.")}
                </p>
              )}
              {draft && (
                <div className="space-y-3 text-xs">
                  <b>{proposal ? tUi("Preview changes") : tUi("Draft")}</b>
                  <p className="flex items-center gap-2">
                    <Check className="size-4 text-emerald-500" />
                    {tUi("Stages")} · {draft.stages.length}　{tUi("Items")} ·{" "}
                    {items.length}　{tUi("Data slots")} ·{" "}
                    {items.filter((i) => i.type === "slot").length}
                  </p>
                  <p>{draft.description}</p>
                  {removed.map((item) => (
                    <p key={item.id} className="text-destructive">
                      − {item.label}
                    </p>
                  ))}
                  {copy && (
                    <p className="text-muted-foreground">
                      {tUi(
                        "Saving creates an inactive copy. The original workflow and its assistant stay unchanged.",
                      )}
                    </p>
                  )}
                  {issues.map((x) => (
                    <button
                      key={x.s + "-" + x.k}
                      className="flex w-full items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-left text-amber-800 dark:text-amber-300"
                      onClick={() => {
                        select({ ...x, tab: "details" });
                        if (window.innerWidth < 1024) setOpen(false);
                      }}
                    >
                      <TriangleAlert className="size-4 shrink-0" />
                      <span>
                        <b>{tUi("Configure before saving")}</b>
                        <br />
                        {x.label} → MCP
                      </span>
                    </button>
                  ))}
                  {proposal ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        data-apply-workflow
                        disabled={busy || saving || !!issues.length}
                        onClick={() => {
                          setPrevious(applied);
                          setApplied(proposal);
                          setProposal(null);
                        }}
                      >
                        <Check />
                        {tUi("Apply to draft")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || saving}
                        onClick={discard}
                      >
                        {tUi("Discard")}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <p>
                        {tUi(
                          "Save the inactive draft, then create a test agent to check the script. Try missing values and corrections.",
                        )}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          data-save-workflow
                          onClick={save}
                          disabled={
                            busy ||
                            saving ||
                            blocked ||
                            (!!copy && !can("workflows:create"))
                          }
                        >
                          <Save />
                          {copy ? tUi("Save as copy") : tUi("Save draft")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || saving}
                          onClick={() => {
                            setApplied(previous);
                            setPrevious(null);
                            select(first);
                          }}
                        >
                          <Undo2 />
                          {tUi("Undo")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            <BuilderComposer
              {...{
                open,
                library,
                setLibrary,
                groups,
                groupIcons,
                chooseTemplate,
                send,
                input,
                prompt,
                setPrompt,
                lastTemplate,
                model,
                setModel,
                busy,
                pending,
              }}
              canSelectModel={can("ai_models:read")}
              title={tUi("Workflow")}
              disabled={saving || blocked}
              id="workflow-copilot-prompt"
              placeholder={tUi("Describe the workflow or ask for a change…")}
            />
          </aside>
        )}
      </div>
    </AutomationsSectionPage>
  );
}
