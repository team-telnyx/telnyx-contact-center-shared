import test from "node:test";
import assert from "node:assert/strict";
import { loadRoute } from "./helpers/route-harness.mjs";

// Logic and HTTP nodes record their error events with the flow id from the
// execution state. They used to read an undeclared `executionState`, so every
// error path threw a ReferenceError instead of reporting the real problem.
async function loadEngine({ evaluateExpression } = {}) {
  const events = [];
  const engine = await loadRoute("lib/voice-flow-engine.js", {
    "@/config/voice-flow-nodes.js": { getNodeById: (id) => ({ id }) },
    "@/lib/call-monitor-store.js": {
      addNodeActivation: () => {},
      addNodeExecutionEvent: (...args) => events.push(args),
    },
    "@/lib/variable-utils.js": { replaceTemplateVariables: (value) => value },
    "@/lib/expression-engine.js": {
      evaluateExpression: evaluateExpression || (() => ({ success: true, result: "" })),
      evaluateCondition: () => ({ success: true, result: true }),
    },
    "./voice/logging.mjs": {
      voiceRuntimePayload: (value) => value,
      voiceFlowLogger: { debug() {}, info() {}, warn() {}, error() {} },
    },
  });
  return { engine, events };
}

const executionState = { flowId: "flow-1", variables: {}, globalVariables: {} };
const nodeOf = (nodeType, config = {}) => ({
  id: `${nodeType}-node`,
  type: "customNode",
  data: { nodeType, label: nodeType, config },
});

for (const [nodeType, config, expectedError] of [
  ["condition", {}, "Condition node missing operator"],
  ["switch", {}, "Switch node missing variable to evaluate"],
  ["set_variable", {}, "Set variable node missing variable name"],
  ["set_variable", { variableName: "x" }, "Set variable node missing expression"],
  ["logic_gate", {}, "Logic gate node missing operator"],
  ["http_request_action", {}, "HTTP request node missing URL"],
]) {
  test(`${nodeType} config error is reported with the flow id: ${expectedError}`, async () => {
    const { engine, events } = await loadEngine();
    const result = await engine.executeFlowNode(
      nodeOf(nodeType, config),
      "call-1",
      {},
      executionState,
    );

    assert.equal(result.success, false);
    assert.equal(result.error, expectedError);
    assert.equal(events.length, 1);
    const [callControlId, eventNodeType, nodeId, , details, success, , flowId] = events[0];
    assert.equal(callControlId, "call-1");
    assert.equal(eventNodeType, nodeType);
    assert.equal(nodeId, `${nodeType}-node`);
    assert.deepEqual(details, { error: expectedError });
    assert.equal(success, false);
    assert.equal(flowId, "flow-1");
  });
}

test("set_variable evaluation failure reaches its catch block with the flow id", async () => {
  const { engine, events } = await loadEngine({
    evaluateExpression: () => {
      throw new Error("expression exploded");
    },
  });
  const result = await engine.executeFlowNode(
    nodeOf("set_variable", { variableName: "x", expression: "1 +" }),
    "call-1",
    {},
    executionState,
  );

  assert.deepEqual(result, { success: false, error: "expression exploded" });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0][4], { error: "expression exploded" });
  assert.equal(events[0][7], "flow-1");
});

test("missing generated lookup filters and HTTP inputs take the error exit before sending a request", async () => {
  for (const [type, inputTemplate, config] of [
    ["data_action", "database0", { dataSource: "contacts", action: "list", queryParams: { email: "" } }],
    ["data_action", "database3", { dataSource: "kb_articles", action: "list", queryParams: { q: "{{request_payload.subject}}" } }],
    ["http_request_action", "http2", { method: "GET", queryParams: { case_id: " " } }],
    ["http_request_action", "form3", { method: "POST", bodyType: "params", bodyParams: { subject: "Test" } }],
  ]) {
    const { engine, events } = await loadEngine();
    const node = nodeOf(type, config);
    node.data.inputTemplate = inputTemplate;
    const result = await engine.executeFlowNode(node, "call-1", {}, executionState);
    assert.equal(result.success, false);
    assert.equal(result.output, 1);
    assert.match(result.error, /Missing request input/);
    assert.equal(events.at(-1).at(-1), executionState.flowId);
  }
});

test("free-form Copilot requests never silently drop a filter or send an empty input", async () => {
  for (const queryParams of [
    {}, { page: "1", pageSize: "50" }, { email: " " }, { email: "{{form_payload.email}}" },
    { company: "QA", email: "" }, { unused_filter: "anything" },
  ]) {
    const { engine } = await loadEngine();
    const node = nodeOf("data_action", { dataSource: "contacts", action: "list", queryParams });
    node.data.copilot = true;
    const result = await engine.executeFlowNode(node, "call-1", {}, executionState);
    assert.equal(result.output, 1);
    assert.match(result.error, /Missing request input: queryParams/);
  }
  const { engine } = await loadEngine();
  const node = nodeOf("http_request_action", { method: "GET", queryParams: { case_id: "" } });
  node.data.copilot = true;
  assert.equal((await engine.executeFlowNode(node, "call-1", {}, executionState)).output, 1);
});

test("generated writes reject blank fields, missing template keys and unresolved record IDs before I/O", async () => {
  for (const [action, fields, recordId, expected] of [
    ["create", { first_name: "Alex", email_address_1: "{{form_payload.email}}" }, "", "fields.email_address_1"],
    ["create", { first_name: "Alex" }, "", "fields.email_address_1"],
    ["create", { first_name: "", email_address_1: "alex@example.invalid" }, "", "fields.first_name"],
    ["update", { phone: "  " }, "contact", "fields.phone"],
    ["update", { phone: "1234" }, "{{form_payload.id}}", "recordId"],
    ["read", {}, "", "recordId"],
  ]) {
    const { engine } = await loadEngine();
    const node = nodeOf("data_action", { dataSource: "contacts", action, fields, recordId });
    node.data.copilot = true;
    if (action === "create") node.data.inputTemplate = "form0";
    const result = await engine.executeFlowNode(node, "call-1", {}, executionState);
    assert.equal(result.output, 1);
    assert.equal(result.error, "Missing request input: " + expected);
  }
});
