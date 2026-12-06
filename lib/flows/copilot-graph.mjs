import { inputContract, parameterMap } from "./app-inputs.mjs";
import { getFieldsForAction } from "../data-sources-schema.js";
import { VOICE_FLOW_NODES as registry } from "../../config/voice-flow-nodes.js";
import { allowedNode, checkProcessGraph } from "../processes/catalog.mjs";

// Only these declarative fields can cross the inference boundary. Integration
// bindings, credentials, URLs not supplied by the user and resource IDs stay local.
const fields = {
  incoming_call: "",
  outbound_campaign: "",
  http_request: "http_method",
  form_submit: "description",
  answer: "",
  hangup: "",
  reject: "cause",
  transfer: "to",
  speak: "payload",
  play_audio: "audio_url",
  gather_speak: "payload minimum_digits maximum_digits timeout_millis",
  gather: "minimum_digits maximum_digits timeout_millis",
  enqueue: "queue_name call_priority max_wait_time_secs",
  set_queue_options: "queue_name call_priority",
  schedules: "source timeZone",
  condition: "leftOperand operator rightOperand dataType",
  switch: "variable cases",
  set_variable: "variableName expression",
  flow_end: "",
  http_request_action:
    "url method responseVariable bodyParams queryParams pathParams",
  data_action: "dataSource action fields queryParams recordId responseVariable",
  form_submit_status: "status message",
  mcp_tool: "",
  ai_decision: "instructions",
  start_process: "",
  return_process_result: "",
  process_start: "sla",
  process_form: "sla priority",
  process_branch: "field equals",
  process_end: "",
  process_status: "status",
  process_rework: "limit",
  process_wait: "timeoutHours eventType",
  process_inference: "instructions",
  process_child: "",
  process_mcp: "",
  process_request: "",
};
export function flowCatalog(kind, entry) {
  return Object.fromEntries(
    Object.keys(fields)
      .filter((t) => allowedNode(kind, t, entry))
      .map((t) => [t, [fields[t], registry[t].outputLabels || []]]),
  );
}

export function flowContext({ nodes, edges, selectedId }) {
  const ids = new Map(nodes.map((n, i) => [n.id, "n" + (i + 1)]));
  return {
    selected: ids.get(selectedId),
    nodes: nodes.map(({ id, data }) => {
      const type = data.nodeType;
      // Never send raw node config, global variables or edge mappings.
      const visible = [
        "queue_name",
        "call_priority",
        "max_wait_time_secs",
        "action",
        "dataSource",
        "status",
        "method",
        "field",
        "priority",
        "limit",
        "timeoutHours",
        "operator",
        "variableName",
      ];
      const config = Object.fromEntries(
        visible
          .filter((k) =>
            ["string", "number", "boolean"].includes(typeof data.config?.[k]),
          )
          .map((k) => [k, String(data.config[k]).slice(0, 120)]),
      );
      if (type === "switch" && Array.isArray(data.config?.cases)) {
        config.cases = data.config.cases.slice(0, 20).map((c) => ({
          label: String(c?.label || "").slice(0, 60),
          value: String(c?.value ?? "").slice(0, 60),
        }));
      }
      if (typeof data.config?.sla?.hours === "number")
        config.sla = {
          hours: data.config.sla.hours,
          warningPercent: data.config.sla.warningPercent,
        };
      return {
        id: ids.get(id),
        type,
        label: String(data.label || "").slice(0, 100),
        config,
      };
    }),
    edges: edges.map((e) => [
      ids.get(e.source),
      Number(String(e.sourceHandle ?? 0).replace(/^output-/, "")),
      ids.get(e.target),
    ]),
  };
}
const fail = (message) => {
  throw new Error(message);
};
// Match complete names, preferring the longest directory entry at each position.
// A second, standalone "Sales" can still be named alongside "Sales PL".
function namedQueues(queues, prompt) {
  const aliases = new Map();
  const normalize = (value) =>
    String(value ?? "")
      .normalize("NFC")
      .trim()
      .toLowerCase()
      .replace(/\s+/gu, " ");
  for (const queue of queues) {
    for (const alias of [queue.name, queue.display_name]) {
      const name = normalize(alias);
      if (!name) continue;
      if (!aliases.has(name)) aliases.set(name, new Set());
      aliases.get(name).add(queue);
    }
  }
  const text = normalize(prompt),
    found = new Set();
  const names = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const boundary = /[\p{L}\p{M}\p{N}_-]/u;
  for (let i = 0; i < text.length; i++) {
    if (i && boundary.test(text[i - 1])) continue;
    const match = names.find(
      (n) => text.startsWith(n, i) && !boundary.test(text[i + n.length] || ""),
    );
    if (!match) continue;
    found.add(match);
    i += match.length - 1;
  }
  return (value) => {
    const name = normalize(value);
    const matches = aliases.get(name);
    return found.has(name) && matches?.size === 1 ? [...matches][0].name : "";
  };
}

