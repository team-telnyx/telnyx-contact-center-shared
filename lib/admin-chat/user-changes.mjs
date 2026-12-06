import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateRoleAssignment } from '../authz/roles-store.mjs';
import { agentInScope, queueInScope } from '../authz/scope.mjs';
import { readUtilization, saveUtilizationInTransaction } from '../acd/utilization.mjs';
import { parseChannelPolicies, CONFIGURABLE_CHANNELS, defaultChannelPolicy } from '../acd/channel-policy.mjs';
import { insertPanelUser, updatePanelUser } from '../users/admin-write.mjs';
import { deleteUserInTransaction } from '../users/delete-user.mjs';
import { lockStationAgents } from '../telephony/stations.mjs';
import { digest } from '../ai-reporting/hash.mjs';
import { scopeForObject } from './tool-scope.mjs';

const fail = (status, message) => Object.assign(Error(message), { status });
const id = z.string().trim().min(1).max(160);
const name = z.string().trim().min(1).max(160);
const roles = z
  .array(id)
  .min(1)
  .max(100)
  .transform((items) => [...new Set(items.map((x) => x.toLowerCase()))].sort());
const policy = z.strictObject({
  channel: z.enum(CONFIGURABLE_CHANNELS),
  enabled: z.boolean(),
  maxConcurrent: z.int().min(1).max(100),
  weight: z.number().min(0.01).max(1),
});
const utilization = z.strictObject({
  budget: z.number().min(0.01).max(1),
  policies: z.array(policy).max(CONFIGURABLE_CHANNELS.length),
});
const fields = {
  username: z.email().max(254),
  firstName: name,
  lastName: name,
  nick: z.string().max(160),
  mobile: z.string().max(64),
  smsNumber: z.string().max(64),
  voiceNumber: z.string().max(64),
  active: z.boolean(),
  verified: z.boolean(),
  experimentalFeatures: z.boolean(),
  headsetControlsEnabled: z.boolean(),
  skills: z.record(id, z.int().min(1).max(5)).describe('Complete skill ID to proficiency map. When editing one level, read the current user and preserve every other assigned skill.'),
  queueIds: z
    .array(id)
    .max(250)
    .transform((ids) => [...new Set(ids)].sort()),
  extension: z
    .string()
    .regex(/^[1-9]\d{2,4}$/)
    .nullable(),
  utilization,
};
const create = z
  .strictObject(fields)
  .partial()
  .extend({
    username: fields.username,
    firstName: name,
    lastName: name,
    roles: roles.optional(),
    sendInvite: z
      .boolean()
      .default(false)
      .describe('Send the password-setup invitation after approval only if requested.'),
  });
