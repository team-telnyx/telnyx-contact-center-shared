import { quantile } from './service-metrics.mjs';
import {formulaMetricRefs} from './formulas.mjs';
import { interactionScopeSql } from '../authz/scope.mjs';
import { reportingScopes } from './acd-data.mjs';
import { resolveWindow } from './data.mjs';
import { OPERATIONAL_DATASETS, OPERATIONAL_METRICS, OPERATIONAL_NOTES, HANDLING_MEASURES } from './operational-catalog.mjs';
import { REPORT_CHANNELS, fail } from './spec.mjs';

export function operationalSource(dataset,evidence=false) {
  if(dataset==='interaction_outcomes')return `SELECT w.id,w.id work_item_id,w.queue_id,NULL::text agent_id,w.channel,w.direction,w.created_at cohort_at,w.created_at started_at,w.terminal_at ended_at,w.state
    ${evidence?`,ARRAY(SELECT DISTINCT s.queue_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.queue_id IS NOT NULL) segment_queues,
      ARRAY(SELECT DISTINCT s.agent_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.agent_id IS NOT NULL) segment_agents`:''} FROM acd_work_items w`;
  if(dataset==='agent_handling')return `SELECT s.id,s.work_item_id,s.queue_id,s.agent_id,w.channel,w.direction,s.ended_at cohort_at,s.started_at,s.ended_at,s.answered_at,s.wrapup_ended_at
    FROM acd_segments s JOIN acd_work_items w ON w.id=s.work_item_id WHERE s.kind='agent' AND s.ended_at IS NOT NULL`;
  if(dataset==='routing_offers')return `SELECT o.id,o.work_item_id,q.queue_id,o.agent_id,w.channel,w.direction,o.created_at cohort_at,o.created_at started_at,o.terminal_at ended_at,o.state,
    ${evidence?`(SELECT min(e.occurred_at) FROM acd_events e WHERE e.work_item_id=o.work_item_id AND e.agent_id=o.agent_id AND e.type='offer_accepted' AND e.payload->>'offer_id'=o.id::text AND e.occurred_at>=o.created_at)`:'NULL::timestamptz'} accepted_at
    FROM acd_offers o JOIN acd_work_items w ON w.id=o.work_item_id LEFT JOIN LATERAL (
      SELECT s.queue_id FROM acd_segments s WHERE s.work_item_id=o.work_item_id AND s.kind='queue_wait' AND s.started_at<=o.created_at
      AND (s.ended_at IS NULL OR s.ended_at>=o.created_at) ORDER BY s.started_at DESC,s.seq DESC LIMIT 1) q ON true`;
  throw fail('Choose an available operational dataset.');
}
function scoped(dataset,scope,params) {
  const where=[`f.channel=ANY($${params.push(REPORT_CHANNELS)}::text[])`];
  for(const s of reportingScopes(scope))where.push(...interactionScopeSql(s,{queue:'f.queue_id',agent:'f.agent_id',channel:'f.channel',...(dataset==='interaction_outcomes'?{workItem:'f.work_item_id'}:{})},params));
  return where;
}
export async function readOperationalCatalog(db,scope,dataset) {
  const values=[],where=scoped(dataset,scope,values);
  const rows=(await db.query(`WITH f AS (${operationalSource(dataset)}) SELECT f.agent_id,f.queue_id,f.channel,f.direction,
    COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,f.agent_id) agent_name,COALESCE(u.agent_groups,'{}') team_ids,q.name queue_name,
    count(*)::int records,min(f.cohort_at) first,max(f.cohort_at) last FROM f LEFT JOIN users u ON u.id=f.agent_id LEFT JOIN cc_queues q ON q.id=f.queue_id
    WHERE ${where.join(' AND ')} GROUP BY f.agent_id,f.queue_id,f.channel,f.direction,u.first_name,u.last_name,u.username,u.agent_groups,q.name
    ORDER BY f.agent_id,f.queue_id,f.channel,f.direction LIMIT 5001`,values)).rows;
  if(rows.length>5000)throw fail('Narrow reporting permissions before loading this data catalog.',422);
  const facets=key=>[...new Set(rows.map(r=>r[key]).filter(Boolean))];
  const agents=[...new Map(rows.filter(r=>r.agent_id).map(r=>[r.agent_id,{id:r.agent_id,name:r.agent_name,team_ids:r.team_ids}])).values()];
  const teamIds=[...new Set(agents.flatMap(a=>a.team_ids))];
  const teams=(await db.query('SELECT id,name FROM agent_groups WHERE id=ANY($1::text[]) ORDER BY name',[teamIds])).rows;
  return {agents,teams,queues:dataset==='interaction_outcomes'?[]:[...new Map(rows.filter(r=>r.queue_id).map(r=>[r.queue_id,{id:r.queue_id,name:r.queue_name||r.queue_id}])).values()],
    channels:facets('channel'),directions:facets('direction'),records:rows.reduce((s,r)=>s+r.records,0),
    first:rows.reduce((v,r)=>!v||r.first<v?r.first:v,null),last:rows.reduce((v,r)=>!v||r.last>v?r.last:v,null)};
}
export async function validateOperationalSelection(db,scope,spec) {
  const catalog=await readOperationalCatalog(db,scope,spec.dataset);
  for(const [field,key] of [['agentIds','agents'],['teamIds','teams'],['queueIds','queues']])
    if(spec[field].some(id=>!catalog[key].some(v=>v.id===id)))throw fail('One or more selected reporting filters are unavailable in this scope.',403);
  if(spec.channels.some(id=>!catalog.channels.includes(id)))throw fail('One or more selected channels have no permitted reporting evidence.',403);
  return catalog;
}
// A bounded or unauthorized dataset must not disable unrelated report types.
// Actual execution still validates against that dataset's complete catalog.
export async function readAvailableOperationalCatalogs(db,scope) {
  const available={};
  for(const dataset of OPERATIONAL_DATASETS){
    try{available[dataset.id]=await readOperationalCatalog(db,scope,dataset.id);}
    catch(error){if(![403,422].includes(error.status))throw error;}
  }
  return available;
}
const at=value=>value==null?NaN:+new Date(value);
export function aggregateOperational(records,spec,asOf) {
  const handling=spec.dataset==='agent_handling',definitions=handling?HANDLING_MEASURES:OPERATIONAL_METRICS[spec.dataset],groups=new Map(),subjects=new Map();
  const empty=()=>({total:0,...Object.fromEntries(definitions.map(m=>[m.id,0])),...(handling?Object.fromEntries(definitions.map(m=>[m.id+'Count',0])):{acceptanceEvents:0})});
  const totals=empty(),refs=formulaMetricRefs(spec),percentiles=handling?OPERATIONAL_METRICS.agent_handling.filter(m=>m.aggregation==='percentile'&&(spec.metrics.includes(m.id)||refs.has(m.id))):[],sampleSources=[...new Set(percentiles.map(m=>m.source))];
  const distinct = handling && (spec.metrics.includes('handledInteractions') || refs.has('handledInteractions'));
  for(const r of records){
    const dimensions={agentId:spec.groupBy.includes('agent')?r.agent_id:null,agent:spec.groupBy.includes('agent')?r.agent_name||r.agent_id||'Unassigned':null,
      queueId:spec.groupBy.includes('queue')?r.queue_id:null,queue:spec.groupBy.includes('queue')?r.queue_name||r.queue_id||'Unassigned':null,
      channel:spec.groupBy.includes('channel')?r.channel:null,direction:spec.groupBy==='direction'?r.direction:null,date:spec.groupBy.includes('day')?r.local_date:null};
    const key=JSON.stringify([dimensions.agentId,dimensions.queueId,dimensions.channel,dimensions.direction,dimensions.date]);
    if(!groups.has(key))groups.set(key,{key,...dimensions,...empty()});
    const row=groups.get(key),sample=empty();sample.total=1;
    const start=at(r.started_at),end=at(r.ended_at),closed=Number.isFinite(end)&&end<=asOf;
    if(handling){
      const answer=at(r.answered_at),wrapup=at(r.wrapup_ended_at),segment=closed&&end>=start?((end-start)/1000):null;
      if(distinct && segment!=null && r.agent_id && answer>=start && answer<=end){
        for(const target of [row,totals]){target.handledIds ??= new Set();target.handledIds.add(r.work_item_id);}
      }
      const acw=segment!=null&&wrapup>=end&&wrapup<=asOf?(wrapup-end)/1000:null;
      const values={segmentSeconds:segment,connectedSeconds:segment!=null&&['voice','video'].includes(r.channel)&&answer>=start&&answer<=end?(end-answer)/1000:null,
        wrapupSeconds:acw,handlingSeconds:segment!=null&&acw!=null?segment+acw:null};
      for(const m of definitions)if(values[m.id]!=null){sample[m.id]=values[m.id];sample[m.id+'Count']=1;}
    }else{
      let state;
      if(spec.dataset==='interaction_outcomes')state=!closed?'pending':end<start?'unavailable':['completed','abandoned','failed'].includes(r.state)?r.state:'unavailable';
      else{
        const accepted=at(r.accepted_at)>=start&&at(r.accepted_at)<=asOf;
        sample.acceptanceEvents=accepted?1:0;
        state=accepted||r.state==='accepted'?'accepted':['created','ringing'].includes(r.state)?'pending':closed&&end>=start&&['rejected','no_answer','cancelled'].includes(r.state)?r.state:'unavailable';
      }
      sample[state]=1;
    }
    for(const [id,value] of Object.entries(sample)){row[id]+=value;totals[id]+=value;}
    for(const id of sampleSources)if(sample[id+'Count'])for(const target of [row,totals]){target._samples||={};target._samples[id]||=[];target._samples[id].push(sample[id]);}
    const subject={queueIds:[...new Set([r.queue_id,...(r.segment_queues||[])].filter(Boolean))],agentIds:[...new Set([r.agent_id,...(r.segment_agents||[])].filter(Boolean))],channel:r.channel};
    subjects.set(JSON.stringify(subject),subject);
  }
  const finish=r=>{
    const {_samples:values={},handledIds,...rest}=r;if(!handling)return rest;
    const output={...rest,handledInteractions:distinct ? handledIds?.size || 0 : null,...Object.fromEntries(OPERATIONAL_METRICS.agent_handling.filter(m=>m.aggregation==='percentile').map(m=>[m.id,null])),...Object.fromEntries(definitions.flatMap(m=>[[m.id,r[m.id+'Count']?r[m.id]:null],[m.id+'Average',r[m.id+'Count']?r[m.id]/r[m.id+'Count']:null]]))};
    for(const source of sampleSources)values[source]?.sort((a,b)=>a-b);
    for(const m of percentiles){output[m.id]=quantile(values[m.source] || [],m.quantile);}
    return output;
  };
  return {rows:[...groups.values()].sort((a,b)=>(a.date||'').localeCompare(b.date||'')||(a.agent||a.queue||a.channel||a.direction||'').localeCompare(b.agent||b.queue||b.channel||b.direction||'')||a.key.localeCompare(b.key)).map(finish),totals:finish(totals),sourceSubjects:[...subjects.values()]};
}
export async function readOperational(db,spec,scope,now,{background=false}={}) {
  const window=await resolveWindow(db,spec,now);await validateOperationalSelection(db,scope,spec);
  const params=[window.from,window.to,spec.timezone],where=scoped(spec.dataset,scope,params);
  where.push('f.cohort_at >= $1::timestamptz','f.cohort_at < $2::timestamptz');
  for(const [key,column] of [['agentIds','f.agent_id'],['queueIds','f.queue_id'],['channels','f.channel'],['directions','f.direction']])if(spec[key].length)where.push(`${column}=ANY($${params.push(spec[key])}::text[])`);
  if(spec.teamIds.length)where.push(`u.agent_groups && $${params.push(spec.teamIds)}::text[]`);
  const limit=background?1000000:200000;
  const records=(await db.query(`WITH f AS (${operationalSource(spec.dataset,true)}) SELECT f.*,q.name queue_name,
    COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,f.agent_id) agent_name,(f.cohort_at AT TIME ZONE $3)::date::text local_date
    FROM f LEFT JOIN users u ON u.id=f.agent_id LEFT JOIN cc_queues q ON q.id=f.queue_id WHERE ${where.join(' AND ')} ORDER BY f.cohort_at,f.id LIMIT $${params.push(limit+1)}`,params)).rows;
  if(records.length>limit)throw fail('Too many source records. Narrow the reporting period or filters.',422);
  const result=aggregateOperational(records,spec,+now);
  if(result.rows.length>(background?50000:10000))throw fail('Too many report groups. Narrow the reporting period or filters.',422);
  return {schemaVersion:3,metricVersion:spec.dataset+(spec.dataset==='agent_handling'?'-v2':'-v1'),spec,window,...result,coverage:{records:records.length,basis:OPERATIONAL_DATASETS.find(d=>d.id===spec.dataset).description},
    warnings:[OPERATIONAL_NOTES.scope,OPERATIONAL_NOTES.history,...(spec.dataset==='agent_handling'?[OPERATIONAL_NOTES.handling]:spec.dataset==='routing_offers'?[OPERATIONAL_NOTES.offers]:[]),...(spec.teamIds.length?[OPERATIONAL_NOTES.teams]:[])]};
}
