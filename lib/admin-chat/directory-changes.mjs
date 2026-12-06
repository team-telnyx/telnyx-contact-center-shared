import { removeScopeIds } from '../authz/roles-store.mjs';
import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';
import { isProtectedSystemAgentStatus } from '../acd/system-agent-statuses.mjs';
import { createTeam, deleteTeam, getTeam, updateTeam } from '../teams/store.mjs';
import { accessible } from './tool-scope.mjs';
import { randomUUID } from 'node:crypto';
import { readUtilization, saveUtilizationInTransaction } from '../acd/utilization.mjs';
import { CONFIGURABLE_CHANNELS, parseChannelPolicies } from '../acd/channel-policy.mjs';
import { ownedVoiceNumber } from '../telephony/dialing.mjs';
import { assignExtensionInTransaction } from '../telephony/extensions.mjs';
import { updateAssignmentPriorities } from '../contact-center/queue-assignment-priorities.mjs';
import { normalizeResource } from '../schedules/evaluator.mjs';
import { createScheduleStore } from '../schedules/store.mjs';

const id = z.string().trim().min(1).max(160);
const name = z.string().trim().min(1).max(120);
const short = z.string().max(1000).nullable();
const flag = z.boolean();
const baseFields = { name, description: short, is_active: flag };
const visualFields = { icon: short, color: short, display_order: z.int() };
const missing = () => Object.assign(Error('Configuration unavailable'), { status: 404 });
const conflict = () => Object.assign(Error('Configuration changed or is in use'), { status: 409 });
const denied = () => Object.assign(Error('Insufficient configuration scope'), { status: 403 });
const noAnchors = (_db, _a, scopes) => {
  if (scopes.some((s) => s.restricted)) throw denied();
};
const partial = (fields) =>
  z
    .strictObject(fields)
    .partial()
    .refine((v) => Object.keys(v).length > 0, 'Choose at least one setting');