const patch = z
  .strictObject(fields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Choose at least one setting');
const common = {
  family: 'users',
  localTransaction: true,
  objectId: (permission, a) => (permission.startsWith('users:') ? a.userId : undefined),
  async lock(db, a) {
    await db.query('SELECT pg_advisory_xact_lock(741901,5)');
    if (a.userId) await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [a.userId]);
  },
};
const changed = (a, b) => digest(a) !== digest(b);
async function account(db, userId, includeUtilization) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT u.id,u.username,u.first_name AS "firstName",u.last_name AS "lastName",
    u.nick,u.mobile,u.voice_number AS "voiceNumber",u.sms_number AS "smsNumber",u.active,u.verified,
    u.experimental_features AS "experimentalFeatures",u.headset_controls_enabled AS "headsetControlsEnabled",
    u.skills,u.roles,u.extension,u.updated_at::text AS revision,
    ARRAY(SELECT queue_id FROM cc_queue_user_assignments WHERE user_id=u.id AND enabled AND deactivated_at IS NULL ORDER BY queue_id) AS "queueIds"
    FROM users u WHERE u.id=$1`,
    [userId],
  );
  if (!row) throw fail(404, 'User unavailable');
  row.roles = (row.roles || ['agent']).slice().sort();
  if (includeUtilization) {
    const { budget, policies } = await readUtilization(db, 'agent', userId);
    row.utilization = { budget, policies: sortedPolicies(policies) };
  }
  return row;
}
const sortedPolicies = (policies) => policies.slice().sort((a, b) => a.channel.localeCompare(b.channel));
function settings(a) {
  return a.settings || a;
}
function extras(a) {
  const s = settings(a),
    extra = [];
  if (s.roles?.some((role) => role !== 'agent')) extra.push('users:roles.assign');
  if (s.queueIds && (a.userId || s.queueIds.length)) extra.push('queues:agents.assign');
  if (s.extension !== undefined) extra.push('extensions:assign');
  return extra;
}
async function check(db, a, scopes, { user, access, keys, write }) {
  const target = a.userId,
    s = settings(a);
  for (const [i, key] of keys.entries()) {
    if (target && key.startsWith('users:') && !agentInScope(scopes[i], target))
      throw fail(403, 'User outside your data scope');
  }
  const extensionScope = scopes[keys.indexOf('extensions:assign')];
  if (extensionScope?.restricted && (!target || !agentInScope(extensionScope, target)))
    throw fail(403, 'Extension assignment outside your data scope');
  if (!target && keys.includes('users:roles.assign') && scopes[keys.indexOf('users:roles.assign')].restricted)
    throw fail(403, 'Role assignment outside your data scope');
  if (!write) return;
  const current = target ? await account(db, target, false) : null;
  if (s.roles || !target)
    await validateRoleAssignment(db, {
      actor: user,
      actorAccess: access,
      targetUserId: target,
      currentRoles: current?.roles || [],
      nextRoles: s.roles || ['agent'],
    });
  if (s.utilization) parseChannelPolicies(s.utilization.policies);
  if (s.queueIds?.length) {
    const found = await db.query('SELECT id FROM cc_queues WHERE id=ANY($1::text[])', [s.queueIds]);
    if (found.rowCount !== s.queueIds.length) throw fail(422, 'Unknown queue');
  }
  const qi = keys.indexOf('queues:agents.assign');
  if (qi !== -1) {
    const old = current?.queueIds || [],
      next = s.queueIds;
    for (const q of [...old.filter((q) => !next.includes(q)), ...next.filter((q) => !old.includes(q))]) {
      if (!queueInScope(scopeForObject(scopes[qi], q), q)) throw fail(403, 'Queue outside your data scope');
    }
  }
  if (!target) {
    const domains = (await db.query('SELECT domain FROM domains WHERE active=true')).rows;
    if (
      domains.length &&
      !domains.some((d) => d.domain.toLowerCase() === s.username.split('@')[1].toLowerCase())
    )
      throw fail(422, 'Email domain is not allowed');
  }
}
function desired(s, previousPolicies = []) {
  const out = { ...s };
  delete out.sendInvite;
  if (out.utilization) {
    const patches = parseChannelPolicies(out.utilization.policies);
    const policies = CONFIGURABLE_CHANNELS.map(
      (channel) =>
        patches.find((p) => p.channel === channel) ||
        previousPolicies.find((p) => p.channel === channel) ||
        defaultChannelPolicy(channel),
    );
    out.utilization = { ...out.utilization, policies: sortedPolicies(policies) };
  }
  return out;
}
async function writeSettings(db, a, snap, user) {
  const creating = !a.userId;
  const id = a.userId || randomUUID(),
    body = { ...settings(a) },
    invite = creating && body.sendInvite;
  const token = invite ? randomBytes(32).toString('hex') : null;
  if (body.extension !== undefined)
    body.extensionAssignment = { number: body.extension, expectedNumber: snap.before?.extension ?? null };
  if (creating) {
    await insertPanelUser(db, {
      id,
      body,
      adminUser: user,
      username: body.username,
      firstName: body.firstName,
      lastName: body.lastName,
      nick: body.nick || null,
      mobile: body.mobile || null,
      roles: body.roles || ['agent'],
      experimentalFeatures: body.experimentalFeatures === true,
      inviteToken: token,
      inviteExpires: invite ? new Date(Date.now() + 7 * 86400000) : null,
      inviteSentAt: invite ? new Date() : null,
      inviteStatus: invite ? 'pending' : 'none',
    });
  } else {
    const { queueIds, extension, extensionAssignment, utilization, ...set } = body;
    delete set.userId;
    await updatePanelUser(db, {
      id,
      body,
      set,
      user,
      rolesBefore: set.roles ? snap.before.roles : null,
      queueScope: null,
    });
  }
  if (body.utilization)
    await saveUtilizationInTransaction(db, {
      ...body.utilization,
      scope: 'agent',
      id,
      actor: user.id,
      expectedRevision: (await readUtilization(db, 'agent', id)).revision,
    });
  await db.query("SELECT pg_notify('acd_work_ready',$1)", [id]);
  const fresh = await account(db, id, Boolean(body.utilization));
  if (Object.keys(snap.after).some((key) => changed(fresh[key], snap.after[key])))
    throw fail(409, 'Saved settings differ from the review');
  return {
    receipt: { userId: id },
    invite: token
      ? { token, username: body.username, firstName: body.firstName, lastName: body.lastName }
      : null,
  };
}
async function reviewedRoles(db, previous, next) {
  if (!next) return {};
  const { rows } = await db.query(
    'SELECT id,name,permissions,scopes FROM cc_roles WHERE id=ANY($1::text[]) ORDER BY id',
    [[...new Set([...previous, ...next])]],
  );
  return {
    delta: {
      addedRoles: next.filter((id) => !previous.includes(id)),
      removedRoles: previous.filter((id) => !next.includes(id)),
    },
    revision: digest(rows),
  };
}

const update = {
  ...common,
  permissions: ['users:read', 'users:update'],
  extraPermissions: extras,
  authorize: check,
  target: (a) => 'user/' + a.userId,
  async snapshot(db, a) {
    const row = await account(db, a.userId, Boolean(settings(a).utilization));
    const s = desired(settings(a), row.utilization?.policies);
    delete s.userId;
    const roleReview = await reviewedRoles(db, row.roles, s.roles);
    return {
      before: Object.fromEntries(Object.keys(s).map((k) => [k, row[k]])),
      after: s,
      revision: [row.revision, roleReview.revision || null],
      impact: { userId: row.id, username: row.username, ...roleReview.delta },
    };
  },
  apply: writeSettings,
};
export const userChanges = {
  propose_user_creation: {
    ...common,
    permissions: ['users:create'],
    extraPermissions: extras,
    authorize: check,
    creates: true,
    description:
      'Preview creating a Contact Center user. Include an invitation only when requested. Default role is agent.',
    schema: create,
    target: (a) => 'user/' + a.username,
    async snapshot(db, a) {
      if ((await db.query('SELECT 1 FROM users WHERE lower(username)=lower($1)', [a.username])).rowCount)
        throw fail(409, 'Username already exists');
      const after = desired({
        ...a,
        roles: a.roles || ['agent'],
        active: a.active ?? false,
        verified: a.verified ?? false,
        experimentalFeatures: a.experimentalFeatures ?? false,
        skills: a.skills || {},
        smsNumber: a.smsNumber || 'Telnyx',
        voiceNumber: a.voiceNumber || null,
        mobile: a.mobile || null,
        nick: a.nick || null,
        queueIds: a.queueIds || [],
      });
      const roleReview = await reviewedRoles(db, [], after.roles);
      return {
        before: null,
        after,
        revision: roleReview.revision,
        impact: { invitationRecipient: a.sendInvite ? a.username : null, ...roleReview.delta },
      };
    },
    apply: writeSettings,
  },
  propose_user_settings: {
    ...update,
    // Routine edits from the signed-in Users workspace use the session and explicit approval.
    // Unknown fields, identity changes and externally originated proposals keep step-up.
    requiresStepUp: (args, grantId) => Boolean(grantId) || !Object.keys(args.settings).every(
      key => ['skills', 'nick', 'firstName', 'lastName', 'headsetControlsEnabled', 'utilization'].includes(key),
    ),
    schema: z.strictObject({ userId: id, settings: patch }),
    description:
      'Review changes to the selected fields in the Users editor, including routing queues, skills, extension and utilization.',
  },
  propose_user_roles: {
    ...update,
    permissions: ['users:read', 'users:update', 'users:roles.assign'],
    extraPermissions: () => [],
    schema: z.strictObject({ userId: id, roles }),
    description:
      'Preview replacing the roles on one user with the exact requested role keys. Checks Owner protections and delegation.',
  },
  propose_user_deletion: {
    ...common,
    permissions: ['users:read', 'users:delete'],
    authorize: check,
    schema: z.strictObject({ userId: id }),
    description:
      'Preview permanent deletion of one account and its routing and device associations. Owner accounts are protected.',
    target: (a) => 'user/' + a.userId,
    async lock(db, a) {
      await db.query('SELECT pg_advisory_xact_lock(741901,5)');
      await lockStationAgents(db, async () => [a.userId]);
      await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [a.userId]);
    },
    async snapshot(db, a) {
      const { revision, ...before } = await account(db, a.userId, true);
      if (before.roles.some((role) => role.toLowerCase() === 'owner'))
        throw fail(400, 'Owner accounts cannot be deleted');
      const {
        rows: [impact],
      } = await db.query(
        `SELECT
        (SELECT count(*)::int FROM cc_voice_endpoints WHERE agent_id=$1) AS "voiceEndpoints",
        (SELECT count(*)::int FROM cc_mobile_devices WHERE user_id=$1) AS "mobileDevices",
        (SELECT count(*)::int FROM cc_email_drafts WHERE agent_id=$1) AS "emailDrafts"`,
        [a.userId],
      );
      return {
        before,
        after: null,
        revision,
        impact: { ...impact, userId: a.userId, permanent: true, personalCredentialRelease: true },
      };
    },
    async apply(db, a) {
      await deleteUserInTransaction(db, a.userId);
      if ((await db.query('SELECT 1 FROM users WHERE id=$1', [a.userId])).rowCount)
        throw fail(409, 'Account still exists');
      return { receipt: { userId: a.userId, deleted: true } };
    },
  },
};
