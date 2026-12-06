"use client";
import { SpeechLanguageSelect } from "@/components/speech/SpeechLanguageSelect";
import { useUiText } from "@/components/i18n/use-ui-text";
import { AssistantInviteSettings } from "./AssistantInviteSettings";
import { TranslationVoiceSelector } from "@/components/tts/TranslationVoiceSelector";
import { concreteLanguage } from "@/lib/agent-assist/translation-languages.mjs";
import { languages } from "@/lib/languages";


import { useMemo, useState, useEffect, useRef, useId } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { VariableInput } from "./VariableInput";
import { FORM_COMPONENT_REGISTRY, normalizeFormDefinition } from "@/lib/forms/form-schema";
import { Separator } from "@/components/ui/separator";
import {
  IconRobot,
  IconGitBranch,
  IconBook,
  IconCalendar,
  IconCalendarTime,
  IconClock,
  IconFileText,
  IconWorld,
} from "@tabler/icons-react";

function dateInputType(mode) {
  return mode === "time" ? "time" : mode === "datetime" || mode === "datetime-local" ? "datetime-local" : "date";
}

function DateTimeStaticValueInput({ field, value, onChange }) {
  const tUi = useUiText();
  const inputRef = useRef(null);
  const inputType = dateInputType(field.props?.mode);
  const PickerIcon = inputType === "time" ? IconClock : inputType === "date" ? IconCalendar : IconCalendarTime;
  const label = inputType === "time" ? "Open time picker" : inputType === "date" ? "Open date picker" : "Open date and time picker";

  function openPicker() {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (typeof input.showPicker === "function") {
      try {
        input.showPicker();
      } catch {
        // Browser may reject showPicker when it is not triggered by direct user activation.
      }
    }
  }

  return (
    <div className="relative min-w-0">
      <Input
        ref={inputRef}
        type={inputType}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder || tUi("Value to prefill")}
        className="h-9 pr-10 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-100 dark:[&::-webkit-calendar-picker-indicator]:invert"
      />
      <button
        type="button"
        aria-label={tUi(label)}
        title={tUi(label)}
        onClick={openPicker}
        className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <PickerIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

function WorkflowDataPrefill({ config, onChange, availableVariables }) {
  const tUi = useUiText();
  const [result, setResult] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadWorkflowFields() {
      try {
        const response = await fetch(`/api/admin/workflows/${encodeURIComponent(config.workflow_id)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data.ok || !data.workflow) {
          throw new Error(data.error || "Failed to load workflow details");
        }
        const slots = (data.workflow.stages || []).flatMap((stage) =>
          (stage.items || [])
            .filter((item) => item.type === "slot" && item.slot_name)
            .map((item) => ({ ...item, stageName: stage.name })),
        );
        if (!controller.signal.aborted) setResult({ slots });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Failed to load workflow details:", error);
        setResult({ failed: true });
      }
    }
    loadWorkflowFields();
    return () => controller.abort();
  }, [config.workflow_id]);

  const selectedWorkflowSlots = result?.slots || [];
  const workflowDataConfig = config.workflow_data && typeof config.workflow_data === "object" ? config.workflow_data : {};

  function updateWorkflowDataField(slotName, patch) {
    const current = workflowDataConfig[slotName] || { source: "none", value: "" };
    const nextEntry = { ...current, ...patch };
    const nextWorkflowData = { ...workflowDataConfig };
    if (!nextEntry.source || nextEntry.source === "none") delete nextWorkflowData[slotName];
    else nextWorkflowData[slotName] = nextEntry;
    onChange({ ...config, workflow_data: nextWorkflowData });
  }

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div>
        <Label>{tUi("Workflow data prefill")}</Label>
        <p className="text-xs text-muted-foreground">{tUi("Optional values to pass from call flow client state into matching workflow slot names. Values are stored under ")}<span className="font-mono">{tUi("workflow_data")}</span>{tUi(" and only slots defined by this workflow are applied.")}</p>
      </div>
      {result === null ? (
        <Skeleton className="h-20 w-full" />
      ) : result.failed ? (
        <p role="alert" className="text-xs text-destructive">{tUi("Could not load workflow fields.")}</p>
      ) : selectedWorkflowSlots.length ? (
        <div className="space-y-3">
          {selectedWorkflowSlots.map((slot) => {
            const entry = workflowDataConfig[slot.slot_name] || { source: "none", value: "" };
            const source = entry.source || "none";
            return (
              <div key={slot.id} className="space-y-2 rounded-md border bg-background p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{slot.label || slot.slot_name}</span>
                  <Badge variant="outline" className="font-mono text-[10px]">{slot.slot_name}</Badge>
                  <Badge variant="secondary" className="text-[10px]">{slot.slot_type || tUi("text")}</Badge>
                  {slot.stageName && <Badge variant="outline" className="text-[10px]">{slot.stageName}</Badge>}
                </div>
                <div className="flex min-w-0 flex-col gap-1.5 md:flex-row md:items-start">
                  <Select value={source} onValueChange={(value) => updateWorkflowDataField(slot.slot_name, { source: value, value: value === "none" ? "" : entry.value || "" })}>
                    <SelectTrigger className="h-9 w-full md:w-[108px] md:shrink-0"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{tUi("None")}</SelectItem>
                      <SelectItem value="static">{tUi("Static")}</SelectItem>
                      <SelectItem value="variable">{tUi("Variable")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="min-w-0 flex-1">
                    {source === "variable" ? (
                      <VariableInput
                        value={entry.value || ""}
                        onChange={(value) => updateWorkflowDataField(slot.slot_name, { source: "variable", value })}
                        availableVariables={availableVariables}
                        placeholder={tUi("{{customer_name}} or {{client_state.customer.name}}")}
                        className="h-9"
                      />
                    ) : source === "static" ? (
                      <Input
                        type={slot.slot_type === "number" ? "number" : "text"}
                        value={entry.value ?? ""}
                        onChange={(e) => updateWorkflowDataField(slot.slot_name, { source: "static", value: e.target.value })}
                        placeholder={tUi("Value to prefill")}
                        className="h-9"
                      />
                    ) : (
                      <div className="flex h-9 items-center text-xs text-muted-foreground">{tUi("Leave blank")}</div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">{tUi("This workflow has no slot items with slot names.")}</div>
      )}
    </div>
  );
}

export default function AgentAssistNodeEditor({
  config = {},
  onChange,
  experimentalFeaturesEnabled = false,
  availableVariables = [],
  inheritedLanguage = null,
}) {
  const tUi = useUiText();
  const processIdInput = useId();
  const autoStartInput = useId();
  const workflowSelectId = useId();
  const [workflows, setWorkflows] = useState([]);
  const [kbCategories, setKbCategories] = useState([]);
  const [forms, setForms] = useState([]);
  const [webPages, setWebPages] = useState([]);
  const [loadingWorkflows, setLoadingWorkflows] = useState(true);
  const [loadingCategories, setLoadingCategories] = useState(true);
  const [loadingForms, setLoadingForms] = useState(true);
  const [loadingWebPages, setLoadingWebPages] = useState(true);

  const assistType = config.assist_type || "kb_articles";
  const enabled = config.enabled !== false;

  const [overrideLanguage, setOverrideLanguage] = useState("");
  const callerSetting = config.caller_language || config.language || "inherit";
  const staticLanguage = callerSetting === "inherit" ? inheritedLanguage : concreteLanguage(callerSetting) ? callerSetting : null;
  const voiceLanguage = staticLanguage || overrideLanguage;
  const voiceKey = concreteLanguage(voiceLanguage);
  const callerVoices = config.caller_translation_voices || {};

  // Load workflows on mount
  useEffect(() => {
    async function loadWorkflows() {
      try {
        const res = await fetch("/api/admin/workflows?isActive=true", {
          cache: "no-store",
        });
        const data = await res.json();
        if (data.ok && data.workflows) {
          setWorkflows(data.workflows);
        }
      } catch (err) {
        console.error("Failed to load workflows:", err);
      } finally {
        setLoadingWorkflows(false);
      }
    }
    loadWorkflows();
  }, []);

  // Load forms on mount
  useEffect(() => {
    async function loadForms() {
      try {
        const res = await fetch("/api/admin/forms?status=published", { cache: "no-store" });
        const data = await res.json();
        if (data.ok && data.forms) setForms(data.forms);
      } catch (err) {
        console.error("Failed to load forms:", err);
      } finally {
        setLoadingForms(false);
      }
    }
    loadForms();
  }, []);

  // Load active web pages on mount
  useEffect(() => {
    async function loadWebPages() {
      try {
        const res = await fetch("/api/admin/web-pages", { cache: "no-store" });
        const data = await res.json();
        if (data.ok && data.pages) setWebPages(data.pages.filter((page) => page.is_active !== false));
      } catch (err) {
        console.error("Failed to load web pages:", err);
      } finally {
        setLoadingWebPages(false);
      }
    }
    loadWebPages();
  }, []);

  // Normalize legacy Web Pages multi-select config to the canonical single web_page_id.
  useEffect(() => {
    if (assistType !== "web_pages" && assistType !== "web_page") return;
    if (!Array.isArray(config.web_page_ids) || config.web_page_ids.length === 0) return;
    const firstLegacyWebPageId = config.web_page_id || config.web_page_ids.find(Boolean) || "";
    const { web_page_ids: _legacyWebPageIds, ...nextConfig } = config;
    onChange({
      ...nextConfig,
      web_page_id: firstLegacyWebPageId,
    });
  }, [assistType, config, onChange]);

  // Load KB categories on mount
  useEffect(() => {
    async function loadCategories() {
      try {
        const res = await fetch("/api/kb-articles/categories", {
          cache: "no-store",
        });
        const data = await res.json();
        if (data.ok && data.categories) {
          setKbCategories(data.categories);
        }
      } catch (err) {
        console.error("Failed to load KB categories:", err);
      } finally {
        setLoadingCategories(false);
      }
    }
    loadCategories();
  }, []);

  function handleChange(key, value) {
    onChange({
      ...config,
      [key]: value,
    });
  }

  function getSelectedWebPageId() {
    if (config.web_page_id) return config.web_page_id;
    if (Array.isArray(config.web_page_ids)) {
      return config.web_page_ids.find(Boolean) || "";
    }
    return "";
  }

  function handleWebPageSelect(pageId) {
    const { web_page_ids: _legacyWebPageIds, ...nextConfig } = config;
    onChange({
      ...nextConfig,
      web_page_id: pageId === "all" ? "" : pageId,
    });
  }

  const selectedWorkflow = workflows.find((w) => w.id === config.workflow_id);
  const selectedWebPageId = getSelectedWebPageId();
  const selectedWebPage = webPages.find((page) => page.id === selectedWebPageId);
  const selectedForm = forms.find((form) => form.id === config.form_id);
  const selectedFormFields = useMemo(() => {
    if (!selectedForm) return [];
    const normalized = normalizeFormDefinition(selectedForm);
    return (normalized.schema?.fields || []).filter((field) =>
      FORM_COMPONENT_REGISTRY[field.type]?.data && field.variableName,
    );
  }, [selectedForm]);
  const formDataConfig = config.form_data && typeof config.form_data === "object" ? config.form_data : {};

  function updateFormDataField(variableName, patch) {
    const current = formDataConfig[variableName] || { source: "none", value: "" };
    const nextEntry = { ...current, ...patch };
    const nextFormData = { ...formDataConfig };
    if (!nextEntry.source || nextEntry.source === "none") delete nextFormData[variableName];
    else nextFormData[variableName] = nextEntry;
    onChange({ ...config, form_data: nextFormData });
  }

  function handleWorkflowSelect(value) {
    const workflowId = value === "none" ? "" : value;
    const nextConfig = { ...config, workflow_id: workflowId };
    if (!workflowId) nextConfig.workflow_data = {};
    onChange(nextConfig);
  }

  function handleFormSelect(value) {
    const formId = value === "queue" ? "" : value;
    const nextConfig = { ...config, form_id: formId };
    if (!formId) nextConfig.form_data = {};
    onChange(nextConfig);
  }

  const selectTriggerClassName = "w-full max-w-full min-w-0 overflow-hidden [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate";
  const selectContentClassName = "w-[var(--radix-select-trigger-width)] max-w-[min(var(--radix-select-trigger-width),calc(100vw-2rem))] overflow-x-hidden";
  const selectItemClassName = "max-w-full min-w-0 [&>span:last-child]:min-w-0 [&>span:last-child]:max-w-full [&>span:last-child]:truncate";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <IconRobot className="h-4 w-4" />
        <span>{tUi("Configure Agent Assist settings for this call flow")}</span>
      </div>

      {/* Enable/Disable */}
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <Label>{tUi("Enable Agent Assist")}</Label>
          <p className="text-xs text-muted-foreground">{tUi("Turn on AI-powered agent assistance for calls in this flow")}</p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => handleChange("enabled", checked)}
        />
      </div>

      <Separator />

      <AssistantInviteSettings config={config} onChange={onChange} />
      <div className="space-y-3">
        <div>
          <Label htmlFor={processIdInput}>{tUi("Offer a process during this call")}</Label>
          <Input
            id={processIdInput}
            className="mt-1"
            value={config.process_id || ""}
            placeholder={tUi("Published process ID")}
            onChange={event => handleChange("process_id", event.target.value)}
          />
        </div>
        {config.process_id && (
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={autoStartInput}>{tUi("Open the first process form automatically")}</Label>
            <Switch
              id={autoStartInput}
              checked={config.process_auto_start === true}
              onCheckedChange={value => handleChange("process_auto_start", value)}
            />
          </div>
        )}
      </div>

      {/* Assist Type Selection */}
      <div className="space-y-3">
        <Label>{tUi("Assist Type")}</Label>
        <p className="text-xs text-muted-foreground">{tUi("Choose how Agent Assist should help agents during calls")}</p>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => handleChange("assist_type", "kb_articles")}
            className={`p-4 rounded-lg border-2 text-left transition-all ${
              assistType === "kb_articles"
                ? "border-violet-500 bg-violet-500/10"
                : "border-border hover:border-muted-foreground/50"
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              <IconBook className={`h-5 w-5 ${assistType === "kb_articles" ? "text-violet-500" : "text-muted-foreground"}`} />
              <span className="font-medium">{tUi("KB Articles")}</span>
            </div>
            <p className="text-xs text-muted-foreground">{tUi("Suggest relevant knowledge base articles based on conversation context")}</p>
          </button>
          <button
            type="button"
            onClick={() => handleChange("assist_type", "workflows")}
            className={`p-4 rounded-lg border-2 text-left transition-all ${
              assistType === "workflows"
                ? "border-violet-500 bg-violet-500/10"
                : "border-border hover:border-muted-foreground/50"
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              <IconGitBranch className={`h-5 w-5 ${assistType === "workflows" ? "text-violet-500" : "text-muted-foreground"}`} />
              <span className="font-medium">{tUi("Workflows")}</span>
            </div>
            <p className="text-xs text-muted-foreground">{tUi("Guide agents through structured call workflows with stages and items")}</p>
          </button>
          <button
            type="button"
            onClick={() => handleChange("assist_type", "forms")}
            className={`p-4 rounded-lg border-2 text-left transition-all ${
              assistType === "forms"
                ? "border-violet-500 bg-violet-500/10"
                : "border-border hover:border-muted-foreground/50"
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              <IconFileText className={`h-5 w-5 ${assistType === "forms" ? "text-violet-500" : "text-muted-foreground"}`} />
              <span className="font-medium">{tUi("Forms")}</span>
            </div>
            <p className="text-xs text-muted-foreground">{tUi("Auto-open custom queue forms in the agent desktop")}</p>
          </button>
          <button
            type="button"
            onClick={() => handleChange("assist_type", "web_pages")}
            className={`p-4 rounded-lg border-2 text-left transition-all ${
              assistType === "web_pages"
                ? "border-violet-500 bg-violet-500/10"
                : "border-border hover:border-muted-foreground/50"
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              <IconWorld className={`h-5 w-5 ${assistType === "web_pages" ? "text-violet-500" : "text-muted-foreground"}`} />
              <span className="font-medium">{tUi("Web Pages")}</span>
            </div>
            <p className="text-xs text-muted-foreground">{tUi("Open selected admin web pages in the agent desktop")}</p>
          </button>
        </div>
      </div>

      <Separator />

      {/* KB Articles Options */}
      {assistType === "kb_articles" && (
        <div className="space-y-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <IconBook className="h-4 w-4 text-violet-500" />{tUi("KB Articles Settings")}</div>

          {/* KB Category */}
          <div className="space-y-2">
            <Label>{tUi("KB Category (Optional)")}</Label>
            <p className="text-xs text-muted-foreground mb-2">{tUi("Filter suggestions to a specific category")}</p>
            {loadingCategories ? (
              <Skeleton className="h-10 w-full" />
            ) : (
              <Select
                value={config.kb_category || "all"}
                onValueChange={(value) => handleChange("kb_category", value === "all" ? "" : value)}
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue placeholder={tUi("All categories")} />
                </SelectTrigger>
                <SelectContent className={selectContentClassName}>
                  <SelectItem value="all" className={selectItemClassName}>{tUi("All categories")}</SelectItem>
                  {kbCategories.map((cat) => (
                    <SelectItem key={cat.id || cat.name || cat} value={cat.id || cat.name || cat} className={selectItemClassName}>
                      {cat.name || cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Auto-suggest */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Auto-suggest Articles")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Automatically suggest relevant articles based on conversation")}</p>
            </div>
            <Switch
              checked={config.kb_auto_suggest !== false}
              onCheckedChange={(checked) => handleChange("kb_auto_suggest", checked)}
            />
          </div>

          {/* Max Suggestions */}
          <div className="space-y-2">
            <Label>{tUi("Max Suggestions")}</Label>
            <p className="text-xs text-muted-foreground">{tUi("Maximum number of articles to suggest at once")}</p>
            <Input
              type="number"
              min={1}
              max={10}
              value={config.kb_max_suggestions || 3}
              onChange={(e) => handleChange("kb_max_suggestions", parseInt(e.target.value) || 3)}
              className="w-24"
            />
          </div>
        </div>
      )}



      {/* Forms Options */}
      {assistType === "forms" && (
        <div className="space-y-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <IconFileText className="h-4 w-4 text-violet-500" />{tUi("Forms Settings")}</div>
          <div className="space-y-2">
            <Label>{tUi("Primary form")}</Label>
            <p className="text-xs text-muted-foreground mb-2">{tUi("Select one published form; queue-assigned auto-open forms can also appear.")}</p>
            {loadingForms ? (
              <Skeleton className="h-10 w-full" />
            ) : (
              <Select
                value={config.form_id || "queue"}
                onValueChange={handleFormSelect}
              >
                <SelectTrigger className={selectTriggerClassName}>
                  <SelectValue placeholder={tUi("Use queue-assigned forms")} />
                </SelectTrigger>
                <SelectContent className={selectContentClassName}>
                  <SelectItem value="queue" className={selectItemClassName}>{tUi("Use queue-assigned forms")}</SelectItem>
                  {forms.map((form) => (
                    <SelectItem key={form.id} value={form.id} className={selectItemClassName}>{form.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {selectedForm ? (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
              <div>
                <Label>{tUi("Form data prefill")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Optional values to pass into the selected Agent Assist form. Values are keyed by each field variable name.")}</p>
              </div>
              {selectedFormFields.length ? (
                <div className="space-y-3">
                  {selectedFormFields.map((field) => {
                    const entry = formDataConfig[field.variableName] || { source: "none", value: "" };
                    const source = entry.source || "none";
                    return (
                      <div key={field.id} className="space-y-2 rounded-md border bg-background p-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 truncate text-sm font-medium">{field.label || field.id}</span>
                          <Badge variant="outline" className="font-mono text-[10px]">{field.variableName}</Badge>
                          <Badge variant="secondary" className="text-[10px]">{field.type}</Badge>
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5 md:flex-row md:items-start">
                          <Select value={source} onValueChange={(value) => updateFormDataField(field.variableName, { source: value, value: value === "none" ? "" : entry.value || "" })}>
                            <SelectTrigger className="h-9 w-full md:w-[108px] md:shrink-0"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">{tUi("None")}</SelectItem>
                              <SelectItem value="static">{tUi("Static")}</SelectItem>
                              <SelectItem value="variable">{tUi("Variable")}</SelectItem>
                            </SelectContent>
                          </Select>
                          <div className="min-w-0 flex-1">
                            {source === "variable" ? (
                              <VariableInput
                                value={entry.value || ""}
                                onChange={(value) => updateFormDataField(field.variableName, { source: "variable", value })}
                                availableVariables={availableVariables}
                                placeholder={tUi("{{customer_name}} or {{client_state.customer.name}}")}
                                className="h-9"
                              />
                            ) : source === "static" ? (
                              field.type === "switch" ? (
                                <div className="flex h-9 items-center gap-2">
                                  <Switch checked={entry.value === true || entry.value === "true"} onCheckedChange={(checked) => updateFormDataField(field.variableName, { source: "static", value: checked })} />
                                  <span className="text-xs text-muted-foreground">{entry.value === true || entry.value === "true" ? tUi("true") : tUi("false")}</span>
                                </div>
                              ) : (
                                field.type === "datetime" ? (
                                  <DateTimeStaticValueInput
                                    field={field}
                                    value={entry.value}
                                    onChange={(value) => updateFormDataField(field.variableName, { source: "static", value })}
                                  />
                                ) : (
                                  <Input
                                    type={field.type === "slider" ? "number" : "text"}
                                    value={entry.value ?? ""}
                                    onChange={(e) => updateFormDataField(field.variableName, { source: "static", value: e.target.value })}
                                    placeholder={tUi("Value to prefill")}
                                    className="h-9"
                                  />
                                )
                              )
                            ) : (
                              <div className="flex h-9 items-center text-xs text-muted-foreground">{tUi("Leave blank")}</div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">{tUi("This form has no data fields with variable names.")}</div>
              )}
            </div>
          ) : null}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Auto-open forms")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Open selected and queue-assigned forms when the interaction appears.")}</p>
            </div>
            <Switch
              checked={config.auto_open_forms !== false}
              onCheckedChange={(checked) => handleChange("auto_open_forms", checked)}
            />
          </div>
        </div>
      )}

      {/* Web Pages Options */}
      {assistType === "web_pages" && (
        <div className="space-y-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <IconWorld className="h-4 w-4 text-violet-500" />{tUi("Web Pages Settings")}</div>
          <div className="space-y-2">
            <Label>{tUi("Web page")}</Label>
            <p className="text-xs text-muted-foreground mb-2">{tUi("Select one active web page to show for this interaction. Leave empty to show all active web pages.")}</p>
            {loadingWebPages ? (
              <Skeleton className="h-10 w-full" />
            ) : webPages.length === 0 ? (
              <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">{tUi("No active web pages configured in Admin → Web Pages.")}</div>
            ) : (
              <>
                <Select
                  value={selectedWebPageId || "all"}
                  onValueChange={handleWebPageSelect}
                >
                  <SelectTrigger className={selectTriggerClassName}>
                    <SelectValue placeholder={tUi("All active web pages")} />
                  </SelectTrigger>
                  <SelectContent className={selectContentClassName}>
                    <SelectItem value="all" className={selectItemClassName}>
                      <span className="text-muted-foreground">{tUi("All active web pages")}</span>
                    </SelectItem>
                    {webPages.map((page) => (
                      <SelectItem key={page.id} value={page.id} className={selectItemClassName}>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate">{page.name}</span>
                          {page.icon && <Badge variant="outline" className="shrink-0 text-[10px]">{page.icon}</Badge>}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedWebPage && (
                  <div className="mt-2 rounded-md bg-muted p-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-sm font-medium">{selectedWebPage.name}</span>
                      {selectedWebPage.icon && <Badge variant="outline" className="shrink-0 text-[10px]">{selectedWebPage.icon}</Badge>}
                    </div>
                    {selectedWebPage.description && (
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{selectedWebPage.description}</p>
                    )}
                    <p className="mt-1 truncate text-xs text-muted-foreground">{selectedWebPage.url}</p>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Workflow Options */}
      {assistType === "workflows" && (
        <div className="space-y-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <IconGitBranch className="h-4 w-4 text-violet-500" />{tUi("Workflow Settings")}</div>

          {/* Workflow Selection */}
          <div className="space-y-2">
            <Label htmlFor={workflowSelectId}>{tUi("Workflow")}</Label>
            <p className="text-xs text-muted-foreground mb-2">{tUi("Select a workflow to guide agents through this call")}</p>
            {loadingWorkflows ? (
              <Skeleton className="h-10 w-full" />
            ) : (
              <Select
                value={config.workflow_id || "none"}
                onValueChange={handleWorkflowSelect}
              >
                <SelectTrigger id={workflowSelectId} className={selectTriggerClassName}>
                  <SelectValue placeholder={tUi("Select a workflow...")} />
                </SelectTrigger>
                <SelectContent className={selectContentClassName}>
                  <SelectItem value="none" className={selectItemClassName}>
                    <span className="text-muted-foreground">{tUi("No workflow")}</span>
                  </SelectItem>
                  {workflows.map((workflow) => (
                    <SelectItem key={workflow.id} value={workflow.id} className={selectItemClassName}>
                      <div className="flex min-w-0 items-center gap-2">
                        <IconGitBranch className="h-4 w-4 shrink-0" />
                        <span className="min-w-0 truncate">{workflow.name}</span>
                        {workflow.category && (
                          <Badge variant="secondary" className="ml-1 shrink-0 text-xs">
                            {workflow.category}
                          </Badge>
                        )}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {selectedWorkflow && (
              <div className="mt-2 rounded-md bg-muted p-3">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{selectedWorkflow.name}</span>
                  <div className="flex shrink-0 gap-2">
                    <Badge variant="outline">{selectedWorkflow.stages_count || 0}{tUi(" stages")}</Badge>
                    <Badge variant="outline">{selectedWorkflow.items_count || 0}{tUi(" items")}</Badge>
                  </div>
                </div>
                {selectedWorkflow.description && (
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                    {selectedWorkflow.description}
                  </p>
                )}
              </div>
            )}
          </div>

          {selectedWorkflow && (
            <WorkflowDataPrefill
              key={selectedWorkflow.id}
              config={config}
              onChange={onChange}
              availableVariables={availableVariables}
            />
          )}

          {/* Auto-start */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Auto-start on Answer")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Automatically start workflow tracking when call is answered")}</p>
            </div>
            <Switch
              checked={config.auto_start !== false}
              onCheckedChange={(checked) => handleChange("auto_start", checked)}
            />
          </div>

          {/* Show Suggestions */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Show AI Suggestions")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Display AI-powered suggestions to agents during the call")}</p>
            </div>
            <Switch
              checked={config.show_suggestions !== false}
              onCheckedChange={(checked) => handleChange("show_suggestions", checked)}
            />
          </div>

          {/* Show expanded stages */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Show expanded stages")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Open all workflow stages in Agent Assist and scroll to items as they update")}</p>
            </div>
            <Switch
              checked={config.show_expanded_stages === true}
              onCheckedChange={(checked) => handleChange("show_expanded_stages", checked)}
            />
          </div>

          {/* Auto-detect Completion */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Auto-detect Item Completion")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Automatically mark workflow items as complete based on conversation")}</p>
            </div>
            <Switch
              checked={config.auto_detect_completion !== false}
              onCheckedChange={(checked) => handleChange("auto_detect_completion", checked)}
            />
          </div>

          {/* Intent Recognition */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Enable Intent Recognition")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Detect intent for finalized transcription messages")}</p>
            </div>
            <Switch
              checked={config.enable_intent_recognition === true}
              onCheckedChange={(checked) => handleChange("enable_intent_recognition", checked)}
            />
          </div>

          {/* Sentiment Analysis */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Enable Sentiment Analysis")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Analyze sentiment for finalized transcription messages")}</p>
            </div>
            <Switch
              checked={config.enable_sentiment_analysis === true}
              onCheckedChange={(checked) => handleChange("enable_sentiment_analysis", checked)}
            />
          </div>

          {/* STT Confidence display */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Enable STT Confidence")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Show speech-to-text confidence badges in the agent UI")}</p>
            </div>
            <Switch
              checked={config.enable_stt_confidence !== false}
              onCheckedChange={(checked) => handleChange("enable_stt_confidence", checked)}
            />
          </div>

          {/* LLM Confidence display */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>{tUi("Enable LLM Confidence")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Show LLM extraction confidence badges in the agent UI")}</p>
            </div>
            <Switch
              checked={config.enable_llm_confidence !== false}
              onCheckedChange={(checked) => handleChange("enable_llm_confidence", checked)}
            />
          </div>

          {/* Online Translation — experimental, gated per user account */}
          {experimentalFeaturesEnabled && (
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>{tUi("Enable online translation")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Translate live transcriptions between caller and agent")}</p>
              </div>
              <Switch
                checked={config.enable_translation === true}
                onCheckedChange={(checked) => handleChange("enable_translation", checked)}
              />
            </div>
          )}

          {/* Auto-send TTS — experimental, gated per user account */}
          {experimentalFeaturesEnabled && config.enable_translation === true && (
            <div className="space-y-2">
              <Label htmlFor="assist-caller-language">{tUi("Caller language")}</Label>
              <SpeechLanguageSelect id="assist-caller-language" label={tUi("Caller language")} value={callerSetting}
                modes={[{value:"inherit", label:tUi("Use call flow / STT language")}, {value:"auto", label:tUi("Auto-detect")}]}
                options={languages.filter(l => !["auto", "multi"].includes(l.code)).map(l => ({value:l.code, label:l.name, flag:l.flag}))}
                onChange={value => handleChange("caller_language", value)} />
              {!staticLanguage && <div className="grid gap-2">
                <Label htmlFor="voice-override-language">{tUi("Voice override language")}</Label>
                <SpeechLanguageSelect id="voice-override-language" label={tUi("Voice override language")} value={overrideLanguage}
                  modes={[{value:"", label:tUi("Automatic")}]}
                  options={languages.filter(l => concreteLanguage(l.code)).map(l => ({
                    value:l.code, label:l.name + (callerVoices[concreteLanguage(l.code)] ? " ✓" : ""), flag:l.flag,
                  }))}
                  onChange={setOverrideLanguage} />
              </div>}
              <TranslationVoiceSelector id="caller-translation-voice" label={tUi("Caller translation voice")} language={voiceLanguage}
                voiceApiKeyRef={config.caller_translation_voice_api_key_refs?.[voiceKey]}
                onVoiceApiKeyRefChange={ref => handleChange("caller_translation_voice_api_key_refs", {...config.caller_translation_voice_api_key_refs, [voiceKey]:ref})}
                value={callerVoices[voiceKey]} onChange={voice => {
                  const next = {...callerVoices};
                  if (voice) next[voiceKey] = voice; else delete next[voiceKey];
                  handleChange("caller_translation_voices", next);
                }} />
              <p className="text-xs text-muted-foreground">{tUi("The agent language comes from the agent's speech language in their profile. Configure the streaming STT model to support both languages.")}</p>
            </div>
          )}
          {experimentalFeaturesEnabled && (
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>{tUi("Auto send response")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Automatically speak translated text in the opposite call leg")}</p>
              </div>
              <Switch
                checked={config.auto_send_response === true}
                onCheckedChange={(checked) => handleChange("auto_send_response", checked)}
                disabled={!config.enable_translation}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
