import { z } from 'zod';
import { reportingAccess } from '../ai-reporting/access.mjs';
import { businessAccess } from '../ai-reporting/business-access.mjs';
import { resolveWindow } from '../ai-reporting/data.mjs';
import { operationalSource } from '../ai-reporting/operational-data.mjs';
import { scopeDigest } from '../ai-reporting/hash.mjs';
import { REPORT_CHANNELS } from '../ai-reporting/spec.mjs';
import { interactionScopeSql } from '../authz/scope.mjs';
import { admitsDataset, supervisorSpec } from './supervisor-reports.mjs';

// Each row must satisfy both history and reporting permissions at its own queue.
// Reading the aggregate never authorizes reading a message, recording or transcript.
export function supervisorExceptions(db, owner, context, authorize) {
  async function access() {
    const monitor = await authorize();
    const report = await reportingAccess(db, owner, 'reports:ai');
    if (!admitsDataset(report, 'assisted_intake'))
      throw Object.assign(Error('History access required'), { status: 403 });
    if ((monitor.clauses || [monitor]).some((s) => s.campaignIds != null))
      throw Object.assign(Error('Campaign attribution unavailable'), { status: 403 });
    return { report, monitor, history: await businessAccess(db, report.scope, 'assisted_intake') };
  }
  return {
    family: 'reporting',
    description:
      'Find individual failed/abandoned interactions or rejected/unanswered/cancelled routing offers within authorized queues. Uses the same creation cohort as the corresponding report. Returns recorded outcomes, time, channel, queue and IDs for follow-up. For interactions the queue is the last stored queue; offers use the queue at offer time.',
    schema: z.strictObject({
      kind: z.enum(['interactions', 'offers']),
      period: z.string().max(21).optional(),
      timezone: z.string().max(100).optional(),
      queueId: z.string().min(1).max(200).optional(),
      channel: z.enum(REPORT_CHANNELS).optional(),
      offset: z.int().min(0).max(50000).default(0),
    }),
    async run({ kind, period = 'last_7_days', timezone, queueId, channel, offset = 0 }) {
      const initial = await access();
      const offers = kind === 'offers',
        dataset = offers ? 'routing_offers' : 'interaction_outcomes';
      const spec = supervisorSpec({ dataset, period, timezone }, { timezone: context.timezone });
      const window = await resolveWindow(db, spec);
      const values = [
        window.from,
        window.to,
        offers ? ['rejected', 'no_answer', 'cancelled'] : ['failed', 'abandoned'],
        offset,
        window.asOf,
        REPORT_CHANNELS,
      ];
      const where = [
        'f.cohort_at >= $1',
        'f.cohort_at < $2',
        'f.state=ANY($3::text[])',
        'f.ended_at BETWEEN f.started_at AND $5',
        'f.channel=ANY($6::text[])',
      ];
      if (offers) where.push('(f.accepted_at IS NULL OR f.accepted_at > $5)');
      for (const scope of [...initial.history.scopes, initial.monitor]) {
        const parts = interactionScopeSql(
          scope,
          {
            queue: 'f.queue_id',
            agent: offers ? 'f.agent_id' : 'participant.agent_id',
            channel: 'f.channel',
          },
          values,
        );
        if (parts.length)
          where.push(
            offers
              ? parts.join(' AND ')
              : `EXISTS (
          SELECT 1 FROM (SELECT NULL::text agent_id UNION ALL SELECT s.agent_id FROM acd_segments s
            WHERE s.work_item_id=f.work_item_id AND s.kind='agent' AND s.queue_id=f.queue_id) participant
          WHERE ${parts.join(' AND ')})`,
          );
      }
      if (queueId) where.push('f.queue_id=$' + values.push(queueId));
      if (channel) where.push('f.channel=$' + values.push(channel));
      const { rows } = await db.query(
        `WITH f AS (${operationalSource(dataset, offers)})
        SELECT f.id,f.work_item_id AS "interactionId",f.state AS outcome,f.channel,f.queue_id AS "queueId",q.name AS queue,
          f.agent_id AS "offeredAgentId",f.cohort_at AS "createdAt",f.ended_at AS "endedAt"
        FROM f LEFT JOIN cc_queues q ON q.id=f.queue_id WHERE ${where.join(' AND ')}
        ORDER BY f.cohort_at DESC,f.id DESC LIMIT 26 OFFSET $4`,
        values,
      );
      const latest = await access();
      if (
        latest.report.operationHash !== initial.report.operationHash ||
        latest.history.hash !== initial.history.hash ||
        scopeDigest(initial.monitor) !== scopeDigest(latest.monitor)
      )
        throw Object.assign(Error('Reporting scope changed'), { status: 403 });
      return { window, kind, items: rows.slice(0, 25), nextOffset: rows.length > 25 ? offset + 25 : null };
    },
  };
}
