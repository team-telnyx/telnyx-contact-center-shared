import { queueWaitMetrics } from './service-metrics.mjs';
import {calculatedMetricsSchema, calculatedMetrics, formulaErrors, formulaMetricRefs} from './formulas.mjs';
import { z } from 'zod';
import { VISUALIZATIONS, visualizationReason } from './visualizations.mjs';
import { OPERATIONAL_DATASETS, OPERATIONAL_METRICS, operational } from './operational-catalog.mjs';
import { BUSINESS_DATASETS, business, businessDataset, businessGroups, businessMetrics } from './business-catalog.mjs';
export { VISUALIZATIONS } from './visualizations.mjs';

export const REPORT_NOTES = {
  basis: 'Elapsed calendar time, including offline time; not scheduled attendance or payroll.',
  unknown: 'Some elapsed time has no unambiguous status evidence. Unknown time is not counted as online or offline.',
  overlap: 'Overlapping evidence was reconciled once. Conflicting statuses are unknown.',
  teams: 'Team filters use current membership; they do not reconstruct historical team membership.',
  busy: 'Busy includes offered/ringing work. Wrapup is classified as after-call work even when its historical status type is break.',
};

export const METRICS = [
  { id: 'available', label: 'Available', description: 'Observed Available status time.' },
  { id: 'busy', label: 'Busy', description: 'Observed Busy status time, including offered/ringing work. Not summed interaction handling time.' },
  { id: 'wrapup', label: 'After-call work', description: 'Observed Wrapup status time, regardless of its historical status type.' },
  { id: 'break', label: 'Breaks', description: 'Break-type statuses excluding Wrapup and Offline.' },
  { id: 'other', label: 'Other online', description: 'Other observed online statuses, including Away and Agent Not Answering.' },
  { id: 'offline', label: 'Offline', description: 'Explicitly observed Offline time.' },
  { id: 'unknown', label: 'Unknown', description: 'Missing or conflicting status evidence within the elapsed reporting window.' },
];
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === v;
}, 'Invalid calendar date');
const ids = z.array(z.string().min(1).max(200)).max(2000).default([]);
const comparisonSchema = z.object({
  period: z.enum(['previous_period','custom']), fromDate: date.optional(), toDateExclusive: date.optional(),
}).strict();
const displaySchema=z.object({sortMetric:z.string().optional(),direction:z.enum(['asc','desc']).default('desc'),limit:z.number().int().min(1).max(50).default(50),other:z.boolean().default(false)}).strict().optional();
const agentSpecSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  title: z.string().trim().min(1).max(160),
  timezone: z.string().max(100).refine(v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; } }, 'Invalid timezone'),
  period: z.enum(['last_week', 'last_7_days', 'this_week', 'today', 'custom']).default('last_week'),
  fromDate: date.optional(), toDateExclusive: date.optional(),
  groupBy: z.enum(['agent', 'day', 'agent_day']).default('agent'),
  agentIds: ids, teamIds: ids,
  metrics: z.array(z.string()).min(1).max(12).default(['available', 'busy', 'wrapup', 'break', 'other']),
  calculatedMetrics:calculatedMetricsSchema,display:displaySchema,
  charts: z.array(z.enum(VISUALIZATIONS.map(v => v.id))).min(1).max(12).default(['stackedBar', 'donut', 'table']),
  comparison: comparisonSchema.optional(),
}).strict();
export const ACD_NOTES = {
  queue: 'Queue visits that started in the selected period. Transfers and repeated visits count separately; these are not unique interactions. Outcomes reflect evidence at the recorded execution time.',
  sla: 'SLA measurements that started in the selected period, using their recorded policy. Voice and video measure queue visits; messaging measures first human response per interaction. Outcomes reflect evidence at the recorded execution time.',
  denominator: 'SLA = met / (met + breached + unserved). Pending, excluded, disabled, not configured and unavailable measurements are outside the denominator. No evaluated measurements means no percentage.',
  scope: 'Only permitted queue/agent/channel evidence is included. A team or self-only grant can omit unassigned visits and measurements; this is not necessarily a whole-queue result.',
  history: 'These sources do not establish complete historical coverage. Missing records are not reconstructed as zero activity or successful SLA.',
  missing: 'Unrecognized or incomplete SLA policies are shown as unavailable, not as successful measurements.',
};
export const ACD_METRICS = {
  queue_traffic: [
    { id: 'answered', label: 'Answered visits', description: 'Queue visits with a recorded answered outcome.' },
    { id: 'abandoned', label: 'Abandoned visits', description: 'Queue visits with a recorded abandoned outcome.' },
    { id: 'pending', label: 'Open visits', description: 'Queue visits without a recorded end at execution time.' },
    { id: 'other', label: 'Other closed visits', description: 'Closed queue visits with another or missing outcome.' },
    ...queueWaitMetrics,
  ],
  sla: [
    { id: 'met', label: 'SLA met', description: 'Service evidence at or before the recorded deadline.' },
    { id: 'breached', label: 'SLA breached', description: 'Service after the deadline, or an unserved measurement that reached its deadline.' },
    { id: 'unserved', label: 'Unserved before deadline', description: 'Measurement ended before its deadline without service evidence.' },
    { id: 'pending', label: 'SLA pending', description: 'Open measurement before its deadline.' },
    { id: 'excluded', label: 'SLA excluded', description: 'Measurement explicitly excluded by the recorded policy.' },
    { id: 'disabled', label: 'SLA disabled', description: 'SLA was disabled when the measurement started.' },
    { id: 'not_configured', label: 'SLA not configured', description: 'No SLA policy was configured when the measurement started.' },
    { id: 'unavailable', label: 'SLA unavailable', description: 'Missing, invalid or unsupported recorded policy evidence.' },
  ],
};
export const DATASETS = [
  { id: 'agent_time', label: 'Agent status time', description: REPORT_NOTES.basis },
  { id: 'queue_traffic', label: 'Queue traffic', description: ACD_NOTES.queue },
  { id: 'sla', label: 'Queue SLA', description: ACD_NOTES.sla },
  ...OPERATIONAL_DATASETS, ...BUSINESS_DATASETS,
];
export const ACD_VISUALIZATIONS = VISUALIZATIONS;
export const REPORT_CHANNELS = ['voice', 'chat', 'email', 'whatsapp', 'sms', 'video'];
export const datasetId = spec => spec.dataset || 'agent_time';
export const baseMetricsFor = spec => (business(spec) ? businessMetrics(spec) : OPERATIONAL_METRICS[datasetId(spec)] || ACD_METRICS[datasetId(spec)] || METRICS).map(m=>({...m,unit:m.unit||(datasetId(spec)==='agent_time'?'seconds':'count')}));
export const metricsFor = spec => [...baseMetricsFor(spec),...calculatedMetrics(spec)];
export const visualizationsFor = spec => datasetId(spec) === 'agent_time' ? VISUALIZATIONS : ACD_VISUALIZATIONS;
export const groupsFor = spec => business(spec) ? businessGroups(spec) : datasetId(spec) === 'agent_time'
  ? [['agent','Agent'],['day','Day'],['agent_day','Agent and day']]
  : operational(spec) ? [...(spec.dataset!=='interaction_outcomes'?[['agent','Agent'],['agent_day','Agent and day'],['queue','Queue'],['queue_day','Queue and day'],['queue_agent','Queue and agent'],['queue_agent_channel','Queue, agent and channel']]:[]),['channel','Channel'],['day','Day'],['channel_day','Channel and day'],['direction','Direction']]
  : [['queue','Queue'],['channel','Channel'],['day','Day'],['queue_day','Queue and day'],['channel_day','Channel and day']];