const view = (before, after, revision, impact) => ({
  before,
  after,
  revision,
  impact,
  matches: digest(before) === digest(after),
});
const refs = {
  skill: {
    table: 'skills',
    family: 'skills',
    permission: 'skills',
    fields: { ...baseFields, category: short },
    use: 'SELECT EXISTS(SELECT 1 FROM users WHERE skills ? $1 UNION ALL SELECT 1 FROM cc_queues WHERE skill_requirements ? $1) AS used',
  },
  status: {
    table: 'cc_user_statuses',
    family: 'statuses',
    permission: 'statuses',
    fields: { ...baseFields, ...visualFields, type: z.enum(['active', 'break']), user_selectable: flag },
    use: 'SELECT EXISTS(SELECT 1 FROM acd_agent_state WHERE status_id=$1) AS used',
  },
  wrapup_code: {
    table: 'cc_wrapup_codes',
    family: 'wrapup',
    permission: 'wrapup_codes',
    fields: { ...baseFields, ...visualFields, is_default: flag },
    use: 'SELECT EXISTS(SELECT 1 FROM cc_queue_wrapup_codes WHERE wrapup_code_id=$1 UNION ALL SELECT 1 FROM acd_segments WHERE wrapup_code_id=$1) AS used',
  },
};
export const directoryChanges = {};
for (const [kind, { table, family, permission, fields, use }] of Object.entries(refs)) {
  const columns = Object.keys(fields);
  const read = async (db, key) =>
    (
      await db.query(
        'SELECT id,' + columns.join(',') + ',updated_at::text AS revision FROM ' + table + ' WHERE id=$1',
        [key],
      )
    ).rows[0];
  for (const action of ['creation', 'settings', 'deletion']) {
    const create = action === 'creation',
      remove = action === 'deletion';
    const grant = create ? 'create' : remove ? 'delete' : 'update';
    const schema = remove
      ? z.strictObject({ id })
      : z.strictObject({
          id,
          settings: create
            ? z
                .strictObject(fields)
                .partial()
                .required({ name: true, ...(kind === 'status' ? { type: true } : {}) })
            : partial(fields),
        });
    directoryChanges['propose_' + kind + '_' + action] = {
      family,
      localTransaction: true,
      creates: create,
      permissions: [permission + ':read', permission + ':' + grant],
      extraPermissions: (a) =>
        create && kind === 'wrapup_code' && a.settings?.is_default ? ['wrapup_codes:update'] : [],
      highImpact: remove,
      usesRawScope: true,
      async authorize(db, a, scopes) {
        for (const scope of scopes) accessible(scope, a.id);
        if (a.settings?.is_default && scopes.some((scope) => scope.restricted)) {
          const { rows } = await db.query('SELECT id FROM cc_wrapup_codes WHERE is_default AND id<>$1', [
            a.id,
          ]);
          for (const row of rows) for (const scope of scopes) accessible(scope, row.id);
        }
      },
      objectId: (_key, a) => a.id,
      target: (a) => kind + '/' + a.id,
      schema,
      description:
        'Prepare ' +
        action +
        ' for a ' +
        kind.replace('_', ' ') +
        '. Show changed configuration before human approval.',
      async lock(db, a) {
        if (kind === 'wrapup_code') await db.query('LOCK TABLE cc_wrapup_codes IN SHARE ROW EXCLUSIVE MODE');
        await db.query('SELECT id FROM ' + table + ' WHERE id=$1 FOR UPDATE', [a.id]);
      },
      async snapshot(db, a) {
        const row = await read(db, a.id);
        if (create && row) throw conflict();
        if (!create && !row) throw missing();
        if (
          kind === 'status' &&
          (isProtectedSystemAgentStatus(row || { id: a.id }) ||
            (a.settings?.name && isProtectedSystemAgentStatus({ id: a.id, name: a.settings.name })))
        )
          throw conflict();
        if (remove && (row.is_default || (await db.query(use, [a.id])).rows[0].used)) throw conflict();
        const keys = remove ? columns : Object.keys(a.settings);
        const before = row ? Object.fromEntries(keys.map((k) => [k, row[k]])) : null;
        const defaults = a.settings?.is_default
          ? (
              await db.query('SELECT id FROM cc_wrapup_codes WHERE is_default AND id<>$1 ORDER BY id', [a.id])
            ).rows.map((r) => r.id)
          : [];
        return view(before, remove ? null : a.settings, row?.revision || null, {
          id: a.id,
          ...(defaults.length ? { previousDefaultIds: defaults } : {}),
        });
      },
      async apply(db, a, s) {
        if (remove) await db.query('DELETE FROM ' + table + ' WHERE id=$1', [a.id]);
        else {
          const keys = columns.filter((key) => Object.hasOwn(a.settings, key)),
            values = [a.id, ...keys.map((k) => a.settings[k])];
          if (a.settings.is_default)
            await db.query(
              'UPDATE cc_wrapup_codes SET is_default=false,updated_at=clock_timestamp() WHERE is_default AND id<>$1',
              [a.id],
            );
          if (create)
            await db.query(
              'INSERT INTO ' +
                table +
                ' (id,' +
                keys.join(',') +
                ') VALUES (' +
                values.map((_, i) => '$' + (i + 1)).join(',') +
                ')',
              values,
            );
          else
            await db.query(
              'UPDATE ' +
                table +
                ' SET ' +
                keys.map((k, i) => k + '=$' + (i + 2)).join(',') +
                ',updated_at=clock_timestamp() WHERE id=$1',
              values,
            );
        }
        const saved = await read(db, a.id);
        if (remove ? saved : !saved || Object.entries(s.after).some(([k, v]) => saved[k] !== v))
          throw conflict();
        return { receipt: { id: a.id, verified: true } };
      },
    };
  }
}
const teamBase = {
  family: 'teams',
  localTransaction: true,
  highImpact: false,
  objectId: (_key, a) => a.id,
  target: (a) => 'team/' + a.id,
  usesRawScope: true,
  authorize(_db, a, scopes) {
    for (const scope of scopes) accessible(scope, a.id, 'teamIds');
  },
  async lock(db, a) {
    await db.query('SELECT id FROM agent_groups WHERE id=$1 FOR UPDATE', [a.id]);
  },
};
for (const membership of [false, true]) {
  const fields = { name, description: short, isActive: flag };
  directoryChanges[membership ? 'propose_team_members' : 'propose_team_settings'] = {
    ...teamBase,
    highImpact: membership,
    permissions: ['teams:read', membership ? 'teams:members.assign' : 'teams:update'],
    description: membership
      ? 'Review replacing a team roster with the provided existing user IDs.'
      : 'Review changes to the team name, description or activation.',
    schema: membership
      ? z.strictObject({ id, memberIds: z.array(id).max(1000) })
      : z.strictObject({ id, settings: partial(fields) }),
    async snapshot(db, a) {
      const team = await getTeam(db, a.id);
      if (!team) throw missing();
      const before = membership
        ? team.members.map((m) => m.id).sort()
        : Object.fromEntries(Object.keys(a.settings).map((k) => [k, team[k]]));
      const after = membership
        ? [...new Set(a.memberIds)].sort()
        : {
            ...a.settings,
            ...(Object.hasOwn(a.settings, 'description')
              ? { description: a.settings.description?.trim() || '' }
              : {}),
          };
      return view(before, after, team.updatedAt, { id: a.id });
    },
    async apply(db, a, s, actor) {
      const touched = [];
      await updateTeam(db, a.id, membership ? { memberIds: s.after } : s.after, {
        actor,
        transaction: (tx, fn) => fn(tx),
        notify: ({ userIds }) => touched.push(...userIds),
      });
      if (!(await this.snapshot(db, a)).matches) throw conflict();
      return { receipt: { id: a.id, verified: true }, changedUserIds: touched };
    },
  };
}

