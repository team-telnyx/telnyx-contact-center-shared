"use client";

import { useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import {
  identifierRules,
  withIdentifierMask,
} from "@/lib/agent-assist/identifier-format.mjs";
import { notify } from "@/components/ToastNotify";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { IconPlus, IconX } from "@tabler/icons-react";

const SLOT_TYPES = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "select", label: "Select (options)" },
  { value: "boolean", label: "Yes/No" },
];

const ITEM_TYPES = [
  {
    value: "action",
    label: "Action",
    description: "Agent must perform this action",
  },
  {
    value: "question",
    label: "Question",
    description: "Agent must ask this question",
  },
  {
    value: "topic",
    label: "Topic",
    description: "Topic to cover in conversation",
  },
  {
    value: "slot",
    label: "Data Slot",
    description: "Data to collect from customer",
  },
];

const COMPLETION_TRIGGERS = [
  {
    value: "agent",
    label: "Agent",
    description: "Completed when agent addresses it",
  },
  {
    value: "customer",
    label: "Customer",
    description: "Completed when customer responds",
  },
  {
    value: "either",
    label: "Either",
    description: "Completed when either party addresses it",
  },
];

// Predefined hint colors for variety (border + text only, no background)
const HINT_COLORS = [
  { border: "border-blue-500", text: "text-blue-500" },
  { border: "border-green-500", text: "text-green-500" },
  { border: "border-purple-500", text: "text-purple-500" },
  { border: "border-orange-500", text: "text-orange-500" },
  { border: "border-pink-500", text: "text-pink-500" },
  { border: "border-cyan-500", text: "text-cyan-500" },
  { border: "border-amber-500", text: "text-amber-500" },
  { border: "border-indigo-500", text: "text-indigo-500" },
];

function getHintColor(index) {
  return HINT_COLORS[index % HINT_COLORS.length];
}

export function OptionBadges({ options, onChange, validate }) {
  const tUi = useUiText();
  const [draft, setDraft] = useState("");
  function add() {
    const value = draft.trim();
    if (!value) return;
    if (options.includes(value)) {
      notify({
        title: "Duplicate option",
        description: "This option already exists",
        variant: "error",
      });
      return;
    }
    const next = [...options, value];
    try {
      validate?.(next);
      onChange(next);
      setDraft("");
    } catch (error) {
      notify({
        title: "Invalid option",
        description: error.message,
        variant: "error",
      });
    }
  }
  return (
    <>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((option, index) => {
            const color = getHintColor(index);
            return (
              <Badge
                key={option}
                variant="outline"
                className={cn(
                  "flex max-w-full items-center gap-1 pr-1 border-2",
                  color.border,
                  color.text,
                )}
              >
                <span className="whitespace-normal break-words min-w-0">
                  {option}
                </span>
                {onChange && (
                  <button
                    type="button"
                    aria-label={tUi("Remove {value0}", { value0: option })}
                    className={cn(
                      "ml-1 rounded-full p-0.5 transition-colors hover:bg-destructive hover:text-destructive-foreground",
                      color.text,
                    )}
                    onClick={() =>
                      onChange(options.filter((v) => v !== option))
                    }
                  >
                    <IconX className="size-3" />
                  </button>
                )}
              </Badge>
            );
          })}
        </div>
      )}
      {onChange && (
        <div className="flex items-center gap-2">
          <Input
            aria-label={tUi("Add an option...")}
            placeholder={tUi("Add an option...")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button
            type="button"
            aria-label={tUi("Add option")}
            variant="outline"
            size="sm"
            onClick={add}
            disabled={!draft.trim()}
          >
            <IconPlus className="size-4" />
          </Button>
        </div>
      )}
    </>
  );
}

export function WorkflowRowText({ title, subtitle }) {
  return (
    <span className="min-w-0 flex-1 text-left">
      <span className="block truncate text-sm font-medium" title={title}>
        {title}
      </span>
      {subtitle && (
        <span
          className="block truncate text-xs text-muted-foreground"
          title={subtitle}
        >
          {subtitle}
        </span>
      )}
    </span>
  );
}