function cleanConfig(type, raw, { resolveQueue, prompt, http }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail("Invalid node configuration");
  const cfg = {};
  for (const [key, v] of Object.entries(raw)) {
    if (
      !fields[type].split(" ").includes(key) ||
      !key ||
      v == null ||
      (v === "" && key !== "rightOperand")
    )
      continue;
    const def = registry[type].config?.[key];
    if (key === "queue_name") {
      cfg[key] = resolveQueue(v);
    } else if (["url", "audio_url", "to"].includes(key)) {
      if (
        typeof v === "string" &&
        prompt.includes(v) &&
        (key === "to" ? /^\+\d{6,15}$/.test(v) : /^https:\/\/[^\s]+$/.test(v))
      )
        cfg[key] = v;
    } else if (key === "cases") {
      const cases =
        typeof v === "string" && v.trim().startsWith("[") ? JSON.parse(v) : v;
      if (!Array.isArray(cases) || !cases.length || cases.length > 20)
        fail("Switch requires 1-20 cases");
      cfg.cases = cases.map((c) => {
        const value = typeof c === "object" ? c?.value : c;
        if (!["string", "number"].includes(typeof value))
          fail("Missing case value");
        return {
          value: String(value),
          label: String(c.label || value).slice(0, 60),
        };
      });
    } else if (
      ["fields", "queryParams", "pathParams", "bodyParams"].includes(key)
    ) {
      cfg[key] = parameterMap(v, http ? "request_payload" : "form_payload");
    } else if (key === "sla") {
      if (!(Number(v.hours) > 0 && Number(v.hours) <= 2160))
        fail("Invalid SLA hours");
      cfg.sla = {
        hours: Number(v.hours),
        ...(v.warningPercent > 0 && v.warningPercent < 100
          ? { warningPercent: Number(v.warningPercent) }
          : {}),
      };
    } else if (key === "expression") {
      // The flow runtime evaluates expressions. Accept only simple literals and references.
      if (typeof v === "number" || typeof v === "boolean") {
        cfg[key] = String(v);
        continue;
      }
      if (
        typeof v === "string" &&
        /^[\p{L}][\p{L}\d _-]{0,60}$/u.test(v) &&
        !["true", "false"].includes(v)
      ) {
        cfg[key] = JSON.stringify(v);
        continue;
      }
      if (
        typeof v !== "string" ||
        !/^(?:-?\d+(?:\.\d+)?|true|false|"[^"\\\n]*"|'[^'\\\n]*'|\{\{[a-zA-Z_][\w.]*\}\})$/.test(
          v,
        )
      )
        fail(
          "Use a quoted literal, number or variable reference for expression",
        );
      cfg[key] = v;
    } else if (
      def?.type === "number" ||
      ["priority", "limit", "timeoutHours"].includes(key)
    ) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < (def?.min ?? 0) || n > (def?.max ?? 1e7))
        fail("Invalid number for " + key);
      cfg[key] = n;
    } else {
      if (
        !["number", "string", "boolean"].includes(typeof v) ||
        String(v).length > 4000
      )
        fail("Invalid " + key);
      if (
        def?.options?.length &&
        !def.options.some((o) => (o.value ?? o) === v)
      )
        fail(
          "Invalid " +
            key +
            " allowed " +
            def.options.map((o) => o.value ?? o).join(","),
        );
      cfg[key] = String(v);
    }
  }
  if (type === "data_action" && cfg.action === "delete")
    fail("Deleting records is not supported");
  return cfg;
}

