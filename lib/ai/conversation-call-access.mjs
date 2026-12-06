import { getPostgresPool } from '../postgres.mjs';
import { workItemInScope } from '../authz/scope.mjs';

/** A secondary-account lookup must name one locally known, authorized AI call. */
export async function canReadConversationCall(callControlId, scope, {
  db = getPostgresPool(), inScope = workItemInScope,
} = {}) {
  if (!callControlId || !scope || !db) return false;
  const { rows } = await db.query(
    `SELECT id, queue_id, channel FROM acd_work_items
      WHERE attributes->>'ai_call_control_id'=$1 LIMIT 2`, [callControlId],
  );
  if (rows.length !== 1) return false;
  const work = rows[0];
  return inScope(db, scope, work.id, { queueId: work.queue_id, channel: work.channel });
}
