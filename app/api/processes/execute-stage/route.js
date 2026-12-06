import { processPool, processResponse } from "@/lib/processes/http";
import { transaction, lockedStep } from "@/lib/processes/runtime.mjs";
import {
  mapFields,
  processError,
  parseSetting,
} from "@/lib/processes/catalog.mjs";
import { assertShape } from "@/lib/processes/policy.mjs";
import { callMcpTool } from "@/lib/mcp/mcp-tool-runner";
import { getMcpResponseVariablePayload } from "@/lib/mcp/mcp-argument-builder";
import { getMcpServerTool } from "@/lib/mcp/mcp-server-registry";
import { determineNextNodes, executeFlowNode } from "@/lib/voice-flow-engine";
import { initializeScheduleExecution } from "@/lib/schedules/runtime.mjs";

async function runChild(c, input, stepId) {
  if (!parseSetting(process.env.PROCESS_CALLABLE_FLOWS, []).includes(c.childId))
    throw processError("Callable flow binding was revoked", 403);
  const child = c.child,
    start = child.nodes.find((n) => n.data.nodeType === "http_request");
  const payload = {
      ...input,
      body: input,
      method: "POST",
      headers: {},
      query: {},
    },
    event = { data: { event_type: "http.request", payload } };
  const variable = start.data.config?.payloadVariable || "request_payload";
  const state = {
    flowId: child.id,
    callControlId: "process-" + stepId,
    variables: { payload, [variable]: payload },
    globalVariables: child.variables || {},
    lastOutput: 0,
  };
  if (child.nodes.some((n) => n.data.nodeType === "schedules"))
    await initializeScheduleExecution(child, state.callControlId, event);
  const queue = determineNextNodes(child, start, event, state);
  for (let count = 0; queue.length; count++) {
    if (count >= 100)
      throw processError("Callable flow step limit exceeded", 422);
    const n = queue.shift();
    if (n.data.nodeType === "flow_end") continue;
    const r = await executeFlowNode(n, state.callControlId, event, state);
    const failed = r?.success === false;
    state.lastOutput = Number.isInteger(r?.output) ? r.output : failed ? 1 : 0;
    Object.assign(state.variables, r?.variables || {});
    const next = determineNextNodes(child, n, event, state);
    if (failed && !next.length) throw processError("Child flow failed", 422);
    queue.push(...next);
  }
  return mapFields(state.variables, c.resultMap);
}

export function POST(request) {
  return processResponse(async () => {
    const lease = request.headers
      .get("authorization")
      ?.match(/^Bearer ([0-9a-f-]{36})$/i)?.[1];
    if (!lease) throw processError("Worker credential required", 401);
    const { stepId } = await request.json(),
      pool = processPool();
    const ctx = await transaction(pool, async (db) => {
      const result = await db.query(
        `UPDATE cc_process_steps SET dispatched_lease=lease WHERE id=$1 AND lease=$2 AND state='working'
        AND lease_until>now() AND dispatched_lease IS DISTINCT FROM lease RETURNING id`,
        [stepId, lease],
      );
      if (!result.rowCount)
        throw processError("Invalid or consumed stage lease", 403);
      return lockedStep(db, stepId);
    });
    const type = ctx.node.data.nodeType,
      c = ctx.node.data.config,
      input = mapFields(ctx.instance.data, c.inputMap);
    let result;
    if (type === "process_child") result = await runChild(c, input, stepId);
    else if (type === "process_mcp") {
      const current = parseSetting(process.env.PROCESS_MCP_BINDINGS, {})[
        c.binding
      ];
      if (current?.serverId !== c.serverId || current?.tool !== c.tool)
        throw processError("MCP binding was revoked", 403);
      const tool = await getMcpServerTool(c.serverId, c.tool);
      if (!tool?.enabled || tool.schema_hash !== c.toolHash)
        throw processError("MCP tool contract changed", 409);
      const response = await callMcpTool({
        serverId: c.serverId,
        toolName: c.tool,
        input,
      });
      if (response.isError)
        throw processError("MCP tool reported an error", 422);
      result = getMcpResponseVariablePayload(response);
    } else throw processError("Invalid executor", 403);
    assertShape(c.outputSchema, result);
    return result;
  });
}