export function layoutFlow(nodes, edges, fixed = new Set()) {
  const depth = new Map(),
    incoming = new Set(edges.map((e) => e.target));
  const pending = nodes
    .filter((n) => !incoming.has(n.id))
    .map((n) => [n.id, 0]);
  for (const [id, d] of pending) {
    if (depth.has(id)) continue;
    depth.set(id, d);
    for (const edge of edges)
      if (edge.source === id) pending.push([edge.target, d + 1]);
  }
  const rows = new Map();
  for (const [id, d] of depth) {
    if (!rows.has(d)) rows.set(d, []);
    rows.get(d).push(id);
  }
  const used = nodes
    .filter((n) => fixed.has(n.id))
    .map((n) => ({ ...n.position, height: height(n) }));
  function height(n) {
    return n.data.verticalFlow
      ? 190
      : 135 +
          38 *
            (n.data.dynamicOutputs ?? registry[n.data.nodeType]?.outputs ?? 1);
  }
  return nodes.map((n) => {
    if (fixed.has(n.id)) return n;
    const d = depth.get(n.id) || 0;
    const row = rows.get(d) || [n.id];
    let x = 360 + (row.indexOf(n.id) - (row.length - 1) / 2) * 360;
    const y = 60 + d * 205;
    while (
      used.some(
        (r) =>
          Math.abs(r.x - x) < 347 && r.y < y + height(n) && r.y + r.height > y,
      )
    )
      x += 360;
    used.push({ x, y, height: height(n) });
    return { ...n, position: { x, y } };
  });
}

