import { z } from 'zod';
import { operationalScopeWhere } from './tool-scope.mjs';
import { RELEASED_CHANNELS } from '../acd/channel-registry.mjs';
import { candidatesForQueue, filterByCapacity } from '../acd/router.mjs';
import { channelProfile } from '../acd/channels.mjs';
import { reportingAccess } from '../ai-reporting/access.mjs';
import { scopeDigest } from '../ai-reporting/hash.mjs';
import { businessAccess } from '../ai-reporting/business-access.mjs';
import { admitsDataset } from './supervisor-reports.mjs';

export const liveQueueTool = (db, scopeFor) => ({
  family: 'monitoring',
  description:
    'Current waiting, offered and active work by queue and channel with longest wait in seconds. Defaults to voice. Use all for released channels. Sort by waiting, active or longestWait to rank the full permitted population before pagination.',
  schema: z.strictObject({
    name: z.string().max(120).optional(),
    channel: z.enum([...RELEASED_CHANNELS, 'all']).default('voice'),
    sort: z.enum(['name','waiting','active','longestWait']).default('name'),
    offset: z.int().min(0).max(50000).default(0),
  }),
  async run({ name = '', channel = 'voice', sort = 'name', offset = 0 }) {
    const scope = await scopeFor('monitor:read'),
      params = [name, channel === 'all' ? RELEASED_CHANNELS : [channel], offset];
    const visible = operationalScopeWhere(
      scope,
      { queue: 'q.id', agent: 'participant.agent_id', channel: 'ch.id' },
      params,
    );
    const rank = new Map([['waiting','waiting DESC,'],['active','active DESC,'],['longestWait','"longestWaitSeconds" DESC NULLS LAST,']]).get(sort) || '';
    const { rows } = await db.query(
      `SELECT q.id,q.name,ch.id channel,count(*) FILTER(WHERE w.state='queued')::int waiting,
      count(*) FILTER(WHERE w.state='offered')::int offered,count(*) FILTER(WHERE w.state='active')::int active,
      max(greatest(0,extract(epoch FROM now()-coalesce(visit.started_at,w.enqueued_at,w.created_at)))) FILTER(WHERE w.state IN ('queued','offered'))::int AS "longestWaitSeconds"
      FROM cc_queues q CROSS JOIN unnest($2::text[]) ch(id)
      LEFT JOIN acd_work_items w ON w.queue_id=q.id AND w.channel=ch.id AND w.terminal_at IS NULL AND w.state IN ('queued','offered','active')
      LEFT JOIN LATERAL (SELECT s.started_at FROM acd_segments s WHERE s.work_item_id=w.id AND s.kind='queue_wait' AND s.queue_id=q.id AND s.ended_at IS NULL ORDER BY s.seq DESC LIMIT 1) visit ON true
      WHERE strpos(lower(q.name),lower($1))>0 AND EXISTS (SELECT 1 FROM (
        SELECT NULL::text agent_id UNION ALL SELECT s.agent_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.queue_id=q.id AND s.kind='agent' AND s.ended_at IS NULL
        UNION ALL SELECT o.agent_id FROM acd_offers o WHERE o.work_item_id=w.id AND o.state IN ('created','ringing')
      ) participant WHERE ${visible})
      GROUP BY q.id,q.name,ch.id ORDER BY ${rank} q.name,q.id,ch.id LIMIT 26 OFFSET $3`,
      params,
    );
    if (scopeDigest(scope) !== scopeDigest(await scopeFor('monitor:read')))
      throw Object.assign(Error('Monitoring scope changed'), { status: 403 });
    return {
      asOf: new Date().toISOString(),
      items: rows.slice(0, 25),
      nextOffset: rows.length > 25 ? offset + 25 : null,
    };
  },
});

