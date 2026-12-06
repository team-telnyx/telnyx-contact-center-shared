import { quantile, queueWaitMetrics } from './service-metrics.mjs';
import { formulaMetricRefs } from './formulas.mjs';
import { interactionScopeSql, interactionInScope } from '../authz/scope.mjs';
import { evaluateSla } from '../acd/sla.mjs';
import { resolveWindow, withReportingSnapshot } from './data.mjs';
import { ACD_NOTES, REPORT_CHANNELS, metricsFor, parseSpec, fail } from './spec.mjs';

// Permission intersections remain intersections, including correlated role
// clauses. Never flatten queue/channel grants into an agent ID allow-list.
export const reportingScopes = scope => scope.reportingScopes || [scope];
export const subjectInScope = (scope, subject) => reportingScopes(scope).every(s => interactionInScope(s, subject));
function sourceSql(dataset) {
  if (dataset === 'sla') return `SELECT m.id,m.queue_id,m.channel,m.service_agent_id agent_id,m.started_at,m.deadline_at,m.served_at,
    COALESCE(s.ended_at,w.terminal_at) ended_at,m.policy,m.excluded_reason,NULL::text outcome
    FROM acd_sla_measurements m JOIN acd_work_items w ON w.id=m.work_item_id LEFT JOIN acd_segments s ON s.id=m.segment_id`;
  return `SELECT s.id,s.queue_id,w.channel,CASE WHEN next.kind='agent' AND next.queue_id IS NOT DISTINCT FROM s.queue_id THEN next.agent_id END agent_id,
    s.started_at,NULL::timestamptz deadline_at,NULL::timestamptz served_at,COALESCE(s.ended_at,w.terminal_at) ended_at,
    NULL::jsonb policy,NULL::text excluded_reason,s.outcome
    FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id
    LEFT JOIN LATERAL (SELECT a.kind,a.queue_id,a.agent_id FROM acd_segments a WHERE a.work_item_id=s.work_item_id AND a.seq>s.seq
      AND a.kind IN ('agent','queue_wait') ORDER BY a.seq LIMIT 1) next ON true WHERE s.kind='queue_wait'`;
}
function scopeWhere(scope, params) {
  const where = [`f.channel=ANY($${params.push(REPORT_CHANNELS)}::text[])`];
  for (const s of reportingScopes(scope)) {
    const grants=(s.clauses || [s]).filter(g => g.campaignIds == null);
    const conditions=grants.map(g => '('+(interactionScopeSql(g,{queue:'f.queue_id',agent:'f.agent_id',channel:'f.channel'},params).join(' AND ') || 'TRUE')+')');
    where.push(conditions.length ? '('+conditions.join(' OR ')+')' : 'FALSE');
  }
  return where;
}
export async function readAcdCatalog(db, scope) {
  const params = [], where = scopeWhere(scope, params);
  const rows = (await db.query(`WITH f AS (${sourceSql('queue_traffic')} UNION ALL ${sourceSql('sla')})
    SELECT f.queue_id id,COALESCE(q.name,f.queue_id,'Unassigned') name,f.channel,min(f.started_at) first,max(f.started_at) last
    FROM f LEFT JOIN cc_queues q ON q.id=f.queue_id WHERE ${where.join(' AND ')} GROUP BY f.queue_id,q.name,f.channel ORDER BY name,f.channel LIMIT 2001`, params)).rows;
  if (rows.length > 2000) throw fail('Narrow reporting permissions to fewer queues before using this catalog.', 422);
  return { queues: [...new Map(rows.filter(r => r.id).map(r => [r.id, { id: r.id, name: r.name }])).values()],
    channels: [...new Set(rows.map(r => r.channel))],
    first: rows.reduce((min,r) => !min || r.first < min ? r.first : min, null),
    last: rows.reduce((max,r) => !max || r.last > max ? r.last : max, null) };
}
export async function validateAcdSelection(db, scope, spec) {
  const catalog = await readAcdCatalog(db, scope);
  if (spec.queueIds.some(id => !catalog.queues.some(q => q.id === id))) throw fail('One or more selected queues are unavailable in this scope.', 403);
  if (spec.channels.some(id => !catalog.channels.includes(id))) throw fail('One or more selected channels have no permitted reporting evidence.', 403);
  return catalog;
}
const timestamp = value => value == null ? NaN : +new Date(value);
function slaState(record, asOf) {
  const policy = record.policy;
  if (record.excluded_reason) return 'excluded';
  if (!policy || !['configured','disabled','not_configured','unavailable'].includes(policy.status)) return 'unavailable';
  if (policy.status === 'configured' && (!Number.isFinite(timestamp(record.deadline_at)) ||
      timestamp(record.deadline_at) < timestamp(record.started_at) || !Number.isFinite(policy.thresholdSeconds) || policy.thresholdSeconds <= 0)) return 'unavailable';
  return evaluateSla({ ...record, served_at: timestamp(record.served_at) <= asOf ? record.served_at : null,
    ended_at: timestamp(record.ended_at) <= asOf ? record.ended_at : null }, asOf).state;
}
export function aggregateAcd(records, spec, asOf) {
  const metrics = metricsFor(spec), groups = new Map(), subjects = new Map();
  const empty = () => ({ ...Object.fromEntries(metrics.map(m => [m.id,0])), total: 0, closedVisits: 0, waitSeconds: 0 });
  const refs=formulaMetricRefs(spec);
  const measureWait=spec.dataset==='queue_traffic' && queueWaitMetrics.some(m=>spec.metrics.includes(m.id)||refs.has(m.id));
  const waits=new Map();
  const allWaits=[];
  for (const record of records) {
    const date = spec.groupBy.includes('day') ? record.local_date : null;
    const queueId = spec.groupBy.includes('queue') ? record.queue_id : null;
    const queue = spec.groupBy.includes('queue') ? record.queue_name || record.queue_id || 'Unassigned' : null;
    const channel = spec.groupBy.includes('channel') ? record.channel : null;
    const key = JSON.stringify([date,queueId,channel]);
    if (!groups.has(key)) groups.set(key, { key,date,queueId,queue,channel,...empty() });
    const row = groups.get(key);
    const ended = timestamp(record.ended_at), closed = Number.isFinite(ended) && ended <= asOf;
    const state = spec.dataset === 'sla' ? slaState(record, asOf) : !closed ? 'pending' : ['answered','abandoned'].includes(record.outcome) ? record.outcome : 'other';
    row[state]++; row.total++;
    if (spec.dataset === 'queue_traffic' && closed) { row.closedVisits++; row.waitSeconds += Math.max(0, ended - timestamp(record.started_at)) / 1000; }
    if (measureWait && closed && ended>=timestamp(record.started_at)) {
      const elapsed=(ended-timestamp(record.started_at))/1000;
      if (!waits.has(key)) waits.set(key,[]);
      waits.get(key).push(elapsed);
      allWaits.push(elapsed);
    }
    const subject = { queueIds: record.queue_id ? [record.queue_id] : [], agentIds: record.agent_id ? [record.agent_id] : [], channel: record.channel };
    subjects.set(JSON.stringify(subject), subject);
  }
  function waitDistribution(r) {
    const samples=r.key ? waits.get(r.key) || [] : allWaits;
    samples.sort((a,b)=>a-b);
    return Object.fromEntries(queueWaitMetrics.map(m=>[m.id,measureWait?quantile(samples,m.quantile):null]));
  }
  const finish = r => spec.dataset === 'sla' ? { ...r, evaluated: r.met + r.breached + r.unserved,
    slaPct: r.met + r.breached + r.unserved ? 100 * r.met / (r.met + r.breached + r.unserved) : null }
    : { ...r,...waitDistribution(r), averageWaitSeconds: r.closedVisits ? r.waitSeconds / r.closedVisits : null };
  const rows = [...groups.values()].sort((a,b) => (a.date || '').localeCompare(b.date || '') || (a.queue || '').localeCompare(b.queue || '') || (a.channel || '').localeCompare(b.channel || '') || a.key.localeCompare(b.key));
  const totals = rows.reduce((total,row) => { for (const key of Object.keys(total)) total[key] += row[key]; return total; }, empty());
  return { rows: rows.map(finish), totals: finish(totals), sourceSubjects: [...subjects.values()] };
}
export async function readAcd(db, spec, scope, now, {background=false} = {}) {
    const recordLimit=background ? 1000000 : 200000,groupLimit=background ? 50000 : 10000;
  if (spec.schemaVersion !== 2) throw fail('Choose an ACD dataset.');
    const window = await resolveWindow(db, spec, now);
    await validateAcdSelection(db, scope, spec);
    const params = [window.from,window.to,spec.timezone], where = scopeWhere(scope, params);
    where.push('f.started_at >= $1::timestamptz','f.started_at < $2::timestamptz');
    if (spec.queueIds.length) where.push(`f.queue_id=ANY($${params.push(spec.queueIds)}::text[])`);
    if (spec.channels.length) where.push(`f.channel=ANY($${params.push(spec.channels)}::text[])`);
    const records = (await db.query(`WITH f AS (${sourceSql(spec.dataset)}) SELECT f.*,q.name queue_name,
      (f.started_at AT TIME ZONE $3)::date::text local_date FROM f LEFT JOIN cc_queues q ON q.id=f.queue_id
      WHERE ${where.join(' AND ')} ORDER BY f.started_at,f.id LIMIT $${params.push(recordLimit+1)}`,params)).rows;
    if (records.length > recordLimit) throw fail('Too many ACD records. Narrow the period, queues or channels.', 422);
    const result = aggregateAcd(records, spec, +now);
    if (result.rows.length > groupLimit) throw fail(background ? 'This report exceeds 50,000 groups. Narrow the selection.' : 'This report exceeds 10,000 groups. Narrow the selection.', 422);
    return { schemaVersion: 2,metricVersion: spec.dataset === 'sla' ? 'recorded-sla-v1' : 'queue-visits-v1',spec,window,...result,
      coverage: { records: records.length, basis: spec.dataset === 'sla' ? ACD_NOTES.sla : ACD_NOTES.queue },
      warnings: [...(spec.dataset === 'sla' ? [ACD_NOTES.denominator,...(result.totals.unavailable ? [ACD_NOTES.missing] : [])] : []), ACD_NOTES.scope,ACD_NOTES.history] };
}
export async function executeAcd(pool, input, scope, now = new Date()) {
  return withReportingSnapshot(pool, db => readAcd(db, parseSpec(input), scope, now));
}
