import { randomUUID } from 'node:crypto';
import { PgDb } from '../pgdb.js';
import { ensureAgentState } from '../acd/agent-state.mjs';
import { assignExtensionInTransaction } from '../telephony/extensions.mjs';
import { recordRoleAssignment } from '../authz/roles-store.mjs';
import { queueInScope } from '../authz/scope.mjs';

// Both the Users screen and reviewed Copilot operations run these writes inside their transaction.
export async function insertPanelUser(
  pool,
  {
    id,
    username,
    firstName,
    lastName,
    nick,
    mobile,
    roles,
    adminUser,
    body,
    inviteToken,
    inviteExpires,
    inviteSentAt,
    inviteStatus,
    experimentalFeatures,
  },
) {
  // Insert new user (no password)
  await pool.query(
    `INSERT INTO users (
        id, username, first_name, last_name, nick, mobile, roles,
        active, verified, auth_strategy, language, theme,
        invite_token, invite_token_expires, invite_sent_at, invite_status,
        skills, agent_groups, preferred_languages, experimental_features,
        created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        false, false, 'local', 'en-US', 'system',
        $8, $9, $10, $11,
        '{}', '{}', ARRAY['en-US']::TEXT[], $12,
        NOW(), NOW()
      )`,
    [
      id,
      username,
      firstName,
      lastName,
      nick,
      mobile,
      Array.isArray(roles) ? roles : [roles],
      inviteToken,
      inviteExpires,
      inviteSentAt,
      inviteStatus,
      experimentalFeatures,
    ],
  );

  if (body.extensionAssignment !== undefined) {
    await assignExtensionInTransaction(pool, adminUser.id, {
      ...body.extensionAssignment,
      type: 'user',
      targetId: id,
      expectedNumber: null,
    });
  }
  await ensureAgentState(pool, id);
  await recordRoleAssignment(pool, { actor: adminUser, targetUserId: id, before: [], after: roles });

  await PgDb.updateUserById(
    id,
    {
      skills: body.skills || {},
      voiceNumber: body.voiceNumber || null,
      smsNumber: body.smsNumber || 'Telnyx',
      active: Boolean(body.active),
      verified: Boolean(body.verified),
      ...(typeof body.headsetControlsEnabled === 'boolean'
        ? { headsetControlsEnabled: body.headsetControlsEnabled }
        : {}),
    },
    pool,
  );
  for (const queueId of [...new Set(Array.isArray(body.queueIds) ? body.queueIds : [])]) {
    await pool.query(
      `INSERT INTO cc_queue_user_assignments
          (id,queue_id,user_id,priority,enabled,activated_at,created_at,updated_at)
          VALUES($1,$2,$3,1,true,now(),now(),now())`,
      [randomUUID(), queueId, id],
    );
  }
}

export async function updatePanelUser(
  pool,
  { id, body, set, user, rolesBefore, queueScope },
  updateUserById = PgDb.updateUserById,
) {
  let rolesChanged = false;
  if (body.extensionAssignment !== undefined)
    await assignExtensionInTransaction(pool, String(user.id), {
      ...body.extensionAssignment,
      type: 'user',
      targetId: id,
    });
  if (set.roles && rolesBefore?.includes('owner') && !set.roles.includes('owner')) {
    // Re-checked under the transaction lock: two concurrent demotions cannot leave the system without an owner.
    const owners = await pool.query(
      `SELECT COUNT(*)::int AS c FROM users WHERE 'owner' = ANY(roles) AND id <> $1`,
      [id],
    );
    if (Number(owners.rows?.[0]?.c || 0) === 0)
      throw Object.assign(new Error('The last owner cannot lose the Owner role.'), { status: 409 });
  }
  const skillsChanged = body.skills !== undefined;
  const queueIdsChanged = body.queueIds !== undefined;

  await updateUserById(id, set, pool);
  if (rolesBefore && set.roles) {
    rolesChanged = await recordRoleAssignment(pool, {
      actor: user,
      targetUserId: id,
      before: rolesBefore,
      after: set.roles,
    });
  }

  // Handle queue assignments
  if (queueIdsChanged && Array.isArray(body.queueIds)) {
    if (pool) {
      // Get current assignments
      const currentAssignmentsRes = await pool.query(
        `SELECT queue_id FROM cc_queue_user_assignments WHERE user_id = $1 AND enabled=true AND deactivated_at IS NULL`,
        [id],
      );
      const currentQueueIds = new Set(currentAssignmentsRes.rows.map((row) => row.queue_id));
      const newQueueIds = new Set(body.queueIds);

      // Find queues to add
      const queuesToAdd = body.queueIds.filter((queueId) => !currentQueueIds.has(queueId));
      // Find queues to remove
      const queuesToRemove = Array.from(currentQueueIds).filter((queueId) => !newQueueIds.has(queueId));
      const outsideScope = [...queuesToAdd, ...queuesToRemove].filter(
        (queueId) => queueScope && !queueInScope(queueScope, String(queueId)),
      );
      if (outsideScope.length)
        throw Object.assign(new Error('Queue outside your data scope'), {
          status: 403,
          queueIds: outsideScope,
        });

      // Add new queue assignments
      for (const queueId of queuesToAdd) {
        await pool.query(
          `INSERT INTO cc_queue_user_assignments (id, queue_id, user_id, priority, enabled, activated_at, created_at, updated_at)
             VALUES ($1, $2, $3, 1, true, NOW(), NOW(), NOW())
             ON CONFLICT (queue_id, user_id) DO UPDATE SET
               enabled = true,
               activated_at = NOW(),
               deactivated_at = NULL,
               updated_at = NOW()`,
          [randomUUID(), queueId, id],
        );
      }

      // Remove/deactivate queue assignments
      if (queuesToRemove.length > 0) {
        await pool.query(
          `UPDATE cc_queue_user_assignments
             SET enabled = false, deactivated_at = NOW(), updated_at = NOW()
             WHERE user_id = $1 AND queue_id = ANY($2::text[])`,
          [id, queuesToRemove],
        );
      }
    }
  }

  // Skills and assignments are read directly by the Core router. Wake every
  // worker after a routing-profile change so queued work is reconsidered
  // without maintaining a second interaction projection.
  if (skillsChanged || queueIdsChanged) {
    if (pool) await pool.query("SELECT pg_notify('acd_work_ready', $1)", [String(id)]);
  }

  return rolesChanged;
}