async function plannedStaff(db, scope, queueId, channel, at, historical) {
  const { units, hash } = await businessAccess(db, scope, 'wfm_schedule');
  const groups = units.flatMap((u) =>
    (u.config.groups || [])
      .filter((g) => g.queueId === queueId && g.channel === channel)
      .map((g) => ({ unit: u.id, group: g.id })),
  );
  if (!groups.length) return { ids: null, hash };
  const picks = 'jsonb_to_recordset($1::jsonb) pick(unit uuid,"group" text)';
  const { rows } = await db.query(
    historical
      ? `
    SELECT pick.unit,pick."group",u.version,rev.document FROM ${picks}
    JOIN wfm_units u ON u.id=pick.unit
    LEFT JOIN wfm_schedules s ON s.unit_id=pick.unit AND s.from_at<=$2 AND s.to_at>$2
    LEFT JOIN LATERAL (SELECT r.document FROM wfm_schedule_revisions r
      WHERE r.schedule_id=s.id AND r.published_at<=$2 ORDER BY r.revision DESC LIMIT 1) rev ON true`
      : `SELECT pick.unit,pick."group",s.id schedule_id,c.agent_id FROM ${picks}
    LEFT JOIN wfm_schedules s ON s.unit_id=pick.unit AND s.published_revision>0 AND s.from_at<=$2 AND s.to_at>$2
    LEFT JOIN wfm_agent_calendar c ON c.schedule_id=s.id AND c.revision=s.published_revision AND c.group_id=pick."group"
      AND c.activity='on_queue' AND c.starts_at<=$2 AND c.ends_at>$2`,
    [JSON.stringify(groups), at],
  );
  if (!historical)
    return {
      hash,
      ids: rows.some((r) => !r.schedule_id) ? null : rows.map((r) => r.agent_id).filter(Boolean),
    };
  // A group-to-queue mapping can change. Only attribute a retained revision if its unit version can be verified.
  const published = rows.filter((r) => r.document);
  if (
    !groups.every((g) => published.some((r) => r.unit === g.unit)) ||
    published.some((r) => r.document.unitVersion !== r.version || !Array.isArray(r.document.shifts))
  )
    return { ids: null, hash };
  const instant = Date.parse(at);
  return {
    hash,
    ids: published.flatMap((r) =>
      r.document.shifts
        .filter((shift) =>
          shift.activities?.some(
            (a) =>
              a.activity === 'on_queue' &&
              a.groupId === r.group &&
              Date.parse(a.start) <= instant &&
              Date.parse(a.end) > instant,
          ),
        )
        .map((shift) => shift.agentId),
    ),
  };
}