export function applyFlowPlan(context, plan) {
  const {
    kind,
    nodes,
    edges,
    prompt,
    queues = [],
    origin = "",
    flowId = "",
    voiceAppId = "",
  } = context;
  if (
    !plan ||
    typeof plan.message !== "string" ||
    !plan.message.trim() ||
    plan.message.length > 4000
  )
    fail("A short message is required");
  if (plan.kind && plan.kind !== kind) {
    if (!["call", "app", "process"].includes(plan.kind))
      fail("Invalid flow kind");
    return { message: plan.message, suggestedKind: plan.kind };
  }
  const {
    nodes: updates = [],
    edges: links = [],
    remove = [],
    disconnect = [],
    layout = false,
  } = plan;
  if (
    ![updates, links, remove, disconnect].every(Array.isArray) ||
    updates.length > 60 ||
    links.length > 120 ||
    remove.length > 60 ||
    disconnect.length > 120
  )
    fail("Invalid edits or edit too large");
  if (
    !updates.length &&
    !links.length &&
    !remove.length &&
    !disconnect.length &&
    layout !== true
  )
    return kind === "app" &&
      !nodes.length &&
      !context.templateId &&
      /połączeni[ae] przychodząc[ey]|incoming call|inbound call/i.test(
        prompt,
      ) &&
      /odbierz|odebrać|przekieruj|skierować|route|answer|forward/i.test(prompt)
      ? { message: plan.message, suggestedKind: "call" }
      : { message: plan.message };
  const ids = new Map(nodes.map((n, i) => ["n" + (i + 1), n.id]));
  const old = new Map(nodes.map((n) => [n.id, n]));
  const edited = new Set(),
    deleted = new Set();
  for (const ref of remove) {
    if (!ids.has(ref)) fail("Unknown node to remove");
    deleted.add(ids.get(ref));
  }
  let next = nodes.filter((n) => !deleted.has(n.id));
  const changes = [];
  const resolveQueue = namedQueues(queues, prompt);
  const http =
    updates.some((n) => n.type === "http_request") ||
    nodes.some((n) => n.data.nodeType === "http_request");
  const schedule =
    updates.some((n) => n.type === "schedules") ||
    nodes.some((n) => n.data.nodeType === "schedules");
  for (const item of updates) {
    const { id: ref, type, label, config = {} } = item;
    if (
      !/^[a-z][\w-]{0,39}$/i.test(ref) ||
      typeof ref !== "string" ||
      !Object.hasOwn(fields, type) ||
      !allowedNode(kind, type)
    )
      fail("Unsupported node " + type);
    const prev = old.get(ids.get(ref));
    if (prev && prev.data.nodeType !== type)
      fail("Do not change the type of an existing node");
    if ((!prev && ids.has(ref)) || deleted.has(ids.get(ref)))
      fail("Duplicate node ID");
    const id = prev?.id || type + "_" + crypto.randomUUID();
    if (edited.has(id)) fail("Duplicate node edit");
    edited.add(id);
    ids.set(ref, id);
    const def = registry[type];
    const defaults = Object.fromEntries(
      Object.entries(def.config || {})
        .filter(([, d]) => d.default !== undefined)
        .map(([k, d]) => [k, structuredClone(d.default)]),
    );
    if (type === "incoming_call") {
      defaults.webhook_url = origin + "/api/voice/webhook/incoming/" + flowId;
      if (voiceAppId) defaults.voice_application_id = voiceAppId;
    }
    if (type === "http_request")
      defaults.endpoint_path = origin + "/api/voice/flows/trigger/" + flowId;
    const patch = cleanConfig(type, config, { resolveQueue, prompt, http });
    if (
      type === "speak" &&
      !prev &&
      !patch.payload &&
      context.templateId === "queue4"
    ) {
      const phrase = prompt.match(/[„“«"]([^"”»]+)[”»"]/u)?.[1];
      if (phrase) patch.payload = phrase;
    }
    if (
      type === "switch" &&
      patch.cases?.some(
        (c, i) =>
          patch.cases.findIndex((other) => other.value === c.value) !== i,
      )
    )
      fail("Switch cases need distinct values");
    if (
      type === "process_form" &&
      context.templateId === "time2" &&
      prev?.data.config?.sla
    )
      patch.sla = {
        ...prev.data.config.sla,
        warningPercent: patch.sla?.warningPercent || 80,
      };
    const contract =
      !nodes.length && kind === "app" && inputContract(context.templateId);
    const preset = contract && contract.type === type ? contract : null;
    if (preset) {
      const { type: _type, ...settings } = preset;
      Object.assign(patch, structuredClone(settings));
      if (type === "data_action") delete patch.fields;
    }
    const merged = { ...(prev?.data.config || defaults), ...patch };
    if (type === "data_action" && merged.action === "list") {
      if (patch.fields && !patch.queryParams) {
        merged.queryParams = parameterMap(
          patch.fields,
          http ? "request_payload" : "form_payload",
        );
        delete merged.fields;
      }
      const allowed = getFieldsForAction(merged.dataSource, "list");
      if (
        Object.keys(merged.queryParams || {}).some(
          (key) => !Object.hasOwn(allowed, key),
        )
      )
        fail("Use only list queryParams: " + Object.keys(allowed).join(", "));
    }
    if (
      type === "http_request_action" &&
      Object.keys(patch.bodyParams || {}).length
    ) {
      if (!["POST", "PUT", "PATCH"].includes(merged.method))
        fail("Use queryParams for GET and bodyParams for POST");
      merged.bodyType = "params";
    }
    if (
      type === "data_action" &&
      patch.fields &&
      ["create", "update"].includes(merged.action)
    ) {
      const allowed = getFieldsForAction(merged.dataSource, merged.action);
      if (
        merged.dataSource === "contacts" &&
        Object.hasOwn(patch.fields, "email")
      ) {
        if (
          patch.fields.email_address_1 &&
          patch.fields.email_address_1 !== patch.fields.email
        )
          fail("Use one primary contact email mapping");
        patch.fields.email_address_1 = patch.fields.email;
        delete patch.fields.email;
      }
      if (Object.keys(patch.fields).some((key) => !Object.hasOwn(allowed, key)))
        fail(
          "Use only writable fields for " +
            merged.dataSource +
            ": " +
            Object.keys(allowed).join(", "),
        );
    }
    // Normalize common aliases to the payload names the runtime actually binds.
    for (const key of [
      "leftOperand",
      "rightOperand",
      "expression",
      "variable",
      "recordId",
    ]) {
      if (typeof patch[key] !== "string") continue;
      if (http)
        merged[key] = merged[key].replace(
          /^\{\{(?:http_payload|form_payload)\./,
          "{{request_payload.",
        );
      if (schedule)
        merged[key] = merged[key].replace(
          /^\{\{(?:schedules|schedule_result)\.(?:result|matched)\}\}$/,
          "{{schedule_result.matched}}",
        );
    }
    const data = {
      ...(prev ? prev.data : { verticalFlow: true }),
      nodeType: type,
      label:
        typeof label === "string" && label.trim()
          ? label.trim().slice(0, 80)
          : prev?.data.label || def.label,
      config: merged,
      nodeId: id,
      copilot: true,
    };
    if (
      preset ||
      (!nodes.length &&
        kind === "app" &&
        type === "data_action" &&
        context.templateId === "form0")
    )
      data.inputTemplate = context.templateId;
    if (
      prev &&
      type === "data_action" &&
      (merged.action !== prev.data.config?.action ||
        merged.dataSource !== prev.data.config?.dataSource)
    )
      delete data.inputTemplate;
    if (type === "process_form" && context.templateId === "task1")
      data.requestSkills = true;
    if (type === "switch") {
      data.dynamicOutputLabels = [
        ...(merged.cases || []).map((c) => c.label || String(c.value)),
        merged.defaultLabel || "Default",
      ];
      data.dynamicOutputs = data.dynamicOutputLabels.length;
    }
    const node = prev
      ? { ...prev, data }
      : { id, type: "customNode", position: { x: 0, y: 0 }, data };
    if (prev) next[next.indexOf(prev)] = node;
    else next.push(node);
    changes.push({ id, action: prev ? "update" : "add", label: data.label });
  }
  for (const id of deleted)
    changes.push({ id, action: "remove", label: old.get(id).data.label });
  const byId = new Map(next.map((n) => [n.id, n]));
  const entries = next.filter(
    (n) => registry[n.data.nodeType]?.category === "initiator",
  );
  if (entries.length !== 1) fail("Exactly one initiator is required");
  const entry = entries[0].data.nodeType;
  if (next.some((n) => !allowedNode(kind, n.data.nodeType, entry)))
    fail("Node incompatible with initiator");
  const ports = new Map();
  for (const [a, p, b] of disconnect) {
    const key = ids.get(a) + ":" + p;
    if (
      !ids.has(a) ||
      !ids.has(b) ||
      !edges.some(
        (e) =>
          e.source === ids.get(a) &&
          e.target === ids.get(b) &&
          String(e.sourceHandle ?? 0).replace(/^output-/, "") === String(p),
      )
    )
      fail("Unknown connection to remove");
    ports.set(key, ids.get(b));
  }
  const result = edges.filter(
    (e) =>
      !deleted.has(e.source) &&
      !deleted.has(e.target) &&
      ports.get(
        e.source + ":" + String(e.sourceHandle ?? 0).replace(/^output-/, ""),
      ) !== e.target,
  );
  for (const tuple of links) {
    if (!Array.isArray(tuple) || tuple.length !== 3)
      fail("Use [from,outputNumber,to]");
    const [a, p, b] = tuple,
      source = ids.get(a),
      target = ids.get(b),
      from = byId.get(source),
      to = byId.get(target);
    if (
      !from ||
      !to ||
      source === target ||
      !Number.isInteger(p) ||
      p < 0 ||
      p >= (from.data.dynamicOutputs ?? registry[from.data.nodeType].outputs) ||
      !registry[to.data.nodeType].inputs
    )
      fail("Invalid connection " + tuple.join(" "));
    if (["play_audio", "speak"].includes(from.data.nodeType) && p !== 1)
      fail("Connect the Ended output 1 for audio");
    const existing = result.find(
      (e) =>
        e.source === source &&
        String(e.sourceHandle ?? 0).replace(/^output-/, "") === String(p),
    );
    if (existing) {
      if (existing.target === target) continue;
      fail("Output already connected. Use disconnect first.");
    }
    result.push({
      id: "edge_" + crypto.randomUUID(),
      source,
      target,
      sourceHandle: "output-" + p,
      targetHandle: "input-execute",
      data: { variableMappings: [] },
    });
  }
  if (next.length > 250 || result.length > 750) fail("Diagram too large");
  for (const edge of result) {
    const source = byId.get(edge.source),
      target = byId.get(edge.target);
    if (!source || !target) fail("Invalid edge endpoint");
    if (
      edited.has(source.id) &&
      Number(String(edge.sourceHandle ?? 0).replace(/^output-/, "")) >=
        (source.data.dynamicOutputs ?? registry[source.data.nodeType].outputs)
    )
      fail("Connection refers to a removed output");
    if (
      !old.has(target.id) &&
      ["gather", "gather_speak"].includes(source.data.nodeType) &&
      target.data.nodeType === "switch"
    ) {
      const digit = edge.sourceHandle === "output-0" ? "digit" : "digits";
      const variableName = "ivr_" + (next.indexOf(source) + 1) + "_" + digit;
      edge.data = {
        ...edge.data,
        variableMappings: [{ variableName, sourcePath: "payload." + digit }],
      };
      target.data.config.variable = "{{" + variableName + "}}";
    }
  }
  const visited = new Set([entries[0].id]);
  for (const id of visited)
    for (const edge of result) if (edge.source === id) visited.add(edge.target);
  const originalReachable = new Set(
    nodes
      .filter((n) => registry[n.data.nodeType]?.category === "initiator")
      .map((n) => n.id),
  );
  for (const id of originalReachable)
    for (const edge of edges)
      if (edge.source === id) originalReachable.add(edge.target);
  if (
    next.some(
      (n) =>
        !visited.has(n.id) &&
        (!old.has(n.id) || edited.has(n.id) || originalReachable.has(n.id)),
    )
  )
    fail("Connect every proposed node to the initiator");
  if (kind === "process") {
    const check = checkProcessGraph(
      { nodes: next, edges: result },
      { publish: true },
    );
    const errors = check.errors.filter(
      (e) =>
        !e.includes("(AI Decision) requires allowed queues and a fallback"),
    );
    if (errors.length) fail(errors[0]);
  }
  if (
    entry === "form_submit" &&
    !next.some((n) => n.data.nodeType === "form_submit_status")
  )
    fail("Form Submit requires Form Submit Status");
  // A form button must receive an explicit status along every terminal path.
  if (
    entry === "form_submit" &&
    next.some(
      (n) =>
        n.data.nodeType !== "form_submit_status" &&
        !result.some((e) => e.source === n.id),
    )
  )
    fail("Every form path must end with form_submit_status");
  const graph = {
    nodes: layoutFlow(
      next,
      result,
      layout === true ? new Set() : new Set(old.keys()),
    ),
    edges: result,
  };
  return { message: plan.message, changes, ...graph };
}
