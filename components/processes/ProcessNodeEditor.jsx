"use client";
import { useEffect, useId, useState } from "react";
import { IconChevronRight } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import AiDecisionNodeEditor from "@/components/voice-flow/AiDecisionNodeEditor";
import AIModels from "@/components/assistants/AIModels";
import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";

import {
  Choice,
  MultiChoice,
  SchemaFields,
  MappingFields,
  PathChoice,
  optionsOf,
  setting,
  emptySchema,
} from "./ProcessFieldControls";
import {
  caseFieldSchemas,
  schemaPaths,
} from "@/lib/processes/authoring-fields.mjs";
import { writePath } from "@/lib/processes/catalog.mjs";
import { SchemaValue } from "@/components/assistants/AssistantSchemaFields";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiText } from "@/components/i18n/use-ui-text";
import { FORM_COMPONENT_REGISTRY } from "@/lib/forms/form-schema";
const titles = {
  limit: "Maximum repeats",
  waitPath: "Wait ID variable",
  allowedFlows: "Allowed parent flows",
  progressType: "Progress event type",
  progressSchema: "Progress result schema",
  progressMap: "Progress field mapping",
  pollConnection: "Polling connection (optional)",
  pollField: "Completion flag field",
  pollEquals: "Completion flag value",
  pollSeconds: "Polling interval (seconds)",
  pollResultPath: "Polling result field",
  binding: "Approved MCP binding",
  childId: "Callable App Flow",
  resultMap: "Child variable mapping",
  status: "Business status",
  field: "Case field",
  equals: "Expected value",
  processId: "Published process",
  connection: "Integration connection",
  principal: "Integration identity",
  eventType: "Expected event type",
  timeoutHours: "Execution timeout (hours)",
  inputSchema: "Start input schema",
  outputSchema: "Result schema",
  inputMap: "Input mapping",
  outputMap: "Output mapping",
  sources: "Launch sources",
  skills: "Required skills",
  instructions: "Model instructions",
  priority: "Priority",
};
const settings = {
  process_rework: ["limit"],
  return_process_result: ["processId", "eventType", "waitPath", "inputMap"],
  process_mcp: ["binding", "inputMap", "outputSchema", "outputMap"],
  process_child: [
    "childId",
    "inputMap",
    "resultMap",
    "outputSchema",
    "outputMap",
  ],
  process_start: ["inputSchema", "sources", "allowedFlows"],
  process_status: ["status"],
  process_branch: ["field", "equals"],
  process_form: ["priority", "skills"],
  process_wait: [
    "principal",
    "eventType",
    "progressType",
    "progressSchema",
    "progressMap",
    "connection",
    "pollConnection",
    "pollField",
    "pollEquals",
    "pollResultPath",
    "pollSeconds",
    "timeoutHours",
    "inputMap",
    "outputSchema",
    "outputMap",
  ],
  process_request: ["connection", "inputMap", "outputSchema", "outputMap"],
  process_inference: ["instructions", "inputMap", "outputSchema", "outputMap"],
  start_process: ["processId", "inputMap"],
};
const sourceTypes = {
  forms: "Forms",
  assist: "Agent Assist",
  api: "API",
  flow: "Call & App Flows",
};
const bounds = {
  limit: [1, 100],
  priority: [0, 100],
  timeoutHours: [0.01, 2160],
  pollSeconds: [10, 86400],
};
function PropertyField({ label, control: Control = Input, ...props }) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="mt-1">
        <Control id={id} {...props} />
      </div>
    </div>
  );
}

function PropertyCheckbox({ label, checked, onCheckedChange }) {
  const id = useId();
  return (
    <div className="flex items-center space-x-2">
      <Checkbox id={id} checked={checked} onCheckedChange={onCheckedChange} />
      <Label htmlFor={id} className="text-sm font-normal cursor-pointer">
        {label}
      </Label>
    </div>
  );
}

