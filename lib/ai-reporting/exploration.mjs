import { groupsFor, parseSpec, metricsFor, fail } from './spec.mjs';
import { BUSINESS_DIMENSIONS } from './business-catalog.mjs';

export const groupLabel=row=>row.dimensions?Object.values(row.dimensions).map(v=>v.label).join(' · '):[row.agent,row.queue,row.channel,row.direction].filter(Boolean).join(' · ');

// A drill-down creates a new, freshly authorized run; it never mutates the
// original snapshot or pretends to reconstruct source facts that were not saved.
export function drillSpec(result,rowKey,groupBy) {
  const row=result.rows.find(r=>r.key===rowKey);
  if(!row||!groupsFor(result.spec).some(([id])=>id===groupBy))throw fail('Choose a report group and supported breakdown.');
  const next={...result.spec,groupBy,comparison:undefined};
  if(row.dimensions)for(const [key,value]of Object.entries(row.dimensions))next[BUSINESS_DIMENSIONS[key].filter]=[value.id];
  else for(const [field,value]of [['agentIds',row.agentId],['queueIds',row.queueId],['channels',row.channel],['directions',row.direction]])if(value)next[field]=[value];
  if(row.date){next.period='custom';next.fromDate=row.date;next.toDateExclusive=new Date(Date.parse(row.date+'T00:00:00Z')+86400000).toISOString().slice(0,10);}
  // Table remains valid across every possible grouping and unit combination.
  next.charts=['bar','table'];
  try{return parseSpec(next);}catch{return parseSpec({...next,charts:['table']});}
}

export function pivotData(result) {
  if(!result.spec.groupBy.endsWith('_day')||result.comparison)throw fail('Pivot tables require a group-and-day breakdown without comparison.');
  const dates=[...new Set(result.rows.map(r=>r.date))].sort(),metrics=metricsFor(result.spec).filter(m=>result.spec.metrics.includes(m.id)),groups=new Map();
  if(dates.length*metrics.length>500)throw fail('Pivot table exceeds 500 value columns. Select fewer measures or a shorter period.',422);
  for(const row of result.rows){
    const key=row.dimensions?JSON.stringify(Object.entries(row.dimensions).map(([k,v])=>[k,v.id])):JSON.stringify([row.agentId,row.queueId,row.channel,row.direction]);
    if(!groups.has(key))groups.set(key,{label:groupLabel(row),days:new Map()});
    groups.get(key).days.set(row.date,row);
  }
  return {headers:['Group',...dates.flatMap(date=>metrics.map(m=>date+' · '+m.label+(m.unit==='seconds'?' (seconds)':'')))],
    rows:[...groups.values()].map(group=>[group.label,...dates.flatMap(date=>metrics.map(m=>group.days.get(date)?.[m.id]??null))])};
}
