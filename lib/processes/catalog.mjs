import { decisionValidationErrors } from "../ai/decision-graph.mjs";

export const processNodes = {
  process_start: ["Process Start", "initiator", ["Started"]],
  process_form: ["Human Form", "integration", ["Submitted"]],
  process_wait: [
    "Wait for External Result",
    "integration",
    ["Completed", "Timed out"],
  ],
  ai_decision: ["AI Decision", "ai_integration", ["Decision", "Fallback"]],
  process_inference: [
    "Inference",
    "ai_integration",
    ["Completed", "Failed"],
  ],
  process_mcp: ["Run MCP Tool", "integration", ["Completed", "Failed"]],
  process_child: ["Run App Flow", "integration", ["Completed", "Failed"]],
  process_request: [
    "Request Integration",
    "integration",
    ["Completed", "Failed"],
  ],
  process_rework: ["Repeat Stage", "logical", ["Repeat", "Limit reached"]],
  process_branch: ["Check Case Field", "logical", ["Match", "Otherwise"]],
  process_status: ["Set Process Status", "logical", ["Updated"]],
  process_end: ["End Process", "logical", []],
};
export const processHostNodes = {
  start_process: ["Start Process", "integration", ["Started", "Failed"]],
  return_process_result: [
    "Return Process Result",
    "integration",
    ["Accepted", "Failed"],
  ],
};
export const appNodes = new Set([
  "http_request",
  "form_submit",
  "form_submit_status",
  "condition",
  "switch",
  "logic_gate",
  "set_variable",
  "schedules",
  "http_request_action",
  "data_action",
  "mcp_tool",
  "flow_end",
  "return_process_result",
  "start_process",
  "process_inference",
  "ai_decision",
]);
const callableNodeTypes = [
  "ai_decision",
  "process_inference",
  "http_request",
  "condition",
  "switch",
  "logic_gate",
  "set_variable",
  "schedules",
  "mcp_tool",
  "data_action",
  "http_request_action",
  "flow_end",
];
export function isCallableAppFlow(nodes) {
  return (
    Array.isArray(nodes) &&
    nodes.every((n) => callableNodeTypes.includes(n?.data?.nodeType)) &&
    nodes.filter((n) => n.data.nodeType === "http_request").length === 1
  );
}
export function allowedNode(kind, type, entry) {
  if (kind === "process") return Object.hasOwn(processNodes, type);
  if (
    type === "start_process" ||
    type === "return_process_result" ||
    type === "process_inference" ||
    type === "ai_decision"
  )
    return true;
  if (Object.hasOwn(processNodes, type)) return false;
  if (kind === "app")
    return (
      appNodes.has(type) && !(entry === "form_submit" && type === "mcp_tool")
    );
  if (kind === "call")
    return !["http_request", "form_submit", "form_submit_status"].includes(
      type,
    );
  return true;
}
export function processError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
export function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function parseSetting(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw processError("Invalid JSON setting");
  }
}
const safeKey = (key) =>
  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) &&
  !["constructor", "__proto__", "prototype"].includes(key);
export function valueAt(data, path) {
  if (typeof path !== "string" || !path.split(".").every(safeKey))
    throw processError("Invalid case field path");
  return path
    .split(".")
    .reduce(
      (current, key) =>
        object(current) && Object.hasOwn(current, key)
          ? current[key]
          : undefined,
      data,
    );
}
export function writePath(data, path, value) {
  valueAt({}, path);
  const names = path.split(".");
  let current = data;
  for (const key of names.slice(0, -1)) {
    if (current[key] === undefined) current[key] = {};
    if (!object(current[key]))
      throw processError("Conflicting output mappings");
    current = current[key];
  }
  current[names.at(-1)] = structuredClone(value);
}
export function mapFields(source, mapping) {
  const result = {};
  if (!object(mapping)) throw processError("Field mapping must be an object");
  for (const [destination, path] of Object.entries(mapping)) {
    const value = valueAt(source, path);
    if (value !== undefined) writePath(result, destination, value);
  }
  return result;
}
export function configOf(node) {
  return node?.data?.config || {};
}
export function nextNode(graph, id, port = 0) {
  const edge = graph.edges.find(
    (edge) =>
      edge.source === id &&
      String(edge.sourceHandle ?? "0").replace(/^output-/, "") === String(port),
  );
  return edge?.target || null;
}
export function checkProcessGraph(graph, { publish = false } = {}) {
  const errors = [];
  const nodes = graph.nodes || [],
    edges = graph.edges || [];
  if (
    !Array.isArray(nodes) ||
    !Array.isArray(edges) ||
    nodes.length > 250 ||
    edges.length > 750
  )
    return {
      valid: false,
      errors: ["Invalid process graph size"],
      warnings: [],
    };
  if (
    nodes.some((n) => !object(n) || !object(n.data)) ||
    edges.some((e) => !object(e))
  )
    return { valid: false, errors: ["Invalid node or edge"], warnings: [] };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.filter((n) => n.data?.nodeType === "process_start");
  if (
    byId.size !== nodes.length ||
    nodes.some(
      (n) =>
        typeof n.id !== "string" ||
        !Object.hasOwn(processNodes, n.data?.nodeType),
    )
  )
    errors.push("Invalid or duplicate process node");
  if (start.length > 1 || (publish && start.length !== 1))
    errors.push("Choose one Process Start");
  if (publish) {
    for (const node of nodes.filter(n => n.data.nodeType === "ai_decision")) {
      errors.push(...decisionValidationErrors(node, nodes, edges));
    }
  }
  const ports = new Set();
  for (const edge of edges) {
    const port = String(edge.sourceHandle ?? "0").replace(/^output-/, "");
    const source = byId.get(edge.source),
      target = byId.get(edge.target);
    const labels = processNodes[source?.data?.nodeType]?.[2] || [];
    if (
      !source ||
      !target ||
      target.data?.nodeType === "process_start" ||
      !Object.hasOwn(labels, port) ||
      ports.has(JSON.stringify([edge.source, port]))
    )
      errors.push("Invalid or duplicate process connection");
    ports.add(JSON.stringify([edge.source, port]));
  }
  if (publish && start.length === 1 && !errors.length) {
    const visited = new Set();
    function visit(id) {
      if (visited.has(id)) return;
      visited.add(id);
      const node = byId.get(id);
      if (node.data.nodeType !== "process_end" && !nextNode(graph, id))
        errors.push("Connect the primary output of " + (node.data.label || id));
      for (const edge of edges.filter((e) => e.source === id))
        visit(edge.target);
    }
    visit(start[0].id);
    // Every cycle must traverse a bounded repeat output. Removing those edges
    // leaves a directed acyclic graph, including the repeat-limit branches.
    const active = new Set(),
      done = new Set();
    function cyclic(id) {
      if (active.has(id)) return true;
      if (done.has(id)) return false;
      active.add(id);
      for (const e of edges.filter((e) => e.source === id)) {
        if (
          byId.get(id).data.nodeType === "process_rework" &&
          String(e.sourceHandle ?? 0).replace(/^output-/, "") === "0"
        )
          continue;
        if (cyclic(e.target)) return true;
      }
      active.delete(id);
      done.add(id);
      return false;
    }
    if (nodes.some((n) => cyclic(n.id)))
      errors.push("The process contains an unbounded loop");
    if (visited.size !== nodes.length)
      errors.push("Connect every process node");
  }
  return { valid: !errors.length, errors, warnings: [] };
}