directoryChanges.propose_team_creation = {
  ...teamBase,
  creates: true,
  highImpact: false,
  permissions: ['teams:read', 'teams:create'],
  schema: z.strictObject({ id, name, description: short.optional(), isActive: flag.default(true) }),
  description: 'Review creation of an empty team. Assign its members in a separate reviewed change.',
  async snapshot(db, a) {
    if (await getTeam(db, a.id)) throw conflict();
    return view(
      null,
      { name: a.name, description: a.description?.trim() || '', isActive: a.isActive },
      null,
      { id: a.id },
    );
  },
  async apply(db, a, s, actor) {
    const saved = await createTeam(db, { id: a.id, ...s.after }, { actor, transaction: (tx, fn) => fn(tx) });
    if (!saved || Object.entries(s.after).some(([k, v]) => saved[k] !== v)) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};

directoryChanges.propose_team_deletion = {
  ...teamBase,
  highImpact: true,
  permissions: ['teams:read', 'teams:delete'],
  schema: z.strictObject({ id }),
  description: 'Review retiring a team, removing its membership and references in team-based role scopes.',
  async snapshot(db, a) {
    const team = await getTeam(db, a.id);
    if (!team) throw missing();
    const roles = (
      await db.query(
        "SELECT id FROM cc_roles WHERE scopes->'teams'->>'mode'='list' AND (scopes->'teams'->'ids') ? $1 ORDER BY id",
        [a.id],
      )
    ).rows.map((r) => r.id);
    return view(
      {
        name: team.name,
        isActive: team.isActive,
        description: team.description,
        memberIds: team.members.map((m) => m.id).sort(),
      },
      null,
      digest([team.updatedAt, roles]),
      { id: a.id, affectedRoleCount: roles.length },
    );
  },
  async lock(db, a) {
    await db.query('LOCK TABLE agent_groups,users,cc_roles IN SHARE ROW EXCLUSIVE MODE');
    await teamBase.lock(db, a);
  },
  async apply(db, a, s, actor) {
    const userIds = new Set(),
      roles = new Set();
    const result = await deleteTeam(db, a.id, {
      actor,
      transaction: (tx, fn) => fn(tx),
      notify: (change) => {
        for (const id of change.userIds || []) userIds.add(id);
        for (const id of change.roleKeys || []) roles.add(id);
      },
    });
    if (
      (await getTeam(db, a.id)) ||
      result.rolesUpdated !== s.impact.affectedRoleCount ||
      result.removedFromUsers !== s.before.memberIds.length
    )
      throw conflict();
    return {
      receipt: { id: a.id, verified: true },
      changedUserIds: [...userIds],
      changedRoleIds: [...roles],
    };
  },
};

const queueFields = {
  name,
  description: short,
  display_name: short,
  active: flag,
  enabled: flag,
  timeout_secs: z.int().nonnegative(),
  agent_answer_timeout_secs: z.int().positive().nullable(),
  priority: z.int(),
  overflow_queue_id: id.nullable(),
  overflow_action: z.enum(['transfer', 'voicemail', 'hangup']),
  queue_audio_media_name: short,
  queue_audio_enable_position: flag,
  queue_audio_position_interval_secs: z.int().nonnegative(),
  queue_audio_tts_voice: short,
  priority_rules: z.array(z.record(z.string(), z.unknown())).max(100),
  sla_answer_threshold_seconds: z.int().nonnegative(),
  sla_target_percentage: z.number().min(0).max(100),
  default_call_priority: z.int(),
  skill_relaxation_enabled: flag,
  skill_relaxation_after_seconds: z.int().nonnegative(),
  skill_relaxation_strategy: z.string().max(100),
};
directoryChanges.propose_queue_settings = {
  family: 'queues',
  localTransaction: true,
  permissions: ['queues:read', 'queues:update'],
  objectId: (_k, a) => a.id,
  target: (a) => 'queue/' + a.id,
  schema: z.strictObject({ id, settings: partial(queueFields) }),
  description:
    'Review queue activation, names, timeouts, overflow, announcements, priorities and skill relaxation.',
  extraPermissions: (a) =>
    Object.keys(a.settings).some((k) => k.startsWith('sla_')) ? ['sla:update', 'system_settings:update'] : [],
  usesRawScope: true,
  authorize(_db, a, scopes) {
    for (const scope of scopes) {
      accessible(scope, a.id, 'queueIds');
      if (a.settings.overflow_queue_id) accessible(scope, a.settings.overflow_queue_id, 'queueIds');
    }
  },
  async lock(db, a) {
    await db.query('SELECT id FROM cc_queues WHERE id=$1 FOR UPDATE', [a.id]);
  },
  async snapshot(db, a) {
    const keys = Object.keys(queueFields).filter((key) => Object.hasOwn(a.settings, key));
    if (
      a.settings.overflow_queue_id &&
      (a.settings.overflow_queue_id === a.id ||
        !(await db.query('SELECT 1 FROM cc_queues WHERE id=$1', [a.settings.overflow_queue_id])).rowCount)
    )
      throw conflict();
    const row = (
      await db.query(
        'SELECT ' + keys.join(',') + ',updated_at::text AS revision FROM cc_queues WHERE id=$1',
        [a.id],
      )
    ).rows[0];
    if (!row) throw missing();
    const { revision, ...before } = row;
    if (before.sla_target_percentage != null)
      before.sla_target_percentage = Number(before.sla_target_percentage);
    return view(before, a.settings, revision, { id: a.id });
  },
  async apply(db, a) {
    const keys = Object.keys(queueFields).filter((key) => Object.hasOwn(a.settings, key));
    await db.query(
      'UPDATE cc_queues SET ' +
        keys.map((k, i) => k + '=$' + (i + 2)).join(',') +
        ',updated_at=clock_timestamp() WHERE id=$1',
      [
        a.id,
        ...keys.map((key) => (key === 'priority_rules' ? JSON.stringify(a.settings[key]) : a.settings[key])),
      ],
    );
    if (!(await this.snapshot(db, a)).matches) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};

const resourcePatch = z
  .strictObject({
    name: name.optional(),
    description: short.optional(),
    definition: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => Object.keys(v).length);
for (const publish of [false, true]) {
  directoryChanges[publish ? 'propose_schedule_publication' : 'propose_schedule_settings'] = {
    family: 'schedules',
    localTransaction: true,
    permissions: ['schedules:read', publish ? 'schedules:publish' : 'schedules:update'],
    authorize: noAnchors,
    objectId: (_k, a) => a.id,
    target: (a) => 'schedule/' + a.id,
    schema: publish ? z.strictObject({ id }) : z.strictObject({ id, settings: resourcePatch }),
    description: publish
      ? 'Publish a reviewed hours schedule or holiday calendar draft to routing.'
      : 'Edit the business schedule or calendar draft: name, description, weekly hours, timezone or holiday entries. Arrays replace the existing list. Publish separately.',
    async lock(db, a) {
      await db.query('SELECT id FROM cc_schedule_resources WHERE id=$1 FOR UPDATE', [a.id]);
    },
    async snapshot(db, a) {
      const store = createScheduleStore(db);
      const old = await store.get(a.id);
      if (publish) {
        const rev =
          old.published_revision &&
          (
            await db.query(
              'SELECT document FROM cc_schedule_revisions WHERE resource_id=$1 AND revision=$2',
              [a.id, old.published_revision],
            )
          ).rows[0];
        return view(rev?.document || null, old.draft, old.edit_version, {
          id: a.id,
          affectedFlows: await store.references(a.id),
        });
      }
      const draft = normalizeResource({
        ...old.draft,
        ...a.settings,
        definition: { ...old.draft.definition, ...a.settings.definition },
      });
      return view(old.draft, draft, old.edit_version, { id: a.id });
    },
    async apply(db, a, s, actor) {
      const store = createScheduleStore(db, { inTransaction: true });
      if (!s.matches) {
        if (publish) await store.publish(a.id, s.revision, actor.id);
        else await store.save(a.id, s.after, s.revision, actor.id);
      }
      if (!(await this.snapshot(db, a)).matches) throw conflict();
      return { receipt: { id: a.id, verified: true } };
    },
  };
}

const scheduleBase = {
  family: 'schedules',
  localTransaction: true,
  authorize: noAnchors,
  objectId: (_key, a) => a.id,
  target: (a) => 'schedule/' + a.id,
  async lock(db, a) {
    await db.query('SELECT id FROM cc_schedule_resources WHERE id=$1 FOR UPDATE', [a.id]);
  },
};
directoryChanges.propose_schedule_creation = {
  ...scheduleBase,
  creates: true,
  highImpact: false,
  permissions: ['schedules:read', 'schedules:create'],
  schema: z.strictObject({
    id,
    kind: z.enum(['schedule', 'calendar']),
    name,
    description: short.optional(),
    definition: z.record(z.string(), z.unknown()),
  }),
  description:
    'Create a business hours schedule or holiday calendar draft. Publish it separately after review.',
  async snapshot(db, a) {
    if ((await db.query('SELECT id FROM cc_schedule_resources WHERE id=$1', [a.id])).rowCount)
      throw conflict();
    return view(null, normalizeResource(a), null, { id: a.id });
  },
  async apply(db, a, s, actor) {
    const stored = await createScheduleStore(db, { inTransaction: true }).create(s.after, actor.id, a.id);
    if (stored.id !== a.id || digest(stored.draft) !== digest(s.after)) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};
directoryChanges.propose_schedule_archive = {
  ...scheduleBase,
  highImpact: true,
  permissions: ['schedules:read', 'schedules:delete'],
  schema: z.strictObject({ id }),
  description:
    'Review retiring a business schedule or calendar. Lists referencing flows, which must be unlinked before retirement.',
  async snapshot(db, a) {
    const store = createScheduleStore(db),
      row = await store.get(a.id);
    if ((await store.references(a.id)).length) throw conflict();
    return view(row.draft, null, row.edit_version, { id: a.id, publishedRevision: row.published_revision });
  },
  async apply(db, a, s, actor) {
    await createScheduleStore(db, { inTransaction: true }).archive(a.id, s.revision, actor.id);
    if (
      !(
        await db.query('SELECT id FROM cc_schedule_resources WHERE id=$1 AND archived_at IS NOT NULL', [a.id])
      ).rowCount
    )
      throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};

const queueBase = {
  family: 'queues',
  localTransaction: true,
  objectId: (_permission, a) => a.id,
  target: (a) => 'queue/' + a.id,
  async lock(db, a) {
    await db.query('SELECT id FROM cc_queues WHERE id=$1 FOR UPDATE', [a.id]);
  },
};
// Only installation-owned relations appear here. Some channel modules are optional.
const queueReferences = {
  cc_queue_channels:'channelPolicies', cc_agent_queue_channels:'agentChannels', cc_queue_user_assignments:'assignments',
  cc_queue_wrapup_codes:'wrapupCodes', cc_extension_assignments:'extensions', cc_chat_queue_proposals:'descriptionProposals',
  cc_user_activity_log:'historyLinks', cc_sms_numbers:'smsNumbers', cc_whatsapp_numbers:'whatsappNumbers', cc_email_mailboxes:'emailMailboxes',
};
directoryChanges.propose_queue_deletion = {
  ...queueBase, highImpact:true, usesRawScope:true,
  permissions:['queues:read','queues:delete'], schema:z.strictObject({id}),
  description:'Review deleting a queue, its assignments, channel policies, extension and role-scope references. Reassign dependent ingress channels and overflow routes first.',
  authorize(_db,{id},scopes) {
    for (const scope of scopes) accessible(scope,id,'queueIds');
  },
  async snapshot(db,{id}) {
    const queue = (await db.query('SELECT id,name,display_name,enabled,updated_at FROM cc_queues WHERE id=$1',[id])).rows[0];
    if (!queue) throw missing();
    if ((await db.query('SELECT 1 FROM cc_queues WHERE overflow_queue_id=$1 LIMIT 1',[id])).rowCount) throw conflict();
    const roles = (await db.query("SELECT id FROM cc_roles WHERE scopes->'queues'->>'mode'='list' AND (scopes->'queues'->'ids') ? $1 ORDER BY id",[id])).rows;
    const relations = (await db.query('SELECT t FROM unnest($1::text[]) t WHERE to_regclass(t) IS NOT NULL',[Object.keys(queueReferences)])).rows;
    const impact = {id,affectedRoles:roles.length};
    const revisions = [];
    for (const {t} of relations) {
      // History entries are preserved with a cleared queue reference. Only the count is reviewed.
      const hash = t === 'cc_user_activity_log' ? 'NULL' : "md5(string_agg(md5(to_jsonb(r)::text),',' ORDER BY md5(to_jsonb(r)::text)))";
      const {rows:[r]} = await db.query('SELECT count(*)::int AS count,'+hash+' AS revision FROM '+t+' r WHERE queue_id=$1',[id]);
      impact[queueReferences[t]] = r.count;
      revisions.push([t,r.revision]);
    }
    if (impact.smsNumbers || impact.whatsappNumbers || impact.emailMailboxes) throw conflict();
    return view(queue,null,digest([queue,roles,revisions.sort(([a],[b])=>a.localeCompare(b))]),impact);
  },
  async apply(db,{id},snapshot,actor) {
    const assigned = (await db.query('SELECT user_id FROM cc_queue_user_assignments WHERE queue_id=$1',[id])).rows;
    const changedUserIds = new Set(assigned.map(r=>r.user_id));
    if (!(await db.query('DELETE FROM cc_queues WHERE id=$1 RETURNING id',[id])).rowCount) throw conflict();
    const changedRoleIds = await removeScopeIds(db,'queues',[id],{actor,reason:'queue deleted',transaction:(tx,fn)=>fn(tx),
      notify:async ({userIds})=>{for(const user of userIds) changedUserIds.add(user);}});
    if (changedRoleIds.length !== snapshot.impact.affectedRoles || (await db.query('SELECT 1 FROM cc_queues WHERE id=$1',[id])).rowCount) throw conflict();
    return {receipt:{id,verified:true},changedRoleIds,changedUserIds:[...changedUserIds]};
  },
};
directoryChanges.propose_queue_channel_policy = {
  ...queueBase,
  permissions: ['queues:read', 'queues:update'],
  usesRawScope: true,
  authorize(_db, a, scopes) {
    for (const scope of scopes) accessible(scope, a.id, 'queueIds');
  },
  schema: z.strictObject({
    id,
    channel: z.enum(CONFIGURABLE_CHANNELS),
    settings: partial({
      enabled: flag,
      maxConcurrent: z.int().min(1).max(100),
      weight: z.number().min(0.01).max(1),
    }),
  }),
  description: 'Review a change to the enablement, concurrency or capacity weight for a queue channel.',
  async lock(db, a) {
    await db.query('SELECT pg_advisory_xact_lock(741901,5)');
    await queueBase.lock(db, a);
  },
  async snapshot(db, a) {
    if (!(await db.query('SELECT id FROM cc_queues WHERE id=$1', [a.id])).rowCount) throw missing();
    const current = await readUtilization(db, 'queue', a.id);
    const policies = parseChannelPolicies(
      current.policies.map((policy) =>
        policy.channel === a.channel ? { ...policy, ...a.settings } : policy,
      ),
    );
    return {
      ...view(current.policies, policies, current.revision, { id: a.id, channel: a.channel }),
      policies,
    };
  },
  async apply(db, a, s, actor) {
    const saved = await saveUtilizationInTransaction(db, {
      scope: 'queue',
      id: a.id,
      expectedRevision: s.revision,
      policies: s.policies,
      actor: actor.id,
    });
    if (digest(saved.policies) !== digest(s.after)) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};
directoryChanges.propose_queue_extension = {
  ...queueBase,
  permissions: ['queues:read', 'queues:update', 'extensions:assign'],
  authorize(_db, a, scopes) {
    for (const scope of scopes) accessible(scope, a.id, 'queueIds');
  },
  schema: z.strictObject({
    id,
    number: z
      .string()
      .regex(/^[1-9]\d{2,4}$/)
      .nullable(),
  }),
  description: 'Assign or clear a queue extension from the configured extension pools.',
  async lock(db, a) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('cc:extension-directory',0))");
    await queueBase.lock(db, a);
  },
  async snapshot(db, a) {
    const {
      rows: [q],
    } = await db.query(
      'SELECT a.number FROM cc_queues q LEFT JOIN cc_extension_assignments a ON a.queue_id=q.id WHERE q.id=$1',
      [a.id],
    );
    if (!q) throw missing();
    return view(q.number, a.number, q.number, { id: a.id });
  },
  async apply(db, a, s, actor) {
    await assignExtensionInTransaction(db, actor.id, {
      type: 'queue',
      targetId: a.id,
      number: a.number,
      expectedNumber: s.before,
    });
    if (!(await this.snapshot(db, a)).matches) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};
directoryChanges.propose_queue_agent_priority = {
  ...queueBase,
  permissions: ['queues:read', 'queues:agents.assign'],
  usesRawScope: true,
  authorize(_db, a, scopes) {
    for (const scope of scopes) accessible(scope, a.id, 'queueIds');
  },
  schema: z.strictObject({ id, userId: id, priority: z.int().min(1).max(5) }),
  description: 'Change the priority of one existing queue assignment (1 to 5).',
  async snapshot(db, a) {
    const {
      rows: [row],
    } = await db.query(
      'SELECT priority,updated_at::text AS revision FROM cc_queue_user_assignments WHERE queue_id=$1 AND user_id=$2',
      [a.id, a.userId],
    );
    if (!row) throw missing();
    return view(row.priority, a.priority, row.revision, { id: a.id, userId: a.userId });
  },
  async lock(db, a) {
    await queueBase.lock(db, a);
    await db.query('SELECT id FROM cc_queue_user_assignments WHERE queue_id=$1 AND user_id=$2 FOR UPDATE', [
      a.id,
      a.userId,
    ]);
  },
  async apply(db, a) {
    await updateAssignmentPriorities(db, a.id, [{ userId: a.userId, priority: a.priority }], {
      inTransaction: true,
    });
    if (!(await this.snapshot(db, a)).matches) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};
directoryChanges.propose_queue_wrapup_codes = {
  ...queueBase,
  permissions: ['queues:read', 'queues:update', 'wrapup_codes:read'],
  usesRawScope: true,
  schema: z.strictObject({ id, codeIds: z.array(id).max(500) }),
  description: 'Review replacement of a queue’s assigned wrap-up codes, including removals.',
  async authorize(db, a, [qr, qw, codes]) {
    accessible(qr, a.id, 'queueIds');
    accessible(qw, a.id, 'queueIds');
    const old = (await db.query('SELECT wrapup_code_id FROM cc_queue_wrapup_codes WHERE queue_id=$1', [a.id]))
      .rows;
    for (const key of [...a.codeIds, ...old.map((r) => r.wrapup_code_id)]) accessible(codes, key);
  },
  async snapshot(db, a) {
    const row = (await db.query('SELECT updated_at::text AS revision FROM cc_queues WHERE id=$1', [a.id]))
      .rows[0];
    if (!row) throw missing();
    const after = [...new Set(a.codeIds)].sort();
    if (
      (await db.query('SELECT id FROM cc_wrapup_codes WHERE id=ANY($1::text[])', [after])).rowCount !==
      after.length
    )
      throw missing();
    const before = (
      await db.query('SELECT wrapup_code_id FROM cc_queue_wrapup_codes WHERE queue_id=$1', [a.id])
    ).rows
      .map((r) => r.wrapup_code_id)
      .sort();
    return view(before, after, row.revision, { id: a.id });
  },
  async apply(db, a, s) {
    await db.query(
      'DELETE FROM cc_queue_wrapup_codes WHERE queue_id=$1 AND NOT(wrapup_code_id=ANY($2::text[]))',
      [a.id, s.after],
    );
    for (const code of s.after.filter((code) => !s.before.includes(code)))
      await db.query('INSERT INTO cc_queue_wrapup_codes(id,queue_id,wrapup_code_id) VALUES($1,$2,$3)', [
        randomUUID(),
        a.id,
        code,
      ]);
    if (!(await this.snapshot(db, a)).matches) throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};

directoryChanges.propose_queue_outbound_number = {
  ...queueBase,
  usesRawScope: true,
  permissions: ['queues:read', 'queues:update', 'numbers:read'],
  schema: z.strictObject({ id, numberId: id.nullable() }),
  description:
    'Review the outbound caller ID of a queue using an active, account-owned Telnyx number. Set it to null to clear it.',
  async authorize(db, a, [qr, qw, numbers]) {
    accessible(qr, a.id, 'queueIds');
    accessible(qw, a.id, 'queueIds');
    if (a.numberId) accessible(numbers, a.numberId);
    const {
      rows: [q],
    } = await db.query('SELECT outbound_number_id FROM cc_queues WHERE id=$1', [a.id]);
    if (q?.outbound_number_id) accessible(numbers, q.outbound_number_id);
  },
  async snapshot(db, a, { lookupNumber = ownedVoiceNumber } = {}) {
    const {
      rows: [q],
    } = await db.query(
      'SELECT outbound_number_id, outbound_number,updated_at::text AS revision FROM cc_queues WHERE id=$1',
      [a.id],
    );
    if (!q) throw missing();
    const number = a.numberId ? await lookupNumber(a.numberId) : null;
    if (a.numberId && number?.id !== a.numberId) throw missing();
    return view(
      { id: q.outbound_number_id, number: q.outbound_number },
      { id: number?.id || null, number: number?.number || null },
      q.revision,
      { id: a.id },
    );
  },
  async apply(db, a, s) {
    const {
      rows: [saved],
    } = await db.query(
      'UPDATE cc_queues SET outbound_number_id=$2,outbound_number=$3,updated_at=clock_timestamp() WHERE id=$1 RETURNING outbound_number_id,outbound_number',
      [a.id, s.after.id, s.after.number],
    );
    if (saved?.outbound_number_id !== s.after.id || saved.outbound_number !== s.after.number)
      throw conflict();
    return { receipt: { id: a.id, verified: true } };
  },
};