export default function WorkflowItemFields({
  form,
  itemId,
  setForm,
  children,
}) {
  const tUi = useUiText();
  const [newHint, setNewHint] = useState("");
  const readOnly = !setForm;
  const prefix = readOnly ? "preview-" : "";

  function addHint() {
    if (!newHint.trim()) return;
    if (form.hints.includes(newHint.trim())) {
      notify({
        title: "Duplicate hint",
        description: "This hint already exists",
        variant: "error",
      });
      return;
    }
    setForm((f) => ({
      ...f,
      hints: [...f.hints, newHint.trim()],
    }));
    setNewHint("");
  }

  function removeHint(hintToRemove) {
    setForm((f) => ({
      ...f,
      hints: f.hints.filter((h) => h !== hintToRemove),
    }));
  }

  const isSlotType = form.type === "slot";
  const showOptions = isSlotType && form.slot_type === "select";

  return (
    <div className="min-w-0 space-y-6 p-4" data-workflow-item-fields>
      {/* Basic Info Section */}
      <div className="space-y-4">
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          {tUi("Basic Info")}
        </h4>

        <div className="space-y-2">
          <Label htmlFor={prefix + "item-type"}>{tUi("Type")}</Label>
          <Select
            disabled={readOnly}
            value={form.type}
            onValueChange={(value) => setForm((f) => ({ ...f, type: value }))}
          >
            <SelectTrigger
              className="max-w-full disabled:opacity-100"
              id={prefix + "item-type"}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ITEM_TYPES.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  <div className="flex flex-col">
                    <span>{tUi(t.label)}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {tUi(ITEM_TYPES.find((t) => t.value === form.type)?.description)}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor={prefix + "item-label"}>{tUi("Label")}</Label>
          <Input
            readOnly={readOnly}
            id={prefix + "item-label"}
            value={form.label}
            onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
            placeholder={tUi("e.g., Verify customer identity")}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={prefix + "item-description"}>
            {tUi("Description")}
          </Label>
          <Textarea
            readOnly={readOnly}
            className={readOnly ? "[field-sizing:content]" : undefined}
            id={prefix + "item-description"}
            value={form.description}
            onChange={(e) =>
              setForm((f) => ({ ...f, description: e.target.value }))
            }
            placeholder={tUi("Additional context for the agent...")}
            rows={2}
          />
        </div>

        <div className="flex items-center justify-between py-2">
          <div className="space-y-0.5">
            <Label htmlFor={prefix + "item-required"}>{tUi("Required")}</Label>
            <p className="text-xs text-muted-foreground">
              {tUi("Agent must complete this item")}
            </p>
          </div>
          <Switch
            disabled={readOnly}
            className="disabled:opacity-100"
            id={prefix + "item-required"}
            checked={form.is_required}
            onCheckedChange={(checked) =>
              setForm((f) => ({ ...f, is_required: checked }))
            }
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={prefix + "completion-trigger"}>
            {tUi("Completion Trigger")}
          </Label>
          <Select
            disabled={readOnly}
            value={form.completion_trigger}
            onValueChange={(value) =>
              setForm((f) => ({ ...f, completion_trigger: value }))
            }
          >
            <SelectTrigger
              className="max-w-full disabled:opacity-100"
              id={prefix + "completion-trigger"}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COMPLETION_TRIGGERS.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  <div className="flex flex-col">
                    <span>{tUi(t.label)}</span>
                    <span className="text-xs text-muted-foreground">
                      {tUi(t.description)}
                    </span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {tUi("Who needs to speak for this item to be marked complete")}
          </p>
        </div>
      </div>

      {/* Prompt Hints Section */}
      <div className="space-y-4 border-t pt-4">
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          {tUi("Prompt Hints")}
        </h4>
        <p className="text-xs text-muted-foreground -mt-2">
          {tUi(
            "Keywords or phrases to help AI detect when this item is completed",
          )}
        </p>

        {/* Current hints as colored badges */}
        {form.hints.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {form.hints.map((hint, index) => {
              const color = getHintColor(index);
              return (
                <Badge
                  key={hint}
                  variant="outline"
                  className={cn(
                    "flex max-w-full items-start gap-1 whitespace-normal break-words pr-1 text-left leading-relaxed border-2",
                    color.border,
                    color.text,
                  )}
                >
                  <span className="min-w-0 flex-1 break-words">{hint}</span>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => removeHint(hint)}
                      className={cn(
                        "ml-1 shrink-0 rounded-full p-0.5 transition-colors hover:bg-destructive hover:text-destructive-foreground",
                        color.text,
                      )}
                    >
                      <IconX className="size-3" />
                    </button>
                  )}
                </Badge>
              );
            })}
          </div>
        )}

        {/* Add new hint */}
        {!readOnly && (
          <div className="flex items-center gap-2">
            <Input
              readOnly={readOnly}
              value={newHint}
              onChange={(e) => setNewHint(e.target.value)}
              placeholder={tUi("Add a hint...")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addHint();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addHint}
              disabled={!newHint.trim()}
            >
              <IconPlus className="size-4" />
            </Button>
          </div>
        )}
      </div>

      {/* Slot Configuration Section - Only visible when type is "slot" */}
      {isSlotType && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {tUi("Slot Configuration")}
          </h4>

          <div className="space-y-2">
            <Label htmlFor={prefix + "slot-name"}>{tUi("Slot Name")}</Label>
            <Input
              readOnly={readOnly}
              id={prefix + "slot-name"}
              value={form.slot_name}
              onChange={(e) =>
                setForm((f) => ({ ...f, slot_name: e.target.value }))
              }
              placeholder={tUi("e.g., customer_name, account_number")}
            />
            <p className="text-xs text-muted-foreground">
              {tUi(
                "Identifier used to store the collected value (use snake_case)",
              )}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor={prefix + "slot-type"}>{tUi("Data Type")}</Label>
            <Select
              disabled={readOnly}
              value={form.slot_type}
              onValueChange={(value) =>
                setForm((f) => ({ ...f, slot_type: value }))
              }
            >
              <SelectTrigger
                className="max-w-full disabled:opacity-100"
                id={prefix + "slot-type"}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SLOT_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {tUi(t.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* Options Section - Only visible when slot_type is "select" */}
      {showOptions && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {tUi("Options")}
          </h4>
          <p className="text-xs text-muted-foreground -mt-2">
            {tUi("Customer must choose one of these options")}
          </p>

          <OptionBadges
            key={itemId}
            options={form.slot_options}
            onChange={
              readOnly
                ? undefined
                : (slot_options) => setForm((f) => ({ ...f, slot_options }))
            }
          />
        </div>
      )}

      {/* Validation Section - Only visible when type is "slot" */}
      {isSlotType && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {tUi("Validation Instructions")}
          </h4>

          <div className="space-y-2">
            {form.slot_type === "text" && (
              <>
                <Label htmlFor={prefix + "identifier-mask"}>
                  {tUi("Identifier format (optional)")}
                </Label>
                <Input
                  readOnly={readOnly}
                  id={prefix + "identifier-mask"}
                  placeholder="AA-####"
                  maxLength={512}
                  value={identifierRules(form.slot_validation).mask}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      slot_validation: withIdentifierMask(
                        e.target.value,
                        identifierRules(f.slot_validation).instructions,
                      ),
                    }))
                  }
                />
                <p className="text-xs text-muted-foreground">
                  {tUi(
                    "Adaptive workflows can accept exact identifiers. Use A for uppercase, a for lowercase, # for a digit and X for a letter or digit. Separate formats with |. Additional validation instructions require review.",
                  )}
                </p>
              </>
            )}
            <Textarea
              readOnly={readOnly}
              className={readOnly ? "[field-sizing:content]" : undefined}
              id={prefix + "slot-validation"}
              value={identifierRules(form.slot_validation).instructions}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  slot_validation: withIdentifierMask(
                    identifierRules(f.slot_validation).mask,
                    e.target.value,
                  ),
                }))
              }
              placeholder={tUi(
                "Instructions for the AI on how to validate/format this data.\n\nExamples:\n- Format as MM/DD/YYYY\n- Must be a valid US phone number (+1...)\n- Accept full name with at least first and last name",
              )}
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              {tUi(
                "LLM instructions for validating and formatting the captured value",
              )}
            </p>
          </div>

          {children}
        </div>
      )}
    </div>
  );
}
