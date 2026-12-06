import { withPermission } from "@/lib/authz/guard";
import { processPool, visibleCase } from "@/lib/processes/http";
import { stageScopeJoin } from "@/lib/processes/runtime.mjs";
import { interactionScopeSql, resolveScope } from "@/lib/authz/scope.mjs";

const pageSize = 100;
const fields = {
  process: "flow_id",
  stage: "stage",
  queue: "queue_id",
  assignee: "assignee",
  state: "state",
  status: "business_status",
};
const slaConditions = {
  risk: "paused_at IS NULL AND ended_at IS NULL AND warning_at <= now() AND due_at >= now()",
  breach: "paused_at IS NULL AND due_at < COALESCE(ended_at, now())",
  paused: "paused_at IS NOT NULL AND ended_at IS NULL",
};

// Both the available choices and the totals are calculated before pagination.
function options(column, label = column) {
  return `(SELECT COALESCE(jsonb_agg(jsonb_build_object('value',value,'label',label) ORDER BY label,value),'[]')
    FROM (SELECT ${column} AS value, max(${label}) AS label FROM visible
      WHERE ${column} IS NOT NULL AND ${column} <> '' GROUP BY ${column}) choices)`;
}

export const GET = withPermission(
  "process_instances:monitor",
  async (request, _context, authz) => {
    const params = new URL(request.url).searchParams;
    const page = Math.max(
      1,
      Math.min(100000, parseInt(params.get("page"), 10) || 1),
    );
    const args = [];
    const param = (value) => "$" + args.push(value);
    const scope = interactionScopeSql(
      authz.scope,
      {
        queue: "stage_scope.queue_id",
        agent: "stage_scope.assignee",
        channel: "'task'",
      },
      args,
    );
    const from = params.get("from"),
      to = params.get("to");
    if (
      (from && !Number.isFinite(Date.parse(from))) ||
      (to && !Number.isFinite(Date.parse(to))) ||
      (from && to && Date.parse(from) >= Date.parse(to))
    ) {
      return Response.json(
        { error: "Invalid start date range" },
        { status: 400 },
      );
    }
    if (from)
      scope.push(
        "i.created_at >= " +
          param(new Date(from).toISOString()) +
          "::timestamptz",
      );
    if (to)
      scope.push(
        "i.created_at < " + param(new Date(to).toISOString()) + "::timestamptz",
      );
    const filters = [];
    for (const [key, column] of Object.entries(fields)) {
      const value = params.get(key);
      if (value) filters.push(column + " = " + param(value));
    }
    const search = params.get("q")?.trim().slice(0, 200);
    if (search)
      filters.push(
        `strpos(lower(concat_ws(' ', id, name, business_status, state, stage, queue_id, queue_name, assignee, assignee_name)), lower(${param(search)}::text)) > 0`,
      );
    const sla = params.get("sla");
    if (sla && Object.hasOwn(slaConditions, sla))
      filters.push(
        `EXISTS (SELECT 1 FROM cc_process_clocks f WHERE f.id IN (visible.case_clock,visible.stage_clock) AND ${slaConditions[sla]})`,
      );
    const db = processPool();
    const result = await db.query(
      `WITH visible AS MATERIALIZED (
    SELECT i.id,i.flow_id,i.version,i.state,i.business_status,i.created_at,i.ended_at,v.name,s.id step_id,s.state stage_state,s.queue_id,
      COALESCE(a.agent_id,s.assignee) assignee,COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,a.agent_id,s.assignee) assignee_name,
      COALESCE(NULLIF(q.display_name,''),q.name,s.queue_id) queue_name,w.state AS work_state,s.ended_at AS stage_ended_at,s.error,
      COALESCE(NULLIF(n.node->'data'->>'label',''),s.node_id) AS stage,c.id case_clock,sc.id stage_clock
    FROM cc_process_instances i JOIN cc_process_versions v USING(flow_id,version)
    LEFT JOIN LATERAL(SELECT * FROM cc_process_steps st WHERE st.instance_id=i.id ORDER BY (st.ended_at IS NULL) DESC,st.started_at DESC,st.id LIMIT 1)s ON true
    LEFT JOIN LATERAL(SELECT node FROM jsonb_array_elements(v.graph->'nodes') node WHERE node->>'id'=s.node_id)n ON true
    LEFT JOIN acd_text_assignments a ON a.work_item_id=s.work_id AND a.state='active'
    LEFT JOIN acd_work_items w ON w.id=s.work_id
    LEFT JOIN cc_queues q ON q.id=s.queue_id
    LEFT JOIN users u ON u.id=COALESCE(a.agent_id,s.assignee)
    ${stageScopeJoin}
    LEFT JOIN cc_process_clocks c ON c.instance_id=i.id AND c.step_id IS NULL
    LEFT JOIN cc_process_clocks sc ON sc.instance_id=i.id AND sc.step_id=s.id
    WHERE ${scope.join(" AND ") || "true"}
  ), filtered AS MATERIALIZED (SELECT * FROM visible WHERE ${filters.join(" AND ") || "true"}),
  page_rows AS (SELECT * FROM filtered ORDER BY created_at DESC,id LIMIT ${pageSize} OFFSET ${param((page - 1) * pageSize)}),
  paged AS (SELECT p.*,to_jsonb(c)-'policy' AS case_sla,to_jsonb(sc)-'policy' AS stage_sla FROM page_rows p
    LEFT JOIN cc_process_clocks c ON c.id=p.case_clock LEFT JOIN cc_process_clocks sc ON sc.id=p.stage_clock)
  SELECT (SELECT COALESCE(jsonb_agg(to_jsonb(paged)-'case_clock'-'stage_clock' ORDER BY created_at DESC,id),'[]') FROM paged) AS instances,
    (SELECT count(*)::int FROM filtered) AS total,
    (SELECT COALESCE(jsonb_object_agg(state,n),'{}') FROM (SELECT state,count(*) AS n FROM filtered GROUP BY state) counts) AS counts,
    jsonb_build_object('process',${options("flow_id", "name")},'stage',${options("stage")},'queue',${options("queue_id", "queue_name")},
      'assignee',${options("assignee", "assignee_name")},'status',${options("business_status")}) AS choices,
    (SELECT COALESCE(jsonb_agg(to_jsonb(alert) ORDER BY id DESC),'[]') FROM (
      SELECT a.id,a.kind,c.instance_id FROM cc_process_alerts a JOIN cc_process_clocks c ON c.id=a.clock_id
      JOIN paged ON paged.id=c.instance_id WHERE a.recipient=${param(String(authz.user.id))} ORDER BY a.id DESC LIMIT 20) alert) AS alerts`,
      args,
    );
    let destinations = [];
    if (authz.can("process_instances:reassign")) {
      const destinationScope = await resolveScope(
        db,
        authz.user,
        authz.access,
        "process_instances:reassign",
      );
      const { rows } =
        await db.query(`SELECT q.id AS value,COALESCE(NULLIF(q.display_name,''),q.name) AS label
      FROM cc_queues q JOIN cc_queue_channels c ON c.queue_id=q.id AND c.channel='task' AND c.enabled WHERE q.enabled ORDER BY label,q.id`);
      destinations = rows.filter((q) =>
        visibleCase(destinationScope, { queue_id: q.value, assignee: null }),
      );
    }
    const data = result.rows[0];
    return Response.json(
      { ...data, destinations, page, hasMore: page * pageSize < data.total },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
);
