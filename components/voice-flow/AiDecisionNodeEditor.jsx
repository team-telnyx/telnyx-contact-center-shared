"use client";
import { useEffect, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export default function AiDecisionNodeEditor({
  config = {},
  onChange,
  queues = [],
  skills: providedSkills,
  flowKind = "call",
  contextPaths = [],
}) {
  const tUi = useUiText();
  const [loadedSkills, setSkills] = useState(null),
    [error, setError] = useState(false);
  const skills = providedSkills ?? loadedSkills;
  useEffect(() => {
    if (providedSkills) return;
    const c = new AbortController();
    fetch("/api/admin/skills?active=true&pageSize=1000", { signal: c.signal })
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then((d) => setSkills(d.items || []))
      .catch((e) => {
        if (e.name !== "AbortError") setError(true);
      });
    return () => c.abort();
  }, [providedSkills]);
  const update = (key, value) => onChange({ ...config, [key]: value });
  const allowed = config.allowed_queue_ids || [];
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        {flowKind !== "call"
          ? tUi(
              "Use the context field to pass the information needed to select a queue, priority and skills.",
            )
          : tUi(
              "Telnyx Decision Models selects from the queues and skills below. The handoff brief is available immediately; conversation messages are included when available.",
            )}
      </p>
      <div className="space-y-2">
        <Label htmlFor="decision-instructions">
          {tUi("Routing instructions")}
        </Label>
        <Textarea
          id="decision-instructions"
          rows={5}
          value={config.instructions || ""}
          onChange={(e) => update("instructions", e.target.value)}
          placeholder={tUi(
            "Describe which team should handle each kind of request.",
          )}
        />
      </div>
      <div className="space-y-2">
        <Label>{tUi("Allowed queues")}</Label>
        {queues.map((q) => (
          <label
            key={q.id}
            className="flex items-start gap-2 rounded-md border p-3"
          >
            <Checkbox
              checked={allowed.includes(q.id)}
              onCheckedChange={(checked) =>
                onChange({
                  ...config,
                  allowed_queue_ids: checked
                    ? [...allowed, q.id]
                    : allowed.filter((id) => id !== q.id),
                  fallback_queue_id:
                    !checked && config.fallback_queue_id === q.id
                      ? ""
                      : config.fallback_queue_id,
                })
              }
            />
            <span className="text-sm">
              {q.display_name || q.name}
              <span className="block text-xs text-muted-foreground">
                {q.routing_strategy || q.description || q.name}
              </span>
            </span>
          </label>
        ))}
      </div>
      <div className="space-y-2">
        <Label>{tUi("Fallback queue")}</Label>
        <Select
          value={config.fallback_queue_id || ""}
          onValueChange={(v) => update("fallback_queue_id", v)}
        >
          <SelectTrigger>
            <SelectValue placeholder={tUi("Select an allowed queue")} />
          </SelectTrigger>
          <SelectContent>
            {queues
              .filter((q) => allowed.includes(q.id))
              .map((q) => (
                <SelectItem key={q.id} value={q.id}>
                  {q.display_name || q.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        {!config.fallback_queue_id && (
          <p className="text-xs text-destructive">
            {tUi("Choose a fallback queue before using this node.")}
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="decision-priority">{tUi("Fallback priority")}</Label>
          <Input
            id="decision-priority"
            type="number"
            min={1}
            max={5}
            value={config.fallback_priority ?? 3}
            onChange={(e) =>
              update("fallback_priority", Number(e.target.value))
            }
          />
        </div>
        <div>
          <Label htmlFor="decision-timeout">{tUi("Timeout (ms)")}</Label>
          <Input
            id="decision-timeout"
            type="number"
            min={250}
            max={8000}
            value={config.timeout_ms ?? 5000}
            onChange={(e) => update("timeout_ms", Number(e.target.value))}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label>{tUi("Allowed skills")}</Label>
        {error ? (
          <p className="text-sm text-destructive">
            {tUi("Could not load skills. Reopen the node to retry.")}
          </p>
        ) : skills === null ? (
          <>
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </>
        ) : skills.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {tUi("No active skills configured.")}
          </p>
        ) : (
          skills.map((s) => {
            const selected = (config.allowed_skills || []).find(
              (v) => v.name === s.name,
            );
            return (
              <div
                className="flex items-center gap-2 rounded-md border p-2"
                key={s.id}
              >
                <Checkbox
                  aria-label={s.name}
                  checked={Boolean(selected)}
                  onCheckedChange={(checked) =>
                    update(
                      "allowed_skills",
                      checked
                        ? [
                            ...(config.allowed_skills || []),
                            { name: s.name, proficiency: 1 },
                          ]
                        : (config.allowed_skills || []).filter(
                            (v) => v.name !== s.name,
                          ),
                    )
                  }
                />
                <span className="flex-1 text-sm">{s.name}</span>
                {selected && (
                  <Input
                    className="w-16"
                    type="number"
                    min={1}
                    max={5}
                    aria-label={tUi("Minimum proficiency")}
                    value={selected.proficiency}
                    onChange={(e) =>
                      update(
                        "allowed_skills",
                        config.allowed_skills.map((v) =>
                          v.name === s.name
                            ? { ...v, proficiency: Number(e.target.value) }
                            : v,
                        ),
                      )
                    }
                  />
                )}
              </div>
            );
          })
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="decision-context">
          {tUi("Additional context (optional)")}
        </Label>
        <Textarea
          id="decision-context"
          value={config.context || ""}
          onChange={(e) => update("context", e.target.value)}
          placeholder={
            flowKind === "process"
              ? "{{ticket.summary}}"
              : "{{conversation_summary}}"
          }
        />
        {contextPaths.length > 0 && (
          <SearchableSelect
            aria-label={tUi("Insert case field")}
            placeholder={tUi("Insert case field")}
            searchPlaceholder={tUi("Type to filter…")}
            emptyText={tUi("No results")}
            options={contextPaths.map((path) => ({ value: path, label: path }))}
            onChange={(path) =>
              update(
                "context",
                [config.context, `{{${path}}}`].filter(Boolean).join(" "),
              )
            }
          />
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="decision-variable">{tUi("Result variable")}</Label>
        <Input
          id="decision-variable"
          value={config.resultVariable || "ai_decision"}
          onChange={(e) => update("resultVariable", e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {flowKind !== "call"
            ? tUi(
                "The result variable contains the queue, priority, skills and decision status. Connect both Decision and Fallback outputs.",
              )
            : tUi(
                "Use this variable in Enqueue Call to apply queue_name, call_priority and required_skills. Connect both Decision and Fallback outputs.",
              )}
        </p>
      </div>
    </div>
  );
}
