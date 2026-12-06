import { missingInputs } from "./app-inputs.mjs";
import { getFieldsForAction } from "../data-sources-schema.js";
import { VOICE_FLOW_NODES } from "../../config/voice-flow-nodes.js";

// These fields are owned by custom editors rather than the generic node registry.
const bindings = {
  process_form: { formId: "Published form", queueId: "Task queue" },
  process_branch: { field: "Case field", equals: "Expected value" },
  process_wait: {
    principal: "Integration identity",
    eventType: "Expected event type",
  },
  process_status: { status: "Business status" },
  process_inference: { model: "Model", instructions: "Model instructions" },
  process_mcp: { binding: "MCP binding" },
  process_child: { childId: "Callable App Flow" },
  process_request: { connection: "Integration connection" },
  process_rework: { limit: "Repeat limit" },
  start_process: { processId: "Published process" },
  return_process_result: {
    processId: "Published process",
    eventType: "Expected event type",
    waitPath: "Wait path",
  },
  ai_decision: {
    fallback_queue_id: "Fallback queue",
    allowed_queue_ids: "Allowed queues",
  },
};
function missing(value) {
  return (
    value == null ||
    (typeof value === "string" && !value.trim()) ||
    (Array.isArray(value) && !value.length)
  );
}
function missingSkills(c) {
  if (c.routing_skills?.some?.((s) => s?.name && s.proficiency)) return false;
  try {
    return !Object.keys(JSON.parse(atob(c.client_state)).required_skills || {})
      .length;
  } catch {
    return true;
  }
}
export function configurationIssues({ nodes, edges }, queues) {
  const issues = [];
  const entry = nodes.find((n) =>
    ["form_submit", "http_request"].includes(n.data?.nodeType),
  )?.data.nodeType;
  const wrongPayload =
    entry === "form_submit"
      ? "request_payload"
      : entry === "http_request"
        ? "form_payload"
        : null;
  for (const { id, data } of nodes) {
    const type = data?.nodeType,
      def = VOICE_FLOW_NODES[type],
      c = data?.config || {};
    if (!def) continue;
    const add = (field, label) =>
      issues.push({
        nodeId: id,
        field,
        label,
        nodeLabel: data.label || def.label,
      });
    const required = {};
    for (const [k, d] of Object.entries(def.config || {})) {
      if (d.required && (missing(d.default) || c[k] !== undefined))
        required[k] = d.label || k;
    }
    if (
      type === "enqueue" &&
      (c.use_queue_options === true || c.routing_decision_variable)
    )
      delete required.queue_name;
    if (type === "set_queue_options" && c.queue_name_use_variable) {
      delete required.queue_name;
      required.queue_name_variable = "Queue Name variable";
    }
    if (
      type === "condition" &&
      c.rightOperand === "" &&
      c.dataType === "string" &&
      ["===", "!=="].includes(c.operator)
    )
      delete required.rightOperand;
    if (type === "http_request" && [true, "true"].includes(c.auth_required))
      required.auth_token = "Authentication Token";
    if (type === "schedules" && c.source === "shared")
      required.scheduleId = "Shared schedule";
    if (type === "enqueue" || type === "set_queue_options") {
      const queue = queues?.find((q) => q.name === c.queue_name);
      if (
        required.queue_name &&
        !missing(c.queue_name) &&
        data.copilot &&
        queues &&
        !queue
      )
        add("queue_name", "Available queue");
      if (
        type === "enqueue" &&
        queue?.routing_strategy === "Skill-based" &&
        !c.routing_decision_variable &&
        missingSkills(c)
      )
        add("routing_skills", "Required skills");
    }
    // Keep the existing manual process draft workflow. Generated bindings must be
    // completed before saving even when the publishing checks would run later.
    if (data.copilot) {
      Object.assign(required, bindings[type]);
      for (const key of missingInputs(data)) add(key, key);
      if (
        wrongPayload &&
        ["data_action", "http_request_action"].includes(type)
      ) {
        for (const group of [
          "fields",
          "bodyParams",
          "queryParams",
          "pathParams",
        ])
          for (const [key, value] of Object.entries(c[group] || {}))
            if (
              typeof value === "string" &&
              value.replace(/\s/g, "").includes("{{" + wrongPayload + ".")
            )
              add(group + "." + key, key);
      }
      if (type === "switch" && !c.cases?.length) add("cases", "Switch cases");
      if (type === "process_form") {
        if (
          !Object.values(c.fields || {}).some(
            (rule) => ["edit", "read"].includes(rule?.mode) && rule.path,
          )
        )
          add("fields", "Field mapping");
        if (data.requestSkills && !Object.keys(c.skills || {}).length)
          add("skills", "Required skills");
      }
      if (type === "data_action") {
        if (
          ["create", "update"].includes(c.action) &&
          !Object.keys(c.fields || {}).length
        )
          add("fields", "Field mapping");
        if (
          ["create", "update"].includes(c.action) &&
          ["contacts", "tasks", "kb_articles"].includes(c.dataSource)
        ) {
          const writable = getFieldsForAction(c.dataSource, c.action);
          for (const field of Object.keys(c.fields || {}))
            if (!Object.hasOwn(writable, field)) add("fields." + field, field);
          for (const [field, spec] of Object.entries(writable))
            if (spec.required && missing(c.fields?.[field]))
              add("fields." + field, field);
        }
        if (["read", "update"].includes(c.action))
          required.recordId = "Record ID";
      }
      if (
        type === "process_rework" &&
        !missing(c.limit) &&
        (!Number.isInteger(Number(c.limit)) || c.limit < 1 || c.limit > 100)
      )
        add("limit", "Repeat limit");
      if (
        type === "process_branch" ||
        type === "process_rework" ||
        type === "process_wait" ||
        type === "ai_decision" ||
        type === "condition" ||
        type === "schedules"
      ) {
        for (const port of [0, 1])
          if (
            !edges.some(
              (e) =>
                e.source === id &&
                String(e.sourceHandle ?? 0).replace(/^output-/, "") ===
                  String(port),
            )
          )
            add("output-" + port, def.outputLabels[port] + " output");
      }
    }
    for (const [field, label] of Object.entries(required))
      if (missing(c[field])) add(field, label);
  }
  return issues;
}

export function withConfiguration(validation, issues) {
  const errors = [...validation.errors];
  for (const issue of issues) {
    if (
      !errors.some(
        (e) =>
          e.includes('"' + issue.nodeLabel + '"') &&
          e.toLowerCase().includes(issue.label.toLowerCase()),
      )
    )
      errors.push(
        'Node "' + issue.nodeLabel + '" requires configuration: ' + issue.label,
      );
  }
  return {
    ...validation,
    issues,
    errors,
    valid: validation.valid && !issues.length,
  };
}
