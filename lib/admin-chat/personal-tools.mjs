import { adherence } from '../wfm/analytics.mjs';
import { z } from 'zod';
import { RELEASED_CHANNELS } from '../acd/channel-registry.mjs';
import { operationalSource } from '../ai-reporting/operational-data.mjs';
import { createOperations } from '../wfm/operations.mjs';
import { createWfmStore } from '../wfm/store.mjs';
import { operationalScopeWhere } from './tool-scope.mjs';

const boundary = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).describe(
  'Use YYYY-MM-DD for a whole local calendar day, or an ISO timestamp with offset. Start inclusive, end exclusive.',
);
const timezone = z.string().min(1).max(80).refine(value => {
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}).optional().describe('IANA display/calendar timezone. Defaults to the chat timezone, or UTC for external clients.');
function periodSchema(fields = {}) {
  return z.strictObject({ from: boundary, to: boundary, timezone, ...fields }).refine(({ from, to }) => {
    const duration = Date.parse(to) - Date.parse(from);
    return (from.length === 10) === (to.length === 10) && duration > 0 && duration <= 31 * 86400000;
  }, 'Choose up to 31 local days, or a positive timestamp interval up to 31 days.');
}

// Use the zone's offset at each event. A shift may cross a clock change.
function timeDisplay(timeZone) {
  if (timeZone === 'UTC') return value => value == null ? null : new Date(value).toISOString();
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23', timeZoneName: 'longOffset' });
  return value => {
    if (value == null) return null;
    const p = Object.fromEntries(format.formatToParts(new Date(value)).map(part => [part.type, part.value]));
    const offset = p.timeZoneName.replace('GMT', '') || 'Z';
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.fractionalSecond}${offset}`;
  };
}
const paging = { offset: z.int().nonnegative().optional(), limit: z.int().min(1).max(50).optional() };
const direction = z.enum(['inbound', 'outbound', 'internal']);
const page = (rows, offset, limit) => ({
  items: rows.slice(0, limit),
  nextOffset: rows.length > limit ? offset + limit : null,
});

// A transfer can have several owners. Apply the principal and the role scope to
// individual facts before grouping by interaction. Never join peer segments.
function segments(scope, params) {
  const visible = operationalScopeWhere(scope, { agent: 's.agent_id', queue: 's.queue_id', channel: 'w.channel' }, params);
  return `SELECT s.work_item_id,s.queue_id,s.started_at,s.answered_at,s.ended_at,s.outcome,w.direction,w.channel,
    s.answered_at BETWEEN s.started_at AND least(s.ended_at,now()) AS confirmed,
    CASE WHEN s.answered_at BETWEEN s.started_at AND s.ended_at AND s.ended_at<=now()
      THEN extract(epoch FROM s.ended_at-s.answered_at) END AS connected,
    CASE WHEN s.ended_at>=s.started_at AND s.wrapup_ended_at BETWEEN s.ended_at AND now()
      THEN extract(epoch FROM s.wrapup_ended_at-s.ended_at) END AS wrapup,
    CASE WHEN s.ended_at>=s.started_at AND s.wrapup_ended_at BETWEEN s.ended_at AND now()
      THEN extract(epoch FROM s.wrapup_ended_at-s.started_at) END AS handling
    FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id
    WHERE s.kind='agent' AND s.agent_id=$1 AND s.started_at >= $2 AND s.started_at < $3 AND (${visible})`;
}

function offers(scope, params) {
  const visible = operationalScopeWhere(scope, { agent: 'f.agent_id', queue: 'f.queue_id', channel: 'f.channel' }, params);
  return `SELECT f.id,f.work_item_id,f.channel,f.queue_id,f.started_at,f.ended_at,
    CASE WHEN f.accepted_at<=now() OR f.state='accepted' THEN 'accepted'
         WHEN f.state IN ('created','ringing') THEN 'pending'
         WHEN f.ended_at BETWEEN f.started_at AND now() AND f.state IN ('no_answer','rejected','cancelled') THEN f.state
         ELSE 'unavailable' END AS outcome
    FROM (${operationalSource('routing_offers', true)}) f
    WHERE f.agent_id=$1 AND f.started_at >= $2 AND f.started_at < $3 AND (${visible})`;
}

export function personalCommands(authz, scopeFor, db, chatTimezone = 'UTC') {
  const actor = String(authz.user.id);
  const tools = {};
  if (authz.can('agent:self')) {
    tools.list_my_calls = {
      family: 'personal',
      description: 'List my own ACD voice calls, newest first. One row per interaction with my segments starting in [from,to). Can filter direction, confirmed answers, and calls transferred by me. Times and queues describe only my participation. connectedSeconds covers measured segments; use connectedSamples. Follow nextOffset for additional calls.',
      schema: periodSchema({ ...paging, direction: direction.optional(), answeredOnly: z.boolean().optional(), transferredOnly: z.boolean().optional() }),
      async run({ from, to, direction, answeredOnly = false, transferredOnly = false, offset = 0, limit = 25 }, display) {
        const params = [actor, from, to, direction || null, answeredOnly, transferredOnly, limit + 1, offset];
        const facts = segments(await scopeFor('agent:self'), params);
        const { rows } = await db.query(`WITH s AS (${facts})
          SELECT s.work_item_id AS "interactionId",s.direction,min(s.started_at) AS "firstStartedAt",
            max(s.started_at) AS "lastStartedAt",min(s.answered_at) FILTER(WHERE s.confirmed) AS "firstAnsweredAt",
            CASE WHEN bool_and(s.ended_at IS NOT NULL) THEN max(s.ended_at) END AS "endedAt",
            array_remove(array_agg(DISTINCT coalesce(q.name,s.queue_id)),NULL) AS queues,
            count(*)::int AS segments,count(*) FILTER(WHERE s.outcome='transferred')::int AS "transferredSegments",
            round(sum(s.connected))::int AS "connectedSeconds",count(s.connected)::int AS "connectedSamples"
          FROM s LEFT JOIN cc_queues q ON q.id=s.queue_id
          WHERE s.channel='voice' AND ($4::text IS NULL OR s.direction=$4)
          GROUP BY s.work_item_id,s.direction
          HAVING (NOT $5 OR bool_or(s.confirmed)) AND (NOT $6 OR bool_or(s.outcome='transferred'))
          ORDER BY max(s.started_at) DESC,s.work_item_id LIMIT $7 OFFSET $8`, params);
        const result = page(rows, offset, limit);
        for (const call of result.items) {
          for (const key of ['firstStartedAt','lastStartedAt','firstAnsweredAt','endedAt']) call[key] = display(call[key]);
        }
        return result;
      },
    };
    tools.list_my_missed_offers = {
      family: 'personal',
      description: 'List my routing offers created in [from,to) with a confirmed no-answer outcome (default). Choose rejected for explicitly declined or cancelled for withdrawn offers without retained acceptance. Returns individual attempts newest first with time and queue at offer time. Optional channel. Follow nextOffset.',
      schema: periodSchema({ ...paging, outcome: z.enum(['no_answer','rejected','cancelled']).optional(), channel: z.enum(RELEASED_CHANNELS).optional() }),
      async run({ from, to, outcome = 'no_answer', channel, offset = 0, limit = 25 }, display) {
        const params = [actor, from, to, outcome, channel || null, limit + 1, offset];
        const facts = offers(await scopeFor('agent:self'), params);
        const { rows } = await db.query(`WITH f AS (${facts})
          SELECT f.id AS "offerId",f.work_item_id AS "interactionId",f.channel,f.outcome,
            f.started_at AS "offeredAt",f.ended_at AS "endedAt",coalesce(q.name,f.queue_id) AS queue
          FROM f LEFT JOIN cc_queues q ON q.id=f.queue_id WHERE f.outcome=$4 AND ($5::text IS NULL OR f.channel=$5)
          ORDER BY f.started_at DESC,f.id LIMIT $6 OFFSET $7`, params);
        const result = page(rows, offset, limit);
        for (const offer of result.items) {
          offer.offeredAt = display(offer.offeredAt);
          offer.endedAt = display(offer.endedAt);
        }
        return { outcome, ...result };
      },
    };
    tools.my_performance = {
      family: 'personal',
      description: 'Aggregate my own retained ACD activity by channel over [from,to). Count distinct answered interactions by segment start and actual routing offers by creation time. Durations are per measured segment, in seconds. Connected time includes holds; complete handling includes assigned time plus recorded wrap-up. Filter by queue ID and channel, optionally group by local day and compare the preceding equal period. Missing measurements are null. Empty channels means no matching evidence.',
      schema: periodSchema({queueId:z.string().min(1).max(160).optional(),channel:z.enum(RELEASED_CHANNELS).optional(),
        compareTo:z.literal('previous_period').optional(), groupBy:z.enum(['channel','day_channel']).default('channel')}),
      async run({from,to,queueId,channel,groupBy,compareTo,previousFrom,timezone}) {
        const scope = await scopeFor('agent:self');
        async function metrics(start,end) {
          const params = [actor,start,end,queueId ?? null,channel ?? null];
          const byDay = groupBy === 'day_channel';
          if (byDay) params.push(timezone);
          const grain = byDay ? "(started_at AT TIME ZONE $6)::date::text AS day," : '';
          const groups = byDay ? 'day,channel' : 'channel';
          const mine = segments(scope, params), attempts = offers(scope, params);
          const { rows } = await db.query(`WITH s AS (SELECT * FROM (${mine}) m WHERE ($4::text IS NULL OR queue_id=$4) AND ($5::text IS NULL OR channel=$5)),
            f AS (SELECT * FROM (${attempts}) m WHERE ($4::text IS NULL OR queue_id=$4) AND ($5::text IS NULL OR channel=$5)),
            h AS (SELECT ${grain}channel,count(DISTINCT work_item_id) FILTER(WHERE confirmed)::int AS answered,
              round(avg(connected) FILTER(WHERE channel IN ('voice','video')))::int AS connected_average,
              count(connected) FILTER(WHERE channel IN ('voice','video'))::int AS connected_samples,
              round(avg(wrapup))::int AS wrapup_average,count(wrapup)::int AS wrapup_samples,
              round(avg(handling))::int AS handling_average,count(handling)::int AS handling_samples FROM s GROUP BY ${groups}),
            o AS (SELECT ${grain}channel,count(*)::int AS offers,count(*) FILTER(WHERE outcome='accepted')::int AS accepted,
              count(*) FILTER(WHERE outcome='no_answer')::int AS missed,count(*) FILTER(WHERE outcome='rejected')::int AS rejected,
              count(*) FILTER(WHERE outcome='cancelled')::int AS cancelled,count(*) FILTER(WHERE outcome='pending')::int AS pending,
              count(*) FILTER(WHERE outcome='unavailable')::int AS unclassified FROM f GROUP BY ${groups})
            SELECT ${groups},coalesce(offers,0) AS offers,coalesce(accepted,0) AS accepted,coalesce(missed,0) AS missed,
              coalesce(rejected,0) AS rejected,coalesce(cancelled,0) AS cancelled,coalesce(pending,0) AS pending,
              coalesce(unclassified,0) AS unclassified,coalesce(answered,0) AS answered_interactions,
              connected_average AS average_connected_seconds,coalesce(connected_samples,0) AS connected_samples,
              wrapup_average AS average_wrapup_seconds,coalesce(wrapup_samples,0) AS wrapup_samples,
              handling_average AS average_handling_seconds,coalesce(handling_samples,0) AS handling_samples
            FROM h FULL JOIN o USING(${groups}) ORDER BY ${groups}`, params);
          return rows;
        }
        const channels = await metrics(from,to);
        const previous = compareTo ? {from:previousFrom,to:from,channels:await metrics(previousFrom,from)} : undefined;
        return {metricVersion:2, scope:'self', asOf:new Date().toISOString(), groupBy:groupBy || 'channel', channels,previous};
      },
    };
  }
  if (authz.can('workforce:self')) {
    tools.my_schedule = {
      family: 'personal',
      description: 'Read my published WFM activities overlapping [from,to), including shift bounds, breaks, paid flags and planning timezone. paidSeconds is measured across the entire requested window, clipped at both ends; unknownPaidActivities counts activities with no paid flag. Follow nextOffset for additional activities.',
      schema: periodSchema({ ...paging, limit: z.int().min(1).max(250).optional() }),
      async run({ from, to, offset = 0, limit = 250 }, display) {
        await scopeFor('workforce:self');
        const slots = await createOperations(createWfmStore(db)).selfSchedule(actor, { from, to });
        const start = Date.parse(from), end = Date.parse(to);
        let paidSeconds = 0, unknownPaidActivities = 0;
        for (const slot of slots) {
          if (slot.data?.paid === true)
            paidSeconds += (Math.min(end, Date.parse(slot.ends_at)) - Math.max(start, Date.parse(slot.starts_at))) / 1000;
          else if (slot.data?.paid !== false) unknownPaidActivities++;
        }
        const activities = slots.slice(offset, offset + limit).map(({ starts_at, ends_at, activity, data }) => ({
          starts_at: display(starts_at), ends_at: display(ends_at), activity, shiftStart: display(data?.shiftStart), shiftEnd: display(data?.shiftEnd),
          paid: data?.paid ?? null, timezone: data?.timezone ?? null,
        }));
        const truncated = offset + activities.length < slots.length;
        return { activities, totalActivities: slots.length, paidSeconds, unknownPaidActivities,
          truncated, nextOffset: truncated ? offset + limit : null };
      },
    };
  }
  if (authz.can('agent:self') && authz.can('workforce:self')) {
    tools.my_schedule_adherence = {
      family:'personal',
      description:'Compare my own elapsed published WFM activities with my recorded statuses. Returns observed, unmapped and unknown seconds and a weighted adherence percentage for mapped observations. Uses the WFM 60-second grace per activity. No evidence yields null.',
      schema:periodSchema(),
      async run({from,to}) {
        for (const key of ['agent:self','workforce:self']) {
          if ((await scopeFor(key)).restricted) throw Object.assign(Error('Status history has no queue or channel attribution'), {status:403});
        }
        const now = new Date();
        const bounds = [actor,from,to,now];
        const activities = await db.query(`SELECT c.agent_id,c.activity,greatest(c.starts_at,$2) AS starts_at,
          least(c.ends_at,$3,$4) AS ends_at,u.config->'activityStates'->c.activity AS states
          FROM wfm_agent_calendar c JOIN wfm_units u ON c.unit_id=u.id
          WHERE c.agent_id=$1 AND c.starts_at<least($3::timestamptz,$4::timestamptz) AND c.ends_at>$2
          ORDER BY c.starts_at,c.id`,bounds);
        const actuals = await db.query(`SELECT user_id,status,started_at,ended_at FROM cc_agent_status_intervals
          WHERE user_id=$1 AND started_at<least($3::timestamptz,$4::timestamptz) AND ended_at>$2
          UNION ALL SELECT agent_id,CASE WHEN presence='offline' THEN 'offline' WHEN workflow_state='handling' THEN 'busy'
            WHEN workflow_state='wrapup' THEN 'wrap-up' ELSE manual_status END,status_started_at,$4
          FROM acd_agent_state WHERE agent_id=$1 AND status_started_at<least($3::timestamptz,$4::timestamptz) AND $4>$2`,bounds);
        const totals = {elapsedScheduledSeconds:0,observedSeconds:0,unknownSeconds:0,unmappedObservedSeconds:0,mappedObservedSeconds:0,outOfAdherenceSeconds:0};
        for (const activity of activities.rows) {
          const {rows:[result]} = adherence([activity],actuals.rows,{[activity.activity]:activity.states || []},{now:now.getTime()});
          totals.elapsedScheduledSeconds += result.scheduledSeconds;
          totals.observedSeconds += result.observedSeconds;
          totals.unknownSeconds += result.unknownSeconds;
          if (result.mapped) {
            totals.mappedObservedSeconds += result.observedSeconds;
            totals.outOfAdherenceSeconds += result.outOfAdherenceSeconds;
          } else totals.unmappedObservedSeconds += result.observedSeconds;
        }
        return {...totals,activities:activities.rowCount,asOf:now.toISOString(),adherencePercent:totals.mappedObservedSeconds
          ? 100 * (1 - totals.outOfAdherenceSeconds / totals.mappedObservedSeconds) : null};
      },
    };
  }
  for (const tool of Object.values(tools)) {
    const read = tool.run;
    tool.run = async input => {
      const timezone = input.timezone ?? chatTimezone;
      let { from, to } = input;
      let previousFrom;
      if (from.length === 10) {
        const { rows } = await db.query(
          'SELECT $1::date::timestamp AT TIME ZONE $3 AS start, $2::date::timestamp AT TIME ZONE $3 AS finish, ($1::date - ($2::date - $1::date))::timestamp AT TIME ZONE $3 AS previous',
          [from, to, timezone],
        );
        if (input.compareTo) previousFrom = rows[0].previous.toISOString();
        from = rows[0].start.toISOString();
        to = rows[0].finish.toISOString();
      }
      if (input.compareTo && !previousFrom) previousFrom = new Date(Date.parse(from) - (Date.parse(to) - Date.parse(from))).toISOString();
      const display = timeDisplay(timezone);
      return { from: display(from), to: display(to), timezone, ...await read({ ...input, from, to, previousFrom, timezone }, display) };
    };
  }
  return tools;
}
