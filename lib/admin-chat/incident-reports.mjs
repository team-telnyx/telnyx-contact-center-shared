import { z } from 'zod';
import { assistantRequester } from './configuration-reads.mjs';
import { accessible, visibleIds } from './tool-scope.mjs';
import { voiceRequest } from './voice-changes.mjs';
import {
  assistantCohort,
  interval,
  intervalFields,
  observedHandoffRates,
  resourceId,
  routingForConversations,
  summarizeHandoffs,
  widgetFunnel,
} from './incident-cohorts.mjs';
import { callIncidentReport } from './call-incident-report.mjs';
import { deliveryIncidentReport } from './delivery-incident-report.mjs';

export const incidentToolNames = [
  'analyze_ai_handoffs',
  'analyze_call_failures',
  'analyze_routing_delays',
  'analyze_delivery_discrepancies',
  'analyze_change_impact',
];
const offset = z.int().min(0).default(0);
const period = (extra) =>
  z
    .strictObject({ ...intervalFields, ...extra })
    .refine(interval, 'Choose an increasing interval up to 31 days.');
const changeTypes = [
  'propose_assistant_promotion',
  'propose_ai_assistant_traffic',
  'propose_voice_number_binding',
];
const denied = () => Object.assign(Error('Interaction report outside permitted scope'), { status: 403 });
const number = z.string().regex(/^\+[1-9]\d{6,14}$/);
const unavailable = () =>
  Object.assign(
    Error(
      'No matching verified change on this resource. Supply a known change time for an explicitly anchored comparison.',
    ),
    { status: 404 },
  );
