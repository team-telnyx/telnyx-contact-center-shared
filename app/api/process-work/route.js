import { withPermission } from "@/lib/authz/guard";
import { processPool, visibleCase } from "@/lib/processes/http";
export const GET = withPermission(
  "process_work:handle",
  async (_req, _ctx, authz) => {
    const db = processPool(),
      actor = String(authz.user.id);
    const rows = (
      await db.query(
        `SELECT s.id,s.instance_id,s.queue_id,s.assignee,i.origin_id,v.name FROM cc_process_steps s
 JOIN cc_process_instances i ON i.id=s.instance_id JOIN cc_process_versions v USING(flow_id,version)
 WHERE s.state='human' AND s.ended_at IS NULL AND ((s.assignee=$1 AND EXISTS
 (SELECT 1 FROM acd_segments seg WHERE seg.work_item_id=i.origin_id AND seg.agent_id=$1 AND seg.ended_at IS NULL))
 OR EXISTS(SELECT 1 FROM acd_text_assignments a WHERE a.work_item_id=s.work_id AND a.agent_id=$1 AND a.state='active'))
 ORDER BY s.started_at`,
        [actor],
      )
    ).rows;
    const alerts = (
      await db.query(
        `SELECT a.id,a.kind,a.created_at,c.instance_id,c.step_id FROM cc_process_alerts a
 JOIN cc_process_clocks c ON c.id=a.clock_id WHERE a.recipient=$1 ORDER BY a.id DESC LIMIT 20`,
        [actor],
      )
    ).rows;
    const notices = (
      await db.query(
        "SELECT id,instance_id,message FROM cc_process_notices WHERE recipient=$1 ORDER BY id DESC LIMIT 20",
        [actor],
      )
    ).rows;
    return Response.json({
      notices,
      work: rows.filter((r) =>
        visibleCase(authz.scope, { ...r, assignee: actor }),
      ),
      alerts,
    });
  },
);
