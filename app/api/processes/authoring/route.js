import { withPermission } from "@/lib/authz/guard";
import { processPool, permittedObject } from "@/lib/processes/http";
import { schemaPaths } from "@/lib/processes/authoring-fields.mjs";
import { getAllVariableNames } from "@/lib/variable-utils";
import { parseSetting, isCallableAppFlow } from "@/lib/processes/catalog.mjs";
import {
  resolveScope,
  queueInScope,
  teamInScope,
  agentInScope,
} from "@/lib/authz/scope.mjs";

export const GET = withPermission(
  ["process_definitions:update", "call_flows:create", "call_flows:update"],
  async (request, _ctx, authz) => {
    const db = processPool();
    const flowId = new URL(request.url).searchParams.get("flowId");
    const canDesign = permittedObject(
      authz,
      "process_definitions:update",
      "process_definitions",
      flowId,
    );
    const canEditHost =
      flowId &&
      permittedObject(authz, "call_flows:update", "call_flows", flowId);
    const canReadProcesses = authz.can("process_definitions:read");
    // Process designers need names for binding a parent and the variable names
    // of approved children. This catalogue never returns the flow graph.
    const referencePermission = authz.can("call_flows:read")
      ? "call_flows:read"
      : "process_definitions:update";
    const visibleReference = (f) =>
      (canDesign || authz.can("call_flows:read")) &&
      permittedObject(authz, referencePermission, "call_flows", f.id);
    const list = async (sql, params = []) => (await db.query(sql, params)).rows;
    const scopedList = async (permission, sql, predicate) => {
      if (!authz.can(permission)) return [];
      const [rows, scope] = await Promise.all([
        list(sql),
        resolveScope(db, authz.user, authz.access, permission),
      ]);
      return rows.filter((row) => predicate(scope, row.id));
    };
    const approvedFlows = parseSetting(process.env.PROCESS_CALLABLE_FLOWS, []);
    const [
      forms,
      queues,
      skills,
      schedules,
      teams,
      users,
      flows,
      versions,
      tools,
      children,
    ] = await Promise.all([
      canDesign && authz.can("forms:read")
        ? list(
            "SELECT id,name,schema FROM form_definitions WHERE status='published' ORDER BY name",
          )
        : [],
      canDesign
        ? scopedList(
            "queues:read",
            `SELECT q.id,q.name,q.display_name,q.routing_strategy,q.active FROM cc_queues q
          JOIN cc_queue_channels c ON c.queue_id=q.id AND c.channel='task' AND c.enabled WHERE q.enabled ORDER BY q.name`,
            queueInScope,
          )
        : [],
      canDesign
        ? list("SELECT id,name FROM skills WHERE is_active ORDER BY name")
        : [],
      canDesign
        ? list(`SELECT r.id,r.kind,v.document->>'name' AS name FROM cc_schedule_resources r
          JOIN cc_schedule_revisions v ON v.resource_id=r.id AND v.revision=r.published_revision
          WHERE r.archived_at IS NULL ORDER BY name`)
        : [],
      canDesign
        ? scopedList(
            "teams:read",
            "SELECT id,name FROM agent_groups WHERE is_active ORDER BY name",
            teamInScope,
          )
        : [],
      canDesign
        ? scopedList(
            "users:read",
            `SELECT id,COALESCE(NULLIF(trim(concat_ws(' ', first_name,last_name)),''),username) AS name
          FROM users WHERE active ORDER BY name`,
            agentInScope,
          )
        : [],
      canDesign || authz.can("call_flows:read")
        ? list(
            `SELECT id,name FROM voice_flows WHERE metadata->>'flowKind' IS DISTINCT FROM 'process' ORDER BY name`,
          )
        : [],
      canReadProcesses || canEditHost
        ? list(
            `WITH latest AS (
          SELECT DISTINCT ON (flow_id) flow_id AS id,name,retired_at,graph FROM cc_process_versions ORDER BY flow_id,version DESC
        ) SELECT id,name,start.config->'inputSchema' AS schema,
          COALESCE(start.config->'allowedFlows' ? $2 AND start.config->'sources' ? 'flow',false) AS launchable,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('type',event,'schema',shape)),'[]')
          FROM jsonb_array_elements(graph->'nodes') n CROSS JOIN LATERAL
          (VALUES(n->'data'->'config'->>'eventType',n->'data'->'config'->'outputSchema'),
                 (n->'data'->'config'->>'progressType',n->'data'->'config'->'progressSchema')) e(event,shape)
          WHERE n->'data'->>'nodeType'='process_wait' AND n->'data'->'config'->>'principal'=$1 AND event IS NOT NULL AND event<>'') AS contracts
          FROM latest CROSS JOIN LATERAL (SELECT n->'data'->'config' AS config FROM jsonb_array_elements(graph->'nodes') n
          WHERE n->'data'->>'nodeType'='process_start' LIMIT 1) start WHERE retired_at IS NULL ORDER BY name`,
            ["flow:" + flowId, flowId],
          )
        : [],
      canDesign
        ? list(
            `SELECT s.id,s.name AS server_name,t.name,t.title,t.input_schema FROM mcp_servers s JOIN mcp_server_tools t ON t.mcp_server_id=s.id WHERE s.enabled AND t.enabled AND (s.allowed_tools IS NULL OR s.allowed_tools='[]'::jsonb OR s.allowed_tools ? t.name)`,
          )
        : [],
      canDesign && approvedFlows.length
        ? list(
            "SELECT id,name,nodes,edges,variables FROM voice_flows WHERE id=ANY($1::text[]) ORDER BY name",
            [approvedFlows],
          )
        : [],
    ]);
    const visibleFlows = flows.filter(visibleReference);
    const callable = children
      .filter((f) => visibleReference(f) && isCallableAppFlow(f.nodes))
      .map((f) => ({
        id: f.id,
        name: f.name,
        variables: getAllVariableNames({ ...f, globalVariables: f.variables }),
      }));
    const bindings = Object.entries(
      parseSetting(process.env.PROCESS_MCP_BINDINGS, {}),
    ).flatMap(([id, binding]) => {
      const t = tools.find(
        (t) => t.id === binding.serverId && t.name === binding.tool,
      );
      return t
        ? [
            {
              id,
              name: [t.server_name, t.title || t.name].join(" · "),
              inputSchema: t.input_schema,
            },
          ]
        : [];
    });
    const principals = canDesign
      ? parseSetting(process.env.PROCESS_INTEGRATION_CLIENTS, [])
          .filter((p) => p.flows?.includes(flowId))
          .map(({ id, events }) => ({ id, events: events || [] }))
      : [];
    return Response.json(
      {
        forms: forms.filter((f) =>
          permittedObject(authz, "forms:read", "forms", f.id),
        ),
        queues,
        skills,
        schedules,
        teams,
        users,
        flows: visibleFlows,
        callable,
        processes: versions
          .filter((v) =>
            canReadProcesses
              ? permittedObject(
                  authz,
                  "process_definitions:read",
                  "process_definitions",
                  v.id,
                )
              : canEditHost && (v.launchable || v.contracts.length > 0),
          )
          .map(({ schema, contracts, ...v }) => {
            const eventPaths = new Map();
            for (const { type, schema: shape } of contracts) {
              const paths = eventPaths.get(type) || new Set();
              for (const path of schemaPaths(shape).keys()) paths.add(path);
              eventPaths.set(type, paths);
            }
            return {
              ...v,
              inputPaths: [...schemaPaths(schema).keys()],
              events: [...eventPaths.keys()],
              eventPaths: Object.fromEntries(
                [...eventPaths].map(([key, paths]) => [key, [...paths]]),
              ),
            };
          }),
        bindings,
        principals,
        connections: canDesign
          ? Object.keys(
              parseSetting(process.env.PROCESS_INTEGRATION_CONNECTIONS, {}),
            )
          : [],
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
);
