import { validateVariableName } from "../variable-utils.js";

const initiators = new Set(['incoming_call', 'http_request', 'form_submit', 'outbound_campaign']);

export function decisionResultName(node) {
  return node.data?.config?.resultVariable || 'ai_decision';
}

export function hasUniqueDecisionResult(node, nodes) {
  return nodes.filter(candidate => candidate.data?.nodeType === 'ai_decision' && decisionResultName(candidate) === decisionResultName(node)).length === 1;
}

/** Unambiguous decisions that execute on every entry path reaching this Enqueue. */
export function availableDecisionPredecessors(enqueueId, nodes = [], edges = []) {
  const ids = new Set(nodes.map(node => node.id));
  const connections = edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
  let entries = nodes.filter(node => initiators.has(node.data?.nodeType));
  if (!entries.length) entries = nodes.filter(node => ['answer', 'dial'].includes(node.data?.nodeType) && !connections.some(edge => edge.target === node.id));
  const reachable = excluded => {
    const visited = new Set(), pending = entries.map(node => node.id);
    while (pending.length) {
      const id = pending.pop();
      if (id === excluded || visited.has(id)) continue;
      visited.add(id);
      for (const edge of connections) if (edge.source === id) pending.push(edge.target);
    }
    return visited;
  };
  const all = reachable();
  if (!all.has(enqueueId)) return [];
  return nodes.filter(node => node.data?.nodeType === 'ai_decision' && hasUniqueDecisionResult(node, nodes) && all.has(node.id) && !reachable(node.id).has(enqueueId));
}

export function decisionValidationErrors(node, nodes, edges) {
  const errors = [];
  const nodeData = node.data,
    nodeId = node.id,
    config = nodeData.config || {};
  const allowed = config.allowed_queue_ids;
  if (
    !Array.isArray(allowed) ||
    allowed.length < 1 ||
    allowed.length > 64 ||
    !allowed.includes(config.fallback_queue_id)
  ) {
    errors.push(
      `Node "${nodeData.label || nodeId}" (AI Decision) requires allowed queues and a fallback from that list.`,
    );
  }
  const resultName = config.resultVariable || "ai_decision";
  if (!hasUniqueDecisionResult(node, nodes)) {
    errors.push(
      `Node "${nodeData.label || nodeId}" (AI Decision) requires a unique result variable; "${resultName}" is used by another decision.`,
    );
  }
  if (
    !validateVariableName(resultName).valid ||
    [
      "__proto__",
      "constructor",
      "prototype",
      "client_state",
      "global",
      "ai_handoff",
    ].includes(resultName)
  ) {
    errors.push(
      `Node "${nodeData.label || nodeId}" (AI Decision) has an invalid result variable.`,
    );
  }
  if (
    !Array.isArray(config.allowed_skills || []) ||
    (config.allowed_skills || []).length > 62 ||
    (config.allowed_skills || []).some(
      (s) =>
        !s?.name ||
        !Number.isInteger(s.proficiency) ||
        s.proficiency < 1 ||
        s.proficiency > 5,
    )
  ) {
    errors.push(
      `Node "${nodeData.label || nodeId}" (AI Decision) has invalid skills or proficiency levels.`,
    );
  }
  for (const output of [0, 1])
    if (
      !edges.some(
        (e) =>
          e.source === node.id &&
          String(e.sourceHandle ?? 0).replace(/^output-/, "") ===
            String(output),
      )
    ) {
      errors.push(
        `Node "${nodeData.label || nodeId}" (AI Decision) must connect both Decision and Fallback outputs.`,
      );
    }
  return errors;
}