export function staffingTool(db, scopeFor, authz, canUseReports, reportsEnabled = async () => true) {
  return {
    family: 'monitoring',
    description:
      'Get queue staffing by queue ID and channel. Distinguishes enabled assignments, active queue membership, observed serving, published on-queue activity and agents with current channel capacity. Historical assignment and capacity are unknown. Use live_queue_activity for queue IDs.',
    schema: z.strictObject({
      queueId: z.string().min(1).max(200),
      channel: z.enum(RELEASED_CHANNELS).default('voice'),
      asOf: z.iso.datetime({ offset: true }).optional(),
      offset: z.int().min(0).max(50000).default(0),
    }),
    async run({ queueId, channel = 'voice', asOf, offset = 0 }) {
      const now = new Date(),
        at = asOf || now.toISOString();
      if (Date.parse(at) > +now)
        throw Object.assign(Error('Choose a past or current instant.'), { status: 422 });
      const scope = await scopeFor('monitor:read');
      let plan, initialReport;
      if (canUseReports && (await reportsEnabled())) {
        initialReport = await reportingAccess(db, String(authz.user.id), 'reports:ai');
        if (admitsDataset(initialReport, 'wfm_schedule')) {
          try {
            plan = await plannedStaff(db, initialReport.scope, queueId, channel, at, Boolean(asOf));
          } catch (error) {
            if (error.status !== 422) throw error;
          }
        }
      }
      const scheduleAvailable = Array.isArray(plan?.ids);
      const params = [queueId, channel, at, Boolean(asOf), plan?.ids || []];
      const visible = operationalScopeWhere(
        scope,
        { queue: '$1::text', channel: '$2::text', agent: 'e.agent_id' },
        params,
      );
      const { rows } = await db.query(
        `WITH assigned AS (
        SELECT user_id agent_id,activated_at IS NOT NULL AND deactivated_at IS NULL AS active FROM cc_queue_user_assignments WHERE queue_id=$1 AND enabled AND NOT $4
      ), serving AS (SELECT DISTINCT s.agent_id FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id
        WHERE s.queue_id=$1 AND w.channel=$2 AND s.kind='agent' AND coalesce(s.answered_at,s.started_at)<=$3 AND (s.ended_at IS NULL OR s.ended_at>$3)
        AND (w.channel NOT IN ('voice','video') OR s.answered_at IS NOT NULL)), planned AS (SELECT DISTINCT unnest($5::text[]) agent_id),
      e AS (SELECT agent_id FROM assigned UNION SELECT agent_id FROM serving UNION SELECT agent_id FROM planned)
      SELECT e.agent_id AS id,coalesce(nullif(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,e.agent_id) AS name,
        a.agent_id IS NOT NULL AS assigned,coalesce(a.active,false) AS active,s.agent_id IS NOT NULL AS serving,p.agent_id IS NOT NULL AS scheduled
      FROM e JOIN users u ON u.id=e.agent_id LEFT JOIN assigned a USING(agent_id) LEFT JOIN serving s USING(agent_id) LEFT JOIN planned p USING(agent_id)
      WHERE ${visible} ORDER BY name,e.agent_id`,
        params,
      );
      if (!rows.length) {
        const ids = [queueId, channel];
        const allowed = operationalScopeWhere(
          scope,
          { queue: 'q.id', channel: '$2::text', agent: 'NULL::text' },
          ids,
        );
        const queue = await db.query(
          `SELECT 1 FROM cc_queues q WHERE q.id=$1 AND $2::text IS NOT NULL AND (${allowed})`,
          ids,
        );
        if (!queue.rowCount) throw Object.assign(Error('Queue unavailable'), { status: 404 });
      }
      const candidates =
        !asOf && rows.some((r) => r.active)
          ? filterByCapacity(await candidatesForQueue(db, queueId, channel), channelProfile(channel))
          : [];
      if (scopeDigest(scope) !== scopeDigest(await scopeFor('monitor:read')))
        throw Object.assign(Error('Monitoring scope changed'), { status: 403 });
      if (scheduleAvailable) {
        const latest = await reportingAccess(db, String(authz.user.id), 'reports:ai');
        if (
          !(await reportsEnabled()) ||
          latest.operationHash !== initialReport.operationHash ||
          !admitsDataset(latest, 'wfm_schedule') ||
          (await businessAccess(db, latest.scope, 'wfm_schedule')).hash !== plan.hash
        )
          throw Object.assign(Error('Workforce scope changed'), { status: 403 });
      }
      const capable = new Set(candidates.map((c) => c.agent_id));
      const items = rows.map((r) => ({
        ...r,
        assigned: asOf ? null : r.assigned,
        active: asOf ? null : r.active,
        scheduled: scheduleAvailable ? r.scheduled : null,
        hasCapacity: asOf ? null : capable.has(r.id),
      }));
      const count = (key) => items.filter((row) => row[key]).length;
      return {
        asOf: at,
        queueId,
        channel,
        assigned: asOf ? null : count('assigned'),
        active: asOf ? null : count('active'),
        serving: count('serving'),
        scheduled: scheduleAvailable ? count('scheduled') : null,
        hasCapacity: asOf ? null : count('hasCapacity'),
        items: items.slice(offset, offset + 25),
        nextOffset: items.length > offset + 25 ? offset + 25 : null,
        basis:
          'Enabled and activated assignments are current. Scheduled counts use visible published on-queue activities. Channel capacity is measured before work-item skills, priority and blending. Null means unavailable.',
      };
    },
  };
}
