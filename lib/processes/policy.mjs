import Ajv from "ajv";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  checkProcessGraph,
  isCallableAppFlow,
  configOf,
  object,
  parseSetting,
  processError,
  valueAt,
} from "./catalog.mjs";

const validator = new Ajv({ allErrors: false, ownProperties: true });
export const closedSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};
export function assertShape(schema, data) {
  let validate;
  try {
    validate = validator.compile(schema);
  } catch {
    throw processError("Invalid JSON Schema");
  }
  if (validate.$async) throw processError("Use a synchronous JSON Schema");
  if (!validate(data))
    throw processError(
      "Invalid data: " + validator.errorsText(validate.errors),
      422,
    );
}
export function schemaSetting(value) {
  const schema = parseSetting(value, closedSchema);
  if (
    !object(schema) ||
    schema.type !== "object" ||
    schema.additionalProperties !== false
  )
    throw processError(
      "Use an object schema with additionalProperties set to false",
    );
  try {
    if (validator.compile(schema).$async)
      throw new Error("Asynchronous schema");
  } catch {
    throw processError("Invalid JSON Schema");
  }
  return schema;
}
export function digest(value) {
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (object(v))
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sorted(v[k])]),
      );
    return v;
  }
  return createHash("sha256")
    .update(JSON.stringify(sorted(value)))
    .digest("hex");
}
export function integrationPrincipal(request) {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token || token.length < 24)
    throw processError("Integration credential required", 401);
  const actual = createHash("sha256").update(token).digest();
  const entries = parseSetting(process.env.PROCESS_INTEGRATION_CLIENTS, []);
  const principal = entries.find(
    (p) =>
      /^[a-f0-9]{64}$/i.test(p.sha256) &&
      timingSafeEqual(Buffer.from(p.sha256, "hex"), actual),
  );
  if (!principal?.id || principal.id.startsWith("flow:"))
    throw processError("Invalid integration credential", 401);
  return principal;
}
export function connection(id) {
  const registry = parseSetting(
    process.env.PROCESS_INTEGRATION_CONNECTIONS,
    {},
  );
  if (!Object.hasOwn(registry, id))
    throw processError("Integration connection is unavailable");
  const c = registry[id],
    url = new URL(c.url);
  if (url.protocol !== "https:" || url.username || url.password)
    throw processError("Use an HTTPS integration connection");
  return c;
}
export async function pinGraph(db, flow) {
  const graph = {
    nodes: structuredClone(flow.nodes),
    edges: structuredClone(flow.edges),
  };
  const checked = checkProcessGraph(graph, { publish: true });
  if (!checked.valid) throw processError(checked.errors[0]);
  for (const node of graph.nodes) {
    const type = node.data.nodeType,
      c = (node.data.config ||= {});
    c.inputMap = parseSetting(c.inputMap, {});
    c.outputMap = parseSetting(c.outputMap, {});
    for (const mapping of [c.inputMap, c.outputMap]) {
      if (!object(mapping)) throw processError("Invalid mapping");
      for (const [dest, src] of Object.entries(mapping)) {
        valueAt({}, dest);
        valueAt({}, src);
      }
    }
    c.sla = parseSetting(c.sla, null);
    if (c.sla) {
      if (
        !Number.isFinite(c.sla.hours) ||
        c.sla.hours <= 0 ||
        c.sla.hours > 24 * 90
      )
        throw processError("SLA must be between zero and 90 days");
      const warning = c.sla.warningPercent ?? 80;
      if (!Number.isFinite(warning) || warning <= 0 || warning >= 100)
        throw processError("Invalid SLA warning threshold");
      for (const key of ["warningRecipients", "breachRecipients"]) {
        const rules = c.sla[key] ?? [];
        if (
          !Array.isArray(rules) ||
          rules.length > 100 ||
          rules.some(
            (r) =>
              typeof r !== "string" ||
              !/^(assignee|queue|supervisors|team:.+|user:.+)$/.test(r),
          )
        )
          throw processError("Invalid SLA recipients");
      }
      if (c.sla.scheduleId) {
        const ids = [c.sla.scheduleId, ...(c.sla.calendarIds || [])];
        const resources = (
          await db.query(
            `SELECT r.id,r.kind,v.document FROM cc_schedule_resources r JOIN cc_schedule_revisions v
          ON v.resource_id=r.id AND v.revision=r.published_revision WHERE r.id=ANY($1) AND r.archived_at IS NULL`,
            [ids],
          )
        ).rows;
        c.sla.schedule = resources.find(
          (r) => r.kind === "schedule" && r.id === ids[0],
        )?.document?.definition;
        c.sla.calendars = ids
          .slice(1)
          .map(
            (id) =>
              resources.find((r) => r.kind === "calendar" && r.id === id)
                ?.document,
          );
        if (!c.sla.schedule || c.sla.calendars.some((v) => !v))
          throw processError("Publish the SLA schedule and calendars first");
      } else {
        delete c.sla.schedule;
        delete c.sla.calendars;
      }
    }
    if (type === "process_start") {
      c.inputSchema = schemaSetting(c.inputSchema);
      c.allowedFlows = parseSetting(c.allowedFlows, []);
      if (
        !Array.isArray(c.allowedFlows) ||
        c.allowedFlows.some((id) => typeof id !== "string" || !id)
      )
        throw processError("Invalid parent flow bindings");
      c.sources = parseSetting(c.sources, ["forms", "assist", "api", "flow"]);
      if (
        !Array.isArray(c.sources) ||
        !c.sources.length ||
        c.sources.some((s) => !["forms", "assist", "api", "flow"].includes(s))
      )
        throw processError("Invalid process launch sources");
    }
    if (type === "ai_decision") {
      const active = await db.query(
        "SELECT id FROM cc_queues WHERE enabled AND active AND id = ANY($1::text[])",
        [c.allowed_queue_ids],
      );
      if (active.rowCount !== new Set(c.allowed_queue_ids).size)
        throw processError("Choose active queues for AI Decision");
    }
    if (type === "process_mcp") {
      const binding = parseSetting(process.env.PROCESS_MCP_BINDINGS, {})[
        c.binding
      ];
      if (!binding?.serverId || !binding.tool)
        throw processError("Choose an approved MCP binding");
      const tool = (
        await db.query(
          `SELECT t.schema_hash FROM mcp_server_tools t JOIN mcp_servers s ON s.id=t.mcp_server_id
        WHERE s.enabled AND t.enabled AND s.id=$1 AND t.name=$2`,
          [binding.serverId, binding.tool],
        )
      ).rows[0];
      if (!tool) throw processError("MCP tool unavailable");
      c.serverId = binding.serverId;
      c.tool = binding.tool;
      c.toolHash = tool.schema_hash;
    }
    if (type === "process_child") {
      const allowed = parseSetting(process.env.PROCESS_CALLABLE_FLOWS, []);
      if (!allowed.includes(c.childId))
        throw processError("Choose an approved callable flow");
      const child = (
        await db.query(
          "SELECT id,nodes,edges,variables FROM voice_flows WHERE id=$1",
          [c.childId],
        )
      ).rows[0];
      if (!isCallableAppFlow(child?.nodes))
        throw processError(
          "Use an HTTP-initiated App Flow with callable steps",
        );
      c.child = child;
      c.resultMap = parseSetting(c.resultMap, {});
      if (!object(c.resultMap))
        throw processError("Set the child result mapping");
      for (const [dest, src] of Object.entries(c.resultMap)) {
        valueAt({}, dest);
        valueAt({}, src);
      }
    }
    if (
      [
        "process_inference",
        "process_wait",
        "process_request",
        "process_child",
        "process_mcp",
      ].includes(type)
    )
      c.outputSchema = schemaSetting(c.outputSchema);
    if (type === "process_inference" && (!c.model || !c.instructions))
      throw processError("Select a model and enter instructions");
    if (type === "process_request" || (type === "process_wait" && c.connection))
      connection(c.connection);
    if (type === "process_wait" && c.progressType) {
      if (c.progressType === c.eventType)
        throw processError(
          "Progress and completion events need distinct types",
        );
      c.progressSchema = schemaSetting(c.progressSchema);
      c.progressMap = parseSetting(c.progressMap, {});
      for (const [dest, src] of Object.entries(c.progressMap)) {
        valueAt({}, dest);
        valueAt({}, src);
      }
    }
    if (type === "process_wait" && c.pollConnection) {
      connection(c.pollConnection);
      valueAt({}, c.pollField);
      c.pollSeconds = Number(c.pollSeconds || 60);
      if (
        !Number.isInteger(c.pollSeconds) ||
        c.pollSeconds < 10 ||
        c.pollSeconds > 86400
      )
        throw processError(
          "Use a polling interval between 10 and 86400 seconds",
        );
    }
    if (type === "process_wait" && (!c.eventType || !c.principal))
      throw processError("Set an event type and integration principal");
    if (
      c.timeoutHours &&
      !(Number(c.timeoutHours) > 0 && Number(c.timeoutHours) <= 2160)
    )
      throw processError("Invalid wait timeout");
    if (
      type === "process_rework" &&
      (!Number.isInteger(Number(c.limit)) ||
        Number(c.limit) < 1 ||
        Number(c.limit) > 100 ||
        !graph.edges.some(
          (e) =>
            e.source === node.id &&
            /^(output-)?1$/.test(String(e.sourceHandle)),
        ))
    )
      throw processError(
        "Set a repeat limit (1–100) and connect its limit output",
      );
    if (type === "process_branch") {
      valueAt({}, c.field);
      if (
        !graph.edges.some(
          (e) =>
            e.source === node.id &&
            /^(output-)?1$/.test(String(e.sourceHandle)),
        )
      )
        throw processError("Connect both branch outcomes");
    }
    if (type === "process_status" && !c.status)
      throw processError("Enter a business status");
    if (type === "process_form") {
      const row = (
        await db.query(
          `SELECT d.name,v.* FROM form_definitions d JOIN form_versions v ON d.id=v.form_id AND d.version=v.version
        WHERE d.id::text=$1 AND d.status='published' AND d.schema=v.schema AND d.layout=v.layout`,
          [c.formId],
        )
      ).rows[0];
      if (!row)
        throw processError(
          "Publish the selected form before publishing the process",
        );
      const queue = (
        await db.query(
          `SELECT q.routing_strategy FROM cc_queues q
           JOIN cc_queue_channels c ON c.queue_id=q.id AND c.channel='task' AND c.enabled
           WHERE q.id=$1 AND q.enabled`, [c.queueId],
        )
      ).rows[0];
      if (!queue) throw processError("Select a fallback queue with the Task channel enabled");
      c.skills = parseSetting(c.skills, {});
      if (
        !object(c.skills) ||
        Object.values(c.skills).some(
          (v) => !Number.isInteger(v) || v < 1 || v > 10,
        )
      )
        throw processError("Use skill proficiency levels from 1 to 10");
      if (
        c.priority != null &&
        (!Number.isInteger(Number(c.priority)) ||
          Number(c.priority) < 0 ||
          Number(c.priority) > 100)
      )
        throw processError("Use priority from 0 to 100");
      if (
        Object.keys(c.skills).length &&
        !/skill/i.test(queue.routing_strategy)
      )
        throw processError("Choose a skills-based queue");
      c.fields = parseSetting(c.fields, {});
      if (!object(c.fields) || !Object.keys(c.fields).length)
        throw processError("Map at least one form field");
      for (const [id, rule] of Object.entries(c.fields)) {
        if (
          !row.schema.fields.some((f) => f.id === id) ||
          !["read", "edit"].includes(rule.mode)
        )
          throw processError("Invalid form field policy");
        valueAt({}, rule.path);
      }
      const paths = Object.values(c.fields).map((rule) => rule.path);
      if (
        paths.some((path, i) =>
          paths.some(
            (other, j) =>
              i !== j && (path === other || path.startsWith(other + ".")),
          ),
        )
      )
        throw processError(
          "Form fields need distinct, non-overlapping case paths",
        );
      if (Object.keys(c.outputMap).length)
        throw processError("Use stage field permissions to map a human form");
      c.form = {
        id: row.form_id,
        name: row.name,
        version: row.version,
        schema: row.schema,
        layout: row.layout,
        theme: row.theme,
      };
    }
  }
  return graph;
}