const acdSpecSchema = z.object({
  schemaVersion: z.literal(2), dataset: z.enum(['queue_traffic','sla']),
  title: agentSpecSchema.shape.title, timezone: agentSpecSchema.shape.timezone,
  period: agentSpecSchema.shape.period, fromDate: date.optional(), toDateExclusive: date.optional(),
  groupBy: z.enum(['queue','channel','day','queue_day','channel_day']).default('queue'),
  agentIds: z.array(z.string()).max(0).default([]), teamIds: z.array(z.string()).max(0).default([]),
  queueIds: ids, channels: z.array(z.enum(REPORT_CHANNELS)).max(REPORT_CHANNELS.length).default([]),
  metrics: z.array(z.string()).min(1).max(20), charts: agentSpecSchema.shape.charts,calculatedMetrics:calculatedMetricsSchema,display:displaySchema,
  comparison: comparisonSchema.optional(),
}).strict();
const operationalSpecSchema = acdSpecSchema.extend({
  schemaVersion:z.literal(3),dataset:z.enum(OPERATIONAL_DATASETS.map(d=>d.id)),
  groupBy:z.enum(['agent','agent_day','queue','queue_day','queue_agent','queue_agent_channel','channel','channel_day','day','direction']).default('channel'),
  agentIds:ids,teamIds:ids,directions:z.array(z.enum(['inbound','outbound','internal'])).max(3).default([]),
}).strict();
const businessSpecSchema = z.object({
  schemaVersion:z.literal(4),dataset:z.enum(BUSINESS_DATASETS.map(d=>d.id)),
  title:agentSpecSchema.shape.title,timezone:agentSpecSchema.shape.timezone,period:agentSpecSchema.shape.period,
  fromDate:date.optional(),toDateExclusive:date.optional(),comparison:comparisonSchema.optional(),
  calculatedMetrics:calculatedMetricsSchema,display:displaySchema,groupBy:z.string(),metrics:z.array(z.string()).min(1).max(20),charts:agentSpecSchema.shape.charts,
  ...Object.fromEntries([...new Set(BUSINESS_DATASETS.flatMap(d=>d.filters)), 'agentIds','teamIds'].map(key=>[key,ids])),
}).strict();
export const specSchema = z.union([agentSpecSchema, acdSpecSchema, operationalSpecSchema, businessSpecSchema]).superRefine((s, ctx) => {
  if(s.display?.sortMetric&&!metricsFor(s).some(m=>m.id===s.display.sortMetric))ctx.addIssue({code:'custom',message:'Choose a registered measure for ranking.'});
  if(s.display?.other&&s.dataset==='agent_handling'&&[...s.metrics,...formulaMetricRefs(s)].some(id=>/P(?:50|90|95)$/.test(id)))ctx.addIssue({code:'custom',message:'Other groups is unavailable for exact source percentiles. Use the full data table.'});
  if(s.display?.other&&(s.comparison||s.display.limit>=50))ctx.addIssue({code:'custom',message:'Other groups requires fewer than 50 chart groups and no period comparison.'});
  for(const message of formulaErrors(s,baseMetricsFor(s)))ctx.addIssue({code:'custom',message});
  if(business(s))for(const [key,value] of Object.entries(s))if(Array.isArray(value)&&key.endsWith('Ids')&&!businessDataset(s).filters.includes(key)&&value.length)ctx.addIssue({code:'custom',message:'This filter is unavailable for this dataset.'});
  if(business(s))for(const key of ['channels','activities','evaluatorTypes','dialStates','messageStates','statuses','senderRoles','taskTypes','priorities'])if(s[key]?.length&&!businessDataset(s).filters.includes(key))ctx.addIssue({code:'custom',message:'This filter is unavailable for this dataset.'});
  if(!groupsFor(s).some(([id])=>id===s.groupBy))ctx.addIssue({code:'custom',message:'Choose a grouping supported by this dataset.'});
  if(s.dataset==='interaction_outcomes'&&(s.agentIds.length||s.teamIds.length||s.queueIds.length))ctx.addIssue({code:'custom',message:'Unique interaction reports support channel and direction filters. Agent and queue attribution belongs to segment reports.'});
  if (s.period === 'custom' && (!s.fromDate || !s.toDateExclusive || s.fromDate >= s.toDateExclusive))
    ctx.addIssue({ code: 'custom', message: 'Choose a start date and a later exclusive end date.' });
  if (s.fromDate && s.toDateExclusive && Date.parse(s.toDateExclusive) - Date.parse(s.fromDate) > 366 * 86400000)
    ctx.addIssue({ code: 'custom', message: 'Choose a range up to 366 days.' });
  if (new Set(s.metrics).size !== s.metrics.length || new Set(s.charts).size !== s.charts.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate metrics or charts are not allowed.' });
  if (s.metrics.some(id => !metricsFor(s).some(m => m.id === id)))
    ctx.addIssue({ code: 'custom', message: 'Choose measures from the selected dataset.' });
  for(const id of s.charts){const reason=visualizationReason(s,id);if(reason)ctx.addIssue({code:'custom',message:reason});}
  if (s.comparison) {
    if (['today','this_week'].includes(s.period)) ctx.addIssue({ code: 'custom', message: 'Comparison requires completed periods. Choose a completed week or custom range.' });
    if (s.comparison.period === 'custom' && (!s.comparison.fromDate || !s.comparison.toDateExclusive || s.comparison.fromDate >= s.comparison.toDateExclusive))
      ctx.addIssue({ code: 'custom', message: 'Choose valid comparison dates with an exclusive end date.' });
    if (s.comparison.period === 'previous_period' && (s.comparison.fromDate || s.comparison.toDateExclusive))
      ctx.addIssue({ code: 'custom', message: 'Previous-period comparison resolves its dates automatically.' });
  }
});
export const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export function parseSpec(value) {
  for(const metric of Array.isArray(value?.calculatedMetrics)?value.calculatedMetrics:[]){const pending=[[metric?.expression,0]];let count=0;while(pending.length){const [node,depth]=pending.pop();if(++count>32||depth>8)throw fail('A formula may contain at most 32 nodes and eight nested operations.');if(node&&typeof node==='object'&&'op'in node)pending.push([node.left,depth+1],[node.right,depth+1]);}}
  const parsed = specSchema.safeParse(value);
  if (!parsed.success) throw fail(parsed.error.issues.map(i => i.message).join(' '));
  return parsed.data;
}
export const defaultSpec = (timezone = 'UTC') => parseSpec({ title: 'Agent time last week', timezone });
export function defaultDatasetSpec(dataset, timezone = 'UTC') {
  if (dataset === 'agent_time') return defaultSpec(timezone);
  if(business({dataset})){const d=businessDataset(dataset);return parseSpec({schemaVersion:4,dataset,title:d.label,timezone,groupBy:d.defaultGroup,metrics:d.defaultMetrics,charts:d.composition?['stackedBar','donut','table']:['bar','table']});}
  if(operational({dataset}))return parseSpec({schemaVersion:3,dataset,timezone,title:OPERATIONAL_DATASETS.find(d=>d.id===dataset).label,
    groupBy:dataset==='interaction_outcomes'?'channel':'agent',metrics:OPERATIONAL_METRICS[dataset].filter(m=>!m.aggregation).map(m=>m.id),charts:dataset==='agent_handling'?['bar','line','table']:['stackedBar','donut','table']});
  return parseSpec({ schemaVersion: 2, dataset, timezone, title: dataset === 'sla' ? 'Queue SLA last week' : 'Queue traffic last week',
    metrics: ACD_METRICS[dataset]?.filter(m=>!m.aggregation).map(m => m.id), charts: ['stackedBar','donut','table'] });
}
export function statusCategory(status, type) {
  const s = String(status).toLowerCase();
  if (s === 'offline') return 'offline';
  if (s === 'wrapup') return 'wrapup';
  if (s === 'available') return 'available';
  if (s === 'busy') return 'busy';
  return type === 'break' ? 'break' : 'other';
}

// Sweep all boundaries. Duplicate evidence is counted once; conflicting evidence
// stays unknown. No status wins an overlap merely because it was inserted later.
export function agentTimeline(intervals, from, to) {
  const events = new Map([[from, []], [to, []]]);
  intervals.forEach((r, id) => {
    const start = Math.max(from, +new Date(r.started_at)), end = Math.min(to, +new Date(r.ended_at));
    if (!(end > start)) return;
    const value = { id, key: `${r.status}\0${r.status_type}`, category: statusCategory(r.status, r.status_type) };
    for (const [at, add] of [[start, true], [end, false]]) {
      if (!events.has(at)) events.set(at, []);
      events.get(at).push({ ...value, add });
    }
  });
  const active = new Map(), spans = [], points = [...events.keys()].sort((a, b) => a - b);
  for (let i = 0; i < points.length - 1; i++) {
    const at = points[i];
    for (const event of events.get(at)) { if (event.add) active.set(event.id, event); else active.delete(event.id); }
    const conflict = new Set([...active.values()].map(v => v.key)).size > 1;
    spans.push({ from: at, to: points[i + 1], category: !active.size || conflict ? 'unknown' : active.values().next().value.category,
      conflict, overlap: active.size > 1 });
  }
  return spans;
}
const emptyMetrics = () => Object.fromEntries(METRICS.map(m => [m.id, 0]));
export function aggregateTime(agents, intervals, days, spec) {
  const rows = new Map(), byAgent = new Map();
  for (const r of intervals) { if (!byAgent.has(r.user_id)) byAgent.set(r.user_id, []); byAgent.get(r.user_id).push(r); }
  let overlapSeconds = 0, conflictSeconds = 0;
  for (const agent of agents) {
    const spans = agentTimeline(byAgent.get(agent.id) || [], +new Date(days[0].from), +new Date(days.at(-1).to));
    let cursor = 0;
    for (const day of days) {
      const from = +new Date(day.from), to = +new Date(day.to);
      const key = spec.groupBy === 'day' ? day.date : spec.groupBy === 'agent' ? agent.id : `${agent.id}|${day.date}`;
      if (!rows.has(key)) rows.set(key, { key, agentId: spec.groupBy === 'day' ? null : agent.id,
        agent: spec.groupBy === 'day' ? null : agent.name, date: spec.groupBy === 'agent' ? null : day.date, ...emptyMetrics(), elapsedSeconds: 0 });
      const row = rows.get(key);
      row.elapsedSeconds += (to - from) / 1000;
      while (cursor < spans.length && spans[cursor].to <= from) cursor++;
      for (let j = cursor; j < spans.length && spans[j].from < to; j++) {
        const span = spans[j], seconds = Math.max(0, Math.min(to, span.to) - Math.max(from, span.from)) / 1000;
        row[span.category] += seconds;
        if (span.overlap) overlapSeconds += seconds;
        if (span.conflict) conflictSeconds += seconds;
      }
    }
  }
  const finish = r => ({ ...r, loggedInSeconds: r.available + r.busy + r.wrapup + r.break + r.other,
    observedSeconds: r.elapsedSeconds - r.unknown, coveragePct: r.elapsedSeconds ? 100 * (r.elapsedSeconds - r.unknown) / r.elapsedSeconds : null });
  const items = [...rows.values()].map(finish).sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.agent || '').localeCompare(b.agent || '') || a.key.localeCompare(b.key));
  const totals = finish(items.reduce((sum, r) => { for (const m of METRICS) sum[m.id] += r[m.id]; sum.elapsedSeconds += r.elapsedSeconds; return sum; }, { ...emptyMetrics(), elapsedSeconds: 0 }));
  return { rows: items, totals, agentCount: agents.length, overlapSeconds, conflictSeconds };
}
