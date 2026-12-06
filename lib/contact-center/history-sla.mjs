import { interactionScopeSql } from "../authz/scope.mjs";
import { slaSummary } from "../acd/sla-report-summary.mjs";

// Keep each queue visit and the policy in force at that time, even after a transfer.
export async function historyMeasurements(db, ids, scopes) {
  const params = [ids];
  const conditions = scopes.flatMap((scope) =>
    interactionScopeSql(
      scope,
      {
        queue: "s.queue_id",
        channel: "s.channel",
        agent: "COALESCE(s.service_agent_id, handler.agent_id)",
      },
      params,
    ),
  );
  const { rows } = await db.query(
    `
    SELECT s.work_item_id, s.state, s.started_at AS started, s.deadline_at AS deadline,
      s.served_at AS served, s.ended_at AS ended, s.excluded_reason AS reason,
      s.policy->>'source' AS source, s.policy->>'serviceEvent' AS event,
      (s.policy->>'targetPercentage')::float AS target, q.name AS queue
    FROM acd_sla_status s LEFT JOIN cc_queues q ON q.id=s.queue_id
    LEFT JOIN LATERAL (SELECT a.agent_id FROM acd_segments a WHERE a.work_item_id=s.work_item_id
       AND a.kind='agent' AND a.queue_id IS NOT DISTINCT FROM s.queue_id AND a.started_at>=s.started_at
       ORDER BY a.seq LIMIT 1) handler ON s.service_agent_id IS NULL
    WHERE s.work_item_id=ANY($1::uuid[]) ${conditions.map((c) => " AND " + c).join("")}
    ORDER BY s.started_at,s.id`,
    params,
  );
  const result = new Map();
  for (const { work_item_id: id, ...row } of rows) {
    if (!result.has(id)) result.set(id, []);
    result.get(id).push(row);
  }
  return result;
}

export function summarizeMeasurements(rows) {
  const summary = slaSummary(rows.map((r) => ({ state: r.state, total: 1, target_sum: r.target })));
  if (rows.some((r) => ["met", "breached", "unserved"].includes(r.state) && r.target == null))
    summary.target = null;
  return summary;
}