export function incidentReports(authz, scopeFor, db, services = {}) {
  const history = 'interactions_history:read',
    ai = 'ai_assistants:read',
    insights = 'ai_insights:read';
  if (!authz.can(history)) return {};
  const provider = services.voice || voiceRequest,
    tools = {};
  async function full(key) {
    if (!authz.can(key) || visibleIds(await scopeFor(key)) !== null) throw denied();
  }
  async function object(key, id) {
    if (!authz.can(key)) throw denied();
    accessible(await scopeFor(key), id);
  }
  function report(name, description, schema, run) {
    tools[name] = {
      family: 'diagnostics',
      description,
      schema,
      async run(args, ctx = {}) {
        await full(history);
        let progress = 0;
        const result = await run(args, { ...ctx, progress: () => ctx.onProgress?.(++progress) });
        await full(history);
        return result;
      },
    };
  }
  async function aiData(a, ctx) {
    await object(ai, a.assistantId);
    await full(insights);
    const read = services.voice || (await assistantRequester(db, a.assistantId));
    const cohort = await assistantCohort(read, a, ctx);
    const result = summarizeHandoffs(cohort, await routingForConversations(db, cohort), a.offset);
    await object(ai, a.assistantId);
    await full(insights);
    return { cohort, result };
  }
  if (authz.can(ai) && authz.can(insights)) {
    const reports = ['reports:read','reports:ai','screen:supervisor.ai-reporting'];
    if (authz.workspace !== 'agent' && reports.every(key => authz.can(key))) {
      tools.summarize_assistant_handoffs = {
        family:'reporting',description:'Summarize one assistant’s full provider cohort for phone_call or web_chat. Voice includes transfer attempts and confirmed answers. Native web chat includes exact and ambiguous widget links, handoff requests, admissions, queue entries, first human replies and mean wait. Requires full cohort visibility.',
        schema:period({assistantId:resourceId,channel:z.enum(['phone_call','web_chat']).default('phone_call')}),
        async run(a,ctx = {}) {
          async function checkPopulation() {
            for (const key of [history,...reports]) await full(key);
          }
          await checkPopulation();
          let steps = 0;
          const progress = {...ctx,progress:()=>ctx.onProgress?.(++steps)};
          if (a.channel === 'web_chat') {
            await object(ai,a.assistantId);
            await full(insights);
            const read = services.voice || (await assistantRequester(db,a.assistantId));
            const cohort = await assistantCohort(read,a,progress,false);
            const counts = await widgetFunnel(db,cohort,a.assistantId);
            await object(ai,a.assistantId);
            await full(insights);
            await checkPopulation();
            const observedRates = observedHandoffRates(counts.received, counts.requested, counts.admitted, counts.humanReplies);
            return {...a,counts,observedRates,asOf:new Date().toISOString()};
          }
          const {result} = await aiData(a,progress);
          await checkPopulation();
          const {counts,stages,coverage,exactLinkCoverage} = result;
          const observedRates = observedHandoffRates(counts.eligible, counts.transferAttempted, counts.linkedToContactCenter, counts.answered);
          return {...a,counts,observedRates,stages,coverage,exactLinkCoverage,asOf:new Date().toISOString()};
        },
      };
    }
    report(
      'analyze_ai_handoffs',
      'Report the full telephone conversation cohort for one assistant. Count confirmed transfer attempts, exact links, queue entries, answers and abandonments, and show each visited queue, wait in ms and answering agent. Offset paginates details only.',
      period({ assistantId: resourceId, offset }),
      async (a, ctx) => {
        const { result } = await aiData(a, ctx);
        return {
          assistantId: a.assistantId,
          from: a.from,
          to: a.to,
          ...result,
          unit: 'Distinct conversations per stage; a conversation may abandon a later queue after an earlier answer. Missing transfer telemetry is unknown.',
        };
      },
    );
  }
  report(
    'analyze_call_failures',
    'Aggregate failed voice sessions and failed legs by confirmed stage, SIP status, hangup cause, route, country and UTC hour. Optional E.164 number on either side.',
    period({ number: number.optional(), offset }),
    (a, ctx) => callIncidentReport(db, provider, a, ctx),
  );
  report(
    'analyze_routing_delays',
    'Calculate sample counts, median and p95 in milliseconds for assistant replies, transfer to queue, queue wait and accepted offer to agent answer. Select assistantId for all four stages, or omit it for Contact Center queue visits.',
    period({ assistantId: resourceId.optional() }),
    async (a, ctx) => {
      if (a.assistantId) {
        const { result } = await aiData(a, ctx);
        return {
          from: a.from,
          to: a.to,
          assistantId: a.assistantId,
          stages: result.stages,
          coverage: result.coverage,
        };
      }
      const {
        rows: [r],
      } = await db.query(
        `WITH visits AS (
      SELECT s.work_item_id,s.seq,s.started_at,s.ended_at,s.queue_id,s.outcome,lead(s.kind) OVER w AS following_kind,
       lead(s.queue_id) OVER w AS following_queue,lead(s.answered_at) OVER w AS answer,lead(s.agent_id) OVER w AS agent_id,s.kind
      FROM acd_segments s JOIN acd_work_items i ON s.work_item_id=i.id WHERE i.channel='voice' AND s.kind IN ('queue_wait','agent','park')
       AND EXISTS(SELECT 1 FROM acd_segments q WHERE q.work_item_id=i.id AND q.kind='queue_wait' AND q.started_at>=$1 AND q.started_at<$2)
      WINDOW w AS (PARTITION BY s.work_item_id ORDER BY s.seq)), durations AS (
      SELECT EXTRACT(EPOCH FROM (v.ended_at-v.started_at))*1000 AS wait,
        EXTRACT(EPOCH FROM (v.answer-o.created_at))*1000 AS offer FROM visits v LEFT JOIN LATERAL (
          SELECT created_at FROM acd_offers WHERE work_item_id=v.work_item_id AND agent_id=v.agent_id AND state='accepted'
           AND created_at>=v.started_at AND created_at<=v.answer ORDER BY created_at DESC LIMIT 1
        ) o ON v.following_kind='agent' AND v.following_queue IS NOT DISTINCT FROM v.queue_id AND v.outcome='answered'
        WHERE v.kind='queue_wait' AND v.started_at >= $1 AND v.started_at < $2)
      SELECT count(*)::int AS visits,count(*) FILTER (WHERE wait>=0)::int AS waits,count(offer)::int AS offers,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY wait) FILTER(WHERE wait>=0)::float8 AS w50,percentile_disc(0.95) WITHIN GROUP (ORDER BY wait) FILTER(WHERE wait>=0)::float8 AS w95,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY offer)::float8 AS o50,percentile_disc(0.95) WITHIN GROUP (ORDER BY offer)::float8 AS o95 FROM durations`,
        [a.from, a.to],
      );
      return {
        from: a.from,
        to: a.to,
        queueVisits: r.visits,
        stages: {
          queueWait: { samples: r.waits, p50Ms: r.w50, p95Ms: r.w95 },
          winningOfferToAnswer: { samples: r.offers, p50Ms: r.o50, p95Ms: r.o95 },
        },
        assistantStages: 'Select an assistant to include provider turns and transfer times.',
      };
    },
  );
  const channels = ['sms', 'whatsapp', 'email'].filter((ch) => authz.can(ch + '_admin:delivery.read'));
  if (channels.length)
    report(
      'analyze_delivery_discrepancies',
      'Reconcile outbound messages with Telnyx MDR or email recipient evidence. Identify missing or divergent receipts, failed recipients, callback lag and backlog. Offset paginates findings.',
      period({ channel: z.enum(channels), offset }),
      async (a, ctx) => {
        await full(a.channel + '_admin:delivery.read');
        const result = await deliveryIncidentReport(db, a, services, ctx);
        await full(a.channel + '_admin:delivery.read');
        return result;
      },
    );
  if ((authz.can(ai) && authz.can(insights)) || authz.can('numbers:read'))
    report(
      'analyze_change_impact',
      'Compare equal before/after windows around the latest verified promotion, canary or number routing change. Select assistantId or numberId, optional operationId. An explicit changedAt supports panel or external changes and is labeled as supplied. Reports denominators, version mix and latency shifts; correlation alone cannot establish cause.',
      z
        .strictObject({
          assistantId: resourceId.optional(),
          numberId: resourceId.optional(),
          operationId: z.uuid().optional(),
          changedAt: z.iso.datetime({ offset: true }).optional(),
          windowHours: z.int().min(1).max(168).default(24),
        })
        .refine((a) => Boolean(a.assistantId) !== Boolean(a.numberId) && !(a.changedAt && a.operationId)),
      async (a, ctx) => {
        const isAi = Boolean(a.assistantId),
          key = isAi ? ai : 'numbers:read',
          id = a.assistantId || a.numberId;
        await object(key, id);
        if (isAi) await full(insights);
        const target = (isAi ? 'assistant/' : 'phone-number/') + id;
        let change;
        if (a.changedAt) change = { at: a.changedAt, source: 'caller_supplied_time' };
        else {
          const {
            rows: [op],
          } = await db.query(
            `SELECT o.id,o.tool,o.dispatched_at,t.recorded_at AS verified_at,o.preview->'after' AS after
            FROM cc_mcp_operations o JOIN LATERAL(SELECT recorded_at FROM cc_mcp_operation_steps WHERE operation=o.id AND status='verified' ORDER BY recorded_at LIMIT 1)t ON true
            WHERE o.target=$1 AND o.tool=ANY($2) AND o.status='verified' AND ($3::uuid IS NULL OR o.id=$3)
            ORDER BY t.recorded_at DESC LIMIT 1`,
            [target, changeTypes, a.operationId || null],
          );
          if (!op) throw unavailable();
          change = {
            at: op.dispatched_at || op.verified_at,
            verifiedAt: op.verified_at,
            operationId: op.id,
            tool: op.tool,
            configuration: op.after,
            source: 'verified_contact_center_operation',
          };
        }
        const at = new Date(change.at).getTime(),
          span = Math.min(a.windowHours * 3600000, Date.now() - at);
        if (span <= 0) throw Error('The comparison requires observed time after the change.');
        const iso = (t) => new Date(t).toISOString();
        const phone = isAi ? null : (await provider('/phone_numbers/' + id)).data;
        if (!isAi && (phone?.id !== id || !number.safeParse(phone?.phone_number).success))
          throw unavailable();
        async function metrics(from, to) {
          if (!isAi) {
            const r = await callIncidentReport(db, provider, { from, to, number: phone.phone_number }, ctx);
            return {
              from,
              to,
              volume: r.observed,
              incidents: r.incidentSessions,
              rate: r.incidentRate,
              latency: r.setupLatency,
              evidence: r.evidence,
            };
          }
          const { cohort, result } = await aiData({ from, to, assistantId: id }, ctx);
          const errors = cohort.filter((c) => c.providerError).length;
          return {
            from,
            to,
            volume: cohort.length,
            providerErrors: errors,
            providerErrorRate: cohort.length ? errors / cohort.length : null,
            queueAbandonments: result.counts.abandonedInQueue,
            enteredQueue: result.counts.enteredQueue,
            queueAbandonmentRate: result.counts.enteredQueue
              ? result.counts.abandonedInQueue / result.counts.enteredQueue
              : null,
            latency: result.stages.assistantResponse,
            versions: Object.fromEntries(
              [...Map.groupBy(cohort, (c) => c.version || 'unknown')].map(([version, rows]) => [
                version,
                rows.length,
              ]),
            ),
          };
        }
        const before = await metrics(iso(at - span), iso(at)),
          after = await metrics(iso(at), iso(at + span));
        const rateBefore = isAi ? before.providerErrorRate : before.rate,
          rateAfter = isAi ? after.providerErrorRate : after.rate;
        await object(key, id);
        return {
          target,
          change,
          windowMs: span,
          before,
          after,
          incidentRateDifferencePercentagePoints:
            rateBefore == null || rateAfter == null ? null : 100 * (rateAfter - rateBefore),
          p95DifferenceMs:
            before.latency.p95Ms == null || after.latency.p95Ms == null
              ? null
              : after.latency.p95Ms - before.latency.p95Ms,
          interpretation: 'Observed association. Other changes and traffic mix can affect these periods.',
        };
      },
    );
  return tools;
}
