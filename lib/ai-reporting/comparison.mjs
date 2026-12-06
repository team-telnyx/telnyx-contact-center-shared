import { business } from './business-catalog.mjs';
// Browser-safe comparison semantics shared by tables, charts and exports.
import { datasetId, metricsFor, parseSpec, fail } from './spec.mjs';
import { operational, operationalDerived } from './operational-catalog.mjs';
import { formulaMetricRefs } from './formulas.mjs';
const day = 86400000;
const ordinal = date => Date.parse(date + 'T00:00:00Z') / day;
const shift = (date, days) => new Date((ordinal(date) + days) * day).toISOString().slice(0,10);
export const COMPARISON_NOTES = {
  alignment: 'Periods contain the same number of complete local calendar days. Daily groups align by position in the period; elapsed hours can differ at daylight-saving changes. Values are not normalized.',
  gaps: 'Missing groups and incomplete agent status coverage have no calculated change. A zero baseline has no percentage change. Rate differences are percentage points.',
  snapshot: 'Both periods use one database snapshot and execution timestamp. ACD outcomes are evaluated at execution time, not reconstructed at each period end.',
};
export const COMPARISON_HEADERS = ['Group','Current date','Baseline date','Measure','Unit','Current','Baseline','Change','Change (%)','Evidence'];
export const COMPARISON_STATUS_LABELS = { missing:'Missing group',incomplete:'Incomplete history',unavailable:'Unavailable measure',compared:'Compared' };
export const COMPARISON_UNIT_LABELS = { seconds:'Seconds',count:'Count',percent:'Percent' };
export function comparisonSpec(spec, window) {
  if (!spec.comparison) return null;
  if (window.to !== window.requestedTo) throw fail('Comparison requires completed periods. Choose a completed week or custom range.');
  const days = ordinal(window.toDateExclusive) - ordinal(window.fromDate);
  const fromDate = spec.comparison.period === 'previous_period' ? shift(window.fromDate,-days) : spec.comparison.fromDate;
  const toDateExclusive = spec.comparison.period === 'previous_period' ? window.fromDate : spec.comparison.toDateExclusive;
  if (ordinal(toDateExclusive) - ordinal(fromDate) !== days || toDateExclusive > window.fromDate)
    throw fail('Comparison must have the same number of calendar days and end before the main period starts.');
  const { comparison: _comparison, ...base } = spec;
  return parseSpec({ ...base,period:'custom',fromDate,toDateExclusive });
}
export function comparisonMetrics(spec) {
  const time = datasetId(spec) === 'agent_time';
  const selected = metricsFor(spec).filter(m => spec.metrics.includes(m.id)).map(m => ({ ...m,unit:m.unit || (time ? 'seconds' : 'count') }));
  const derived = business(spec)?[{id:'total',label:'Source records',unit:'count'}]:operational(spec)?operationalDerived(spec):time ? [
    { id:'loggedInSeconds',label:'Logged in',unit:'seconds' },{ id:'unknown',label:'Unknown time',unit:'seconds' },{ id:'coveragePct',label:'Coverage',unit:'percent' },
  ] : [{ id:'total',label:'Total records',unit:'count' },...(spec.dataset === 'sla' ? [
    { id:'evaluated',label:'Evaluated measurements',unit:'count' },{ id:'slaPct',label:'SLA (%)',unit:'percent' },
  ] : [{ id:'closedVisits',label:'Closed visits',unit:'count' },{ id:'waitSeconds',label:'Total wait',unit:'seconds' },{ id:'averageWaitSeconds',label:'Average wait',unit:'seconds' }])];
  return [...selected,...derived.filter(m => !selected.some(s => s.id === m.id))];
}
function changes(current, baseline, metrics, spec) {
  const definitions = new Map(metricsFor(spec).map(m => [m.id,m]));
  return Object.fromEntries(metrics.map(m => {
    const value = current?.[m.id] ?? null, previous = baseline?.[m.id] ?? null;
    const sources = m.expression ? [...formulaMetricRefs({calculatedMetrics:[m]})].map(id=>definitions.get(id)).filter(metric=>metric?.unit==='seconds') : m.unit==='seconds' ? [m] : [];
    const partial = (datasetId(spec) === 'agent_time' && !['unknown','coveragePct'].includes(m.id) && (current?.coveragePct !== 100 || baseline?.coveragePct !== 100))
      || (spec.dataset==='agent_handling'&&sources.some(metric=>{const measurement=(metric.source || metric.id.replace(/Average$/,''))+'Count';return current?.[measurement]!==current?.total||baseline?.[measurement]!==baseline?.total;}));
    const valid = Number.isFinite(value) && Number.isFinite(previous) && !partial;
    return [m.id,{ current:value,baseline:previous,delta:valid ? value-previous : null,
      changePct:valid && previous !== 0 && m.unit !== 'percent' ? 100*(value-previous)/previous : null,
      status:!current || !baseline ? 'missing' : partial ? 'incomplete' : !valid ? 'unavailable' : 'compared' }];
  }));
}
export function compareResults(current, baseline, {background=false} = {}) {
  const metrics = comparisonMetrics(current.spec), byKey = new Map();
  for (const [side,result] of [['current',current],['baseline',baseline]]) for (const row of result.rows) {
    const offset = row.date ? ordinal(row.date)-ordinal(result.window.fromDate) : null;
    const key = row.dimensions ? JSON.stringify([Object.entries(row.dimensions).map(([d,v])=>[d,v.id]),offset]) : JSON.stringify([row.agentId ?? null,row.queueId ?? null,row.channel ?? null,row.direction ?? null,offset]);
    if (!byKey.has(key)) byKey.set(key,{ key,dimensions:row.dimensions,agent:row.agent || null,queue:row.queue || null,channel:row.channel || null,direction:row.direction || null,
      date:offset == null ? null : shift(current.window.fromDate,offset),baselineDate:offset == null ? null : shift(baseline.window.fromDate,offset),current:null,baseline:null });
    byKey.get(key)[side] = row;
  }
  if (byKey.size > (background ? 50000 : 10000)) throw fail(background ? 'Comparison exceeds 50,000 aligned groups. Narrow the report.' : 'Comparison exceeds 10,000 aligned groups. Narrow the report.',422);
  const rows = [...byKey.values()].sort((a,b) => (a.date || '').localeCompare(b.date || '') || (a.agent || a.queue || a.channel || '').localeCompare(b.agent || b.queue || b.channel || '') || a.key.localeCompare(b.key));
  for (const row of rows) row.changes = changes(row.current,row.baseline,metrics,current.spec);
  return { mode:current.spec.comparison.period,baseline,metrics,rows,
    totals:changes(current.rows.length ? current.totals : null,baseline.rows.length ? baseline.totals : null,metrics,current.spec),notes:Object.values(COMPARISON_NOTES) };
}
export function comparisonData(result, widget = 'all') {
  const comparison = result.comparison;
  const metrics = ['donut','pie','rose'].includes(widget) ? comparison.metrics.filter(m => result.spec.metrics.includes(m.id)) : comparison.metrics;
  const groups = ['donut','pie','rose'].includes(widget) ? [{ agent:'All groups',changes:comparison.totals }] : comparison.rows;
  return { headers:COMPARISON_HEADERS,
    rows:groups.flatMap(r => metrics.map(m => { const v=r.changes[m.id];return [(r.dimensions?Object.values(r.dimensions).map(v=>v.label).join(' · '):[r.agent,r.queue,r.channel,r.direction].filter(Boolean).join(' · ')) || 'All groups',r.date || '',r.baselineDate || '',m.label,
      m.unit,v.current,v.baseline,v.delta,v.changePct,v.status]; })) };
}
