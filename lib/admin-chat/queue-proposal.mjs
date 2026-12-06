import { randomUUID } from 'node:crypto';
import { queueInScope } from '../authz/scope.mjs';
import { checkControl, linkedGrant } from './control-store.mjs';
import { writeAudit } from '../authz/roles-store.mjs';

const fail = (status, message) => Object.assign(Error(message), { status });
export async function proposeQueueDescription(db, actor, queueId, description,{requestId=null,grantId=null}={}) {
  const { rows } = await db.query(
    `INSERT INTO cc_chat_queue_proposals(id,user_id,queue_id,old_description,description,version,request_id,grant_id)
    SELECT $1,$2,id,description,$4,updated_at,$5,$6 FROM cc_queues WHERE id=$3
    ON CONFLICT(user_id,request_id) WHERE request_id IS NOT NULL DO UPDATE SET request_id=excluded.request_id
    WHERE cc_chat_queue_proposals.queue_id=excluded.queue_id AND cc_chat_queue_proposals.description=excluded.description
    AND cc_chat_queue_proposals.grant_id IS NOT DISTINCT FROM excluded.grant_id
    RETURNING id,queue_id,old_description,description,expires_at`,
    [randomUUID(), actor, queueId, description,requestId,grantId],
  );
  if (!rows.length) throw fail(requestId ? 409 : 404, 'Queue unavailable or request ID already used');
  return rows[0];
}

export async function refreshQueueProposals(db, userId, messages) {
  const parts = messages
    .flatMap((message) => message.parts)
    .filter((p) => p.type === 'tool-propose_queue_description' && p.output?.id);
  if (!parts.length) return;
  const { rows } = await db.query(
    'SELECT id,applied_at,declined_at,expires_at<=now() AS expired FROM cc_chat_queue_proposals WHERE user_id=$1 AND id=ANY($2::uuid[])',
    [userId, parts.map((p) => p.output.id)],
  );
  for (const part of parts) {
    const current = rows.find((p) => p.id === part.output.id);
    part.output = {
      ...part.output,
      applied: Boolean(current?.applied_at),
      declined: Boolean(current?.declined_at),
      expired: !current || current.expired,
    };
  }
}

export async function applyQueueDescription(db, userId, id, readScope, writeScope, approve = true) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const {
      rows: [p],
    } = await tx.query(
      'SELECT *,expires_at<=now() AS expired FROM cc_chat_queue_proposals WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [id, userId],
    );
    if (!p || !queueInScope(readScope, p.queue_id) || !queueInScope(writeScope, p.queue_id))
      throw fail(404, 'Proposal unavailable');
    if (approve && p.declined_at) throw fail(409, 'Proposal declined');
    if (!approve && p.applied_at) throw fail(409, 'Proposal already applied');
    if (!approve) {
      await tx.query('UPDATE cc_chat_queue_proposals SET declined_at=COALESCE(declined_at,now()) WHERE id=$1', [id]);
    } else if (!p.applied_at) {
      await checkControl(tx,p.grant_id?'external':'internal','queues',true);
      if(!await linkedGrant(tx,p.grant_id,userId,['cc.config.propose','cc.admin.propose']))throw fail(403,'Original MCP grant revoked');
      if (p.expired) throw fail(409, 'Proposal expired');
      const changed = await tx.query(
        `UPDATE cc_queues q SET description=p.description,updated_at=clock_timestamp()
        FROM cc_chat_queue_proposals p WHERE p.id=$1 AND q.id=p.queue_id AND q.updated_at IS NOT DISTINCT FROM p.version
        AND q.description IS NOT DISTINCT FROM p.old_description RETURNING q.id`,
        [id],
      );
      if (!changed.rowCount) throw fail(409, 'Queue changed. Request a new proposal.');
      await writeAudit(tx, {
        actorId: userId,
        action: 'queue.description.update',
        targetType: 'queue',
        targetId: p.queue_id,
        before: { description: p.old_description },
        after: { description: p.description, proposalId: id },
      });
      await tx.query('UPDATE cc_chat_queue_proposals SET applied_at=now() WHERE id=$1', [id]);
    }
    await tx.query('COMMIT');
    return { applied: approve, declined: !approve, queueId: p.queue_id, description: p.description };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}