function PropertySelect({ id, value, onValueChange, placeholder, options }) {
  // Radix reserves the empty string for its placeholder. Prefix item values so
  // the original empty choice can still clear a form or queue assignment.
  return (
    <Select
      value={value ? "/" + value : ""}
      onValueChange={(item) => onValueChange(item.slice(1))}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {placeholder && <SelectItem value="/">{placeholder}</SelectItem>}
        {options.map((option) => (
          <SelectItem key={option.value} value={"/" + option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PropertySection({ title, defaultOpen = false, children }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="rounded-md border">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 p-3 text-left text-xs font-semibold hover:bg-muted/50 transition-colors">
        <IconChevronRight className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 p-3 pt-0">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

export default function ProcessNodeEditor({
  type,
  config,
  onChange,
  flowId,
  nodeId,
  canTest,
  nodes,
  availableVariables,
  flowKind,
}) {
  const tUi = useUiText(),
    [resources, setResources] = useState(null),
    [error, setError] = useState("");
  const [sample, setSample] = useState({}),
    [preview, setPreview] = useState(null),
    [testing, setTesting] = useState(false);
  useEffect(() => {
    if (type === "process_end") return;
    const controller = new AbortController();
    async function get(url) {
      const r = await fetch(url, { signal: controller.signal });
      const data = await r.json();
      if (!r.ok) throw Error(data.error || tUi("Request failed"));
      return data;
    }
    Promise.all([
      get(
        "/api/processes/authoring?flowId=" + encodeURIComponent(flowId || ""),
      ),
      type === "process_inference"
        ? get("/api/ai/models?capability=text-generation")
        : {},
    ])
      .then(([catalog, models]) => {
        if (!controller.signal.aborted)
          setResources({ ...catalog, models: models.models });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [type, flowId, tUi]);
  const set = (key, value) => onChange({ ...config, [key]: value });
  if (type === "process_end") return null;
  if (!resources)
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : (
      <div className="space-y-4">
        <Skeleton className="h-10" />
        <Skeleton className="h-24" />
      </div>
    );
  const form = resources.forms.find((f) => f.id === config.formId);
  const sla = setting(config.sla, {}) || {},
    fieldRules = setting(config.fields, {}) || {};
  const updateSla = (key, value) => set("sla", { ...sla, [key]: value });
  const fields = caseFieldSchemas(nodes, resources.forms, availableVariables);
  const paths = [...fields.keys()].sort();
  const recipients = [
    { value: "assignee", label: tUi("Assignee") },
    { value: "queue", label: tUi("Queue") },
    { value: "supervisors", label: tUi("Supervisors") },
    ...resources.teams.map((t) => ({
      value: "team:" + t.id,
      label: tUi("Team") + " · " + t.name,
    })),
    ...resources.users.map((u) => ({
      value: "user:" + u.id,
      label: tUi("User") + " · " + u.name,
    })),
  ];
  const samplePaths = [
    ...new Set(Object.values(setting(config.inputMap, {}) || {})),
  ];
  const targetProcess = resources.processes.find(
    (p) => p.id === config.processId,
  );
  const principal = resources.principals.find((p) => p.id === config.principal);
  const enums = fields.get(config.field);
  function renderSetting(key) {
    const label = tUi(titles[key]);
    const field = (props) => (
      <PropertyField key={key} label={label} {...props} />
    );
    const choice = (opts, props = {}) =>
      field({
        control: Choice,
        value: config[key] || "",
        options: opts,
        onValueChange: (v) => set(key, v),
        ...props,
      });
    const multi = (opts) =>
      field({
        control: MultiChoice,
        value: setting(config[key], []) || [],
        options: opts,
        onChange: (v) => set(key, v),
      });
    if (["progressSchema", "progressMap"].includes(key) && !config.progressType)
      return null;
    if (
      ["pollField", "pollEquals", "pollResultPath", "pollSeconds"].includes(
        key,
      ) &&
      !config.pollConnection
    )
      return null;
    if (key === "sources") {
      const values = setting(config.sources, Object.keys(sourceTypes)) || [];
      return (
        <fieldset key={key} className="space-y-2">
          <legend className="mb-1 text-sm font-medium">{label}</legend>
          {Object.entries(sourceTypes).map(([source, title]) => (
            <PropertyCheckbox
              key={source}
              label={tUi(title)}
              checked={values.includes(source)}
              onCheckedChange={(v) =>
                set(
                  key,
                  v ? [...values, source] : values.filter((s) => s !== source),
                )
              }
            />
          ))}
        </fieldset>
      );
    }
    if (key === "allowedFlows")
      return (
        (setting(config.sources, Object.keys(sourceTypes)) || []).includes(
          "flow",
        ) && multi(optionsOf(resources.flows))
      );
    if (key.endsWith("Schema"))
      return field({
        control: SchemaFields,
        value: config[key] ?? emptySchema,
        onChange: (v) => set(key, v),
      });
    if (key.endsWith("Map") || key === "skills") {
      const value = setting(config[key], {});
      if (key === "skills" && !Object.keys(value || {}).length) {
        const queue = resources.queues.find((q) => q.id === config.queueId);
        if (queue && !/skill/i.test(queue.routing_strategy)) return null;
      }
      if (!value || Array.isArray(value) || typeof value !== "object")
        return field({
          control: Textarea,
          value: String(config[key] ?? ""),
          onChange: (e) => set(key, e.target.value),
        });
      const sourceSchema =
        key === "progressMap" ? config.progressSchema : config.outputSchema;
      const mcp = resources.bindings.find((b) => b.id === config.binding);
      const knownInput =
        type === "start_process"
          ? targetProcess?.inputPaths
          : type === "return_process_result"
            ? targetProcess?.eventPaths?.[config.eventType]
            : type === "process_mcp"
              ? [...schemaPaths(mcp?.inputSchema).keys()]
              : [];
      const sourcePaths =
        key === "outputMap" || key === "progressMap"
          ? [...schemaPaths(sourceSchema).keys()]
          : key === "resultMap"
            ? resources.callable.find((f) => f.id === config.childId)
                ?.variables || []
            : paths;
      return field({
        control: MappingFields,
        value,
        onChange: (v) => set(key, v),
        sources: sourcePaths,
        destinations:
          key === "inputMap"
            ? knownInput || []
            : key === "resultMap"
              ? [...schemaPaths(config.outputSchema).keys()]
              : paths,
        skills: key === "skills" ? optionsOf(resources.skills) : undefined,
      });
    }
    if (key === "principal")
      return choice(
        [
          ...optionsOf(resources.principals),
          ...resources.flows.map((f) => ({
            value: "flow:" + f.id,
            label: f.name,
          })),
        ],
        {
          onValueChange: (v) => {
            if (v !== config.principal)
              onChange({
                ...config,
                principal: v,
                eventType: "",
                progressType: "",
              });
          },
        },
      );
    if (key === "binding") return choice(optionsOf(resources.bindings));
    if (key === "processId")
      return choice(
        optionsOf(
          resources.processes.filter((p) =>
            type === "start_process" ? p.launchable : p.events.length,
          ),
        ),
        {
          onValueChange: (processId) => {
            if (processId !== config.processId)
              onChange({
                ...config,
                processId,
                ...(type === "return_process_result" ? { eventType: "" } : {}),
              });
          },
        },
      );
    if (key === "childId") return choice(optionsOf(resources.callable));
    if (key === "connection" || key === "pollConnection")
      return choice(optionsOf(resources.connections));
    if (key === "eventType" || key === "progressType") {
      const events =
        type === "return_process_result"
          ? resources.processes.find((p) => p.id === config.processId)
              ?.events || []
          : principal?.events;
      if (events)
        return choice(
          optionsOf(
            events.filter(
              (v) =>
                v &&
                v !==
                  (key === "progressType"
                    ? config.eventType
                    : config.progressType),
            ),
          ),
        );
    }
    if (key === "equals" && (enums?.enum || enums?.type === "boolean"))
      return choice(
        enums.choices?.map((o) => ({
          value: String(o.value),
          label: String(o.label),
        })) || optionsOf((enums.enum || [true, false]).map(String)),
        { value: String(config[key] ?? "") },
      );
    if (key === "field" || key === "waitPath" || key === "status") {
      const opts =
        key === "status"
          ? (nodes || []).map((n) => n.data.config?.status).filter(Boolean)
          : paths;
      return field({
        control: PathChoice,
        options: [...new Set(opts)],
        value: config[key] || "",
        onValueChange: (v) => set(key, v),
      });
    }
    if (bounds[key])
      return field({
        type: "number",
        min: bounds[key][0],
        max: bounds[key][1],
        step: key === "timeoutHours" ? "any" : 1,
        value: config[key] ?? "",
        onChange: (e) =>
          set(key, e.target.value === "" ? "" : Number(e.target.value)),
      });
    return field({
      control: key === "instructions" ? Textarea : Input,
      value: config[key] ?? "",
      onChange: (e) => set(key, e.target.value),
    });
  }
  return (
    <div
      role="group"
      aria-label={tUi("Node configuration")}
      className="space-y-4"
    >
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="space-y-3">
        {type === "ai_decision" && (
          <AiDecisionNodeEditor
            config={config}
            onChange={onChange}
            queues={resources.queues.filter((queue) => queue.active)}
            skills={resources.skills}
            contextPaths={paths}
            flowKind={flowKind}
          />
        )}
        {type === "process_inference" && resources && (
          <PropertyField
            label={tUi("Model")}
            control={AIModels}
            models={resources.models}
            value={config.model || ""}
            onValueChange={(v) => set("model", v)}
            triggerClassName="w-full border border-solid border-input font-normal text-foreground shadow-xs"
          />
        )}
        {type === "process_form" && resources && (
          <>
            <PropertyField
              label={tUi("Published form")}
              control={Choice}
              placeholder={tUi("Select a form")}
              value={config.formId || ""}
              options={resources.forms.map((f) => ({
                value: f.id,
                label: f.name,
              }))}
              onValueChange={(formId) =>
                formId !== config.formId &&
                onChange({ ...config, formId, fields: {} })
              }
            />
            <PropertyField
              label={tUi("Queue")}
              control={Choice}
              placeholder={tUi("Select a queue")}
              value={config.queueId || ""}
              options={resources.queues.map((q) => ({
                value: q.id,
                label: q.display_name || q.name,
              }))}
              onValueChange={(value) => set("queueId", value)}
            />
            <PropertyCheckbox
              label={tUi("Use the current call assignment")}
              checked={!!config.inline}
              onCheckedChange={(checked) => set("inline", checked)}
            />
            {form?.schema?.fields
              ?.filter(
                (f) =>
                  FORM_COMPONENT_REGISTRY[f.type]?.data && f.type !== "hidden",
              )
              .map((f) => {
                const rule = fieldRules[f.id];
                return (
                  <div key={f.id} className="space-y-3">
                    <PropertyField
                      label={f.label}
                      control={PropertySelect}
                      value={rule?.mode || "hidden"}
                      options={[
                        { value: "hidden", label: tUi("Hidden") },
                        { value: "read", label: tUi("Read only") },
                        { value: "edit", label: tUi("Editable") },
                      ]}
                      onValueChange={(mode) => {
                        const fields = { ...fieldRules };
                        if (mode === "hidden") delete fields[f.id];
                        else
                          fields[f.id] = {
                            path: rule?.path || f.variableName || f.id,
                            mode,
                          };
                        set("fields", fields);
                      }}
                    />
                    {rule && (
                      <PropertyField
                        label={tUi("Case field")}
                        control={PathChoice}
                        options={paths}
                        value={rule.path}
                        onValueChange={(path) =>
                          set("fields", {
                            ...fieldRules,
                            [f.id]: { ...rule, path },
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
          </>
        )}
        {type === "process_wait" &&
          [
            ["pauseOverallSla", "Pause process SLA during this wait"],
            ["pauseStageSla", "Pause stage SLA during this wait"],
          ].map(([key, label]) => (
            <PropertyCheckbox
              key={key}
              label={tUi(label)}
              checked={!!config[key]}
              onCheckedChange={(checked) => set(key, checked)}
            />
          ))}
        {(settings[type] || []).map(renderSetting)}
      </div>
      {type === "process_inference" && canTest && (
        <PropertySection title={tUi("Test saved stage")}>
          {samplePaths.map((path) => (
            <SchemaValue
              key={path}
              schema={
                fields.get(path)?.type ? fields.get(path) : { type: "string" }
              }
              name={path}
              value={sample[path]}
              onChange={(v) => setSample({ ...sample, [path]: v })}
            />
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={testing}
            onClick={async () => {
              setTesting(true);
              setError("");
              setPreview(null);
              try {
                const response = await fetch(
                  "/api/processes/definitions/" + flowId + "/test-inference",
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      nodeId,
                      sample: samplePaths.reduce((data, path) => {
                        const field = fields.get(path);
                        const value = Object.hasOwn(sample, path)
                          ? sample[path]
                          : (field?.const ??
                            (field?.enum?.length === 1
                              ? field.enum[0]
                              : undefined));
                        if (value !== undefined) writePath(data, path, value);
                        return data;
                      }, {}),
                    }),
                  },
                );
                const result = await response.json();
                if (!response.ok) throw Error(result.error);
                setPreview(result);
              } catch (e) {
                setError(e.message);
              } finally {
                setTesting(false);
              }
            }}
          >
            {tUi("Run inference")}
          </Button>
          {testing && <Skeleton className="h-16" />}
          {preview && (
            <CodeBlock language="json" code={JSON.stringify(preview, null, 2)}>
              <CodeBlockCopyButton aria-label={tUi("Copy")} />
            </CodeBlock>
          )}
        </PropertySection>
      )}
      {flowKind === "process" && (
        <PropertySection
          title={tUi(type === "process_start" ? "Process SLA" : "Stage SLA")}
          defaultOpen
        >
          <PropertyField
            label={tUi("Target (hours)")}
            type="number"
            min="0.01"
            step="any"
            value={sla.hours ?? ""}
            onChange={(e) =>
              e.target.value
                ? updateSla("hours", Number(e.target.value))
                : set("sla", null)
            }
          />
          {sla.hours > 0 && (
            <>
              <PropertyField
                label={tUi("Warning threshold (%)")}
                type="number"
                min={1}
                max={99}
                value={sla.warningPercent ?? 80}
                onChange={(e) =>
                  updateSla("warningPercent", Number(e.target.value))
                }
              />
              <PropertyField
                label={tUi("Working schedule")}
                control={Choice}
                options={optionsOf(
                  resources.schedules.filter((r) => r.kind === "schedule"),
                )}
                value={sla.scheduleId || ""}
                onValueChange={(id) =>
                  set("sla", {
                    ...sla,
                    scheduleId: id,
                    calendarIds: id ? sla.calendarIds : [],
                  })
                }
              />
              {sla.scheduleId && (
                <PropertyField
                  label={tUi("Holiday calendars")}
                  control={MultiChoice}
                  options={optionsOf(
                    resources.schedules.filter((r) => r.kind === "calendar"),
                  )}
                  value={sla.calendarIds || []}
                  onChange={(ids) => updateSla("calendarIds", ids)}
                />
              )}
              {["warning", "breach"].map((k) => (
                <PropertyField
                  key={k}
                  label={tUi(
                    k === "warning"
                      ? "Warning recipients"
                      : "Breach recipients",
                  )}
                  control={MultiChoice}
                  options={recipients}
                  value={sla[k + "Recipients"] || []}
                  onChange={(values) => updateSla(k + "Recipients", values)}
                />
              ))}
            </>
          )}
        </PropertySection>
      )}
    </div>
  );
}
