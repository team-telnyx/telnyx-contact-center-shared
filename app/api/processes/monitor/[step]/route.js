import { withPermission } from "@/lib/authz/guard";
import { processPool, visibleCase } from "@/lib/processes/http";
import { event, lockedStep, stageScopeJoin, transaction } from "@/lib/processes/runtime.mjs";
import { reassignQueuedTask, reprioritizeQueuedTask } from "@/lib/acd/text-lifecycle.mjs";
import { processError } from "@/lib/processes/catalog.mjs";
import { endClock, resumeClocks } from "@/lib/processes/sla.mjs";

async function scopedStage(db, id, authz) {
  const ctx = await lockedStep(db, id);
  const row = (
    await db.query(
      `SELECT stage_scope.queue_id,stage_scope.assignee,COALESCE(a.agent_id,s.assignee) AS owner
       FROM cc_process_steps s
       LEFT JOIN acd_text_assignments a ON a.work_item_id=s.work_id AND a.state='active'
       ${stageScopeJoin} WHERE s.id=$1`,
      [id],
    )
  ).rows[0];
  if (!visibleCase(authz.scope, row))
    throw processError("Stage outside your scope", 403);
  return { ...ctx, owner: row.owner };
}
export const GET = withPermission(
  "process_instances:monitor",
  async (_request, { params }, authz) => {
    const { step } = await params;
    return Response.json(
      await transaction(processPool(), async (db) => {
        const ctx = await scopedStage(db, step, authz);
        const rows = await db.query(
          `SELECT e.id,e.kind,e.occurred_at,e.actor,e.detail->>'reason' reason,s.node_id,
      CASE WHEN e.kind='inference_usage' THEN jsonb_build_object('model',e.detail->'model','latencyMs',e.detail->'latencyMs','promptTokens',e.detail->'promptTokens','completionTokens',e.detail->'completionTokens') END AS usage,
      c.started_at,c.due_at,c.ended_at,c.breached
      FROM cc_process_events e LEFT JOIN cc_process_steps s ON s.id=e.step_id LEFT JOIN cc_process_clocks c ON c.step_id=s.id
      WHERE e.instance_id=$1 AND ($2::boolean=false OR e.step_id=$3) ORDER BY e.id DESC LIMIT 200`,
          [ctx.instance.id, Boolean(authz.scope?.restricted), step],
        );
        return { events: rows.rows };
      }),
    );
  },
);
async function operate(request, context) {
  const body = await request.json();
  const permission = {
    retry: "process_instances:retry",
    notify: "process_instances:notify",
    cancel: "process_instances:cancel",
    priority: "process_instances:reprioritize",
    reassign: "process_instances:reassign",
  }[body.action];
  if (!permission)
    return Response.json({ error: "Unknown action" }, { status: 400 });
  return withPermission(permission, async (_request, { params }, authz) => {
    const { step } = await params;
    const result = await transaction(processPool(), async (db) => {
      if (["priority", "reassign"].includes(body.action))
        await db.query("SELECT pg_advisory_xact_lock(741901,5)");
      const {
        instance,
        step: stage,
        owner,
      } = await scopedStage(db, step, authz);
      if (stage.ended_at || stage.state !== body.expectedState)
        throw processError("Stage changed, refresh the monitor", 409);
      const reason = String(body.reason || "").trim();
      if (!reason || reason.length > 500)
        throw processError(
          "Supply an intervention reason (up to 500 characters)",
        );
      const actor = String(authz.user.id);
      if (body.action === "retry") {
        if (stage.state !== "incident")
          throw processError("Only incidents can be retried", 409);
        await db.query(
          "UPDATE cc_process_steps SET state='ready',lease=NULL,lease_until=NULL,deadline=NULL,error=NULL WHERE id=$1",
          [step],
        );
        await db.query(
          "UPDATE cc_process_instances SET state='running' WHERE id=$1",
          [instance.id],
        );
      } else if (body.action === "notify") {
        if (!owner && !stage.queue_id)
          throw processError("No current assignee or stage queue", 409);
        await db.query(
          `WITH delivered AS (INSERT INTO cc_process_notices(instance_id,step_id,recipient,message)
          SELECT $1,$2,recipient,$3 FROM (SELECT $4::text recipient WHERE $4 IS NOT NULL UNION
          SELECT user_id FROM cc_queue_user_assignments WHERE $4 IS NULL AND queue_id=$5 AND enabled AND deactivated_at IS NULL) recipients RETURNING id,recipient,instance_id)
          SELECT pg_notify(\'cc_events\',json_build_object(\'topic\',\'process.\'||recipient||\'.notice\',\'payload\',json_build_object(\'id\',id,\'kind\',\'notice\',\'instanceId\',instance_id))::text) FROM delivered`,
          [instance.id, step, reason, owner, stage.queue_id],
        );
      } else if (body.action === "reassign") {
        const destination = String(body.queueId || "").trim();
        if (
          !destination ||
          !visibleCase(authz.scope, { queue_id: destination, assignee: null })
        )
          throw processError("Destination outside queue scope", 403);
        await reassignQueuedTask(db, {
          workItemId: stage.work_id, sourceQueueId: stage.queue_id, destination, actor,
        });
        await db.query("UPDATE cc_process_steps SET queue_id=$2 WHERE id=$1", [
          step,
          destination,
        ]);
      } else if (body.action === "priority") {
        await reprioritizeQueuedTask(db, stage.work_id, Number(body.priority));
      } else {
        if (stage.work_id || ["working", "sending"].includes(stage.state))
          throw processError(
            "Resolve active or dispatched work before cancellation",
            409,
          );
        await db.query(
          "UPDATE cc_process_steps SET state='cancelled',ended_at=now() WHERE id=$1",
          [step],
        );
        await db.query(
          "UPDATE cc_process_instances SET state='cancelled',ended_at=now() WHERE id=$1",
          [instance.id],
        );
        await resumeClocks(db, instance.id);
        await endClock(db, instance.id, step);
        await endClock(db, instance.id, null);
      }
      await event(db, instance.id, step, "supervisor_" + body.action, actor, {
        reason,
      });
      return { ok: true };
    });
    return Response.json(result);
  })(request, context);
}
export const POST = withPermission(
  [
    "process_instances:retry",
    "process_instances:notify",
    "process_instances:cancel",
    "process_instances:reprioritize",
    "process_instances:reassign",
  ],
  operate,
);
