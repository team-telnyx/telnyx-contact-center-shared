import { additionalSource, additionalSamples, formChoiceFacets } from './additional-sources.mjs';
import { businessAccess, businessScopeSql } from './business-access.mjs';
import { BUSINESS_DIMENSIONS, businessDataset, businessMetrics } from './business-catalog.mjs';
import { resolveWindow } from './data.mjs';
import { effectiveAgentStatusSql } from '../acd/agent-state.mjs';
import { listCriteria } from '../quality/scoring.mjs';
import { fail } from './spec.mjs';

const name = `COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.username,f.agent_id)`;
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const valid = value => finite(value) && Number(value)>=0;
const state = value => String(value||'').toLowerCase().replaceAll('-','').replaceAll('_','');
const dimensionColumns={queue:'queue_id',agent:'agent_id',unit:'unit_id',planning_group:'planning_group_id',activity:'activity',form_version:'form_version_id',criterion:'criterion_id',evaluator:'evaluator',campaign:'campaign_id',dial_state:'dial_state',message_state:'message_state',workflow:'workflow_id',sender_role:'sender_role',task_type:'task_type',priority:'priority',field:'field_id',choice:'choice_id',channel:'channel',status:'status'};

// Every branch has a fixed grain and fixed joins. Neither model text nor a
// ReportSpec can supply SQL identifiers, JSON paths or joins.
function source(dataset, details=false) {
  const extra=additionalSource(dataset,details);if(extra)return extra.sql;
  if(dataset==='wfm_schedule'||dataset==='wfm_adherence')return `SELECT c.id::text,c.unit_id::text,c.agent_id,c.activity,c.unit_id::text||':'||COALESCE(c.group_id,'') planning_group_id,c.group_id,
    c.starts_at cohort_at,c.starts_at,c.ends_at,c.data->'paid' paid,un.name unit_name,un.config,
    NULL::text channel,NULL::text queue_id FROM wfm_agent_calendar c JOIN wfm_units un ON un.id=c.unit_id
    JOIN wfm_schedules s ON s.id=c.schedule_id AND s.published_revision=c.revision
    JOIN wfm_schedule_revisions r ON r.schedule_id=c.schedule_id AND r.revision=c.revision`;
  if(dataset==='wfm_forecast')return `WITH forecasts AS (
    SELECT DISTINCT ON (f.unit_id,i.group_id,i.interval_start) f.unit_id,i.group_id,i.interval_start,i.data
    FROM wfm_forecasts f JOIN wfm_forecast_intervals i ON i.forecast_id=f.id WHERE f.status='approved'
    ORDER BY f.unit_id,i.group_id,i.interval_start,f.approved_at DESC NULLS LAST,f.created_at DESC,f.id DESC
  ), actuals AS (
    SELECT DISTINCT ON (d.unit_id,i.group_id,i.interval_start) d.unit_id,i.group_id,i.interval_start,i.offered
    FROM wfm_datasets d JOIN wfm_interval_facts i ON i.dataset_id=d.id WHERE d.kind='history' AND d.status='committed'
    ORDER BY d.unit_id,i.group_id,i.interval_start,d.committed_at DESC NULLS LAST,d.created_at DESC,d.id DESC
  ) SELECT f.unit_id::text||':'||f.group_id||':'||f.interval_start::text id,f.unit_id::text,f.group_id,f.unit_id::text||':'||f.group_id planning_group_id,
    f.interval_start cohort_at,f.data->'offered' forecast_offered,a.offered actual_offered,un.name unit_name,un.config,NULL::text agent_id,NULL::text channel,NULL::text queue_id
    FROM forecasts f JOIN wfm_units un ON un.id=f.unit_id LEFT JOIN actuals a ON a.unit_id=f.unit_id AND a.group_id=f.group_id AND a.interval_start=f.interval_start`;
  if(dataset.startsWith('quality_'))return `SELECT e.id::text,e.work_item_id,e.form_id::text,e.form_version,e.form_id::text||':'||e.form_version::text form_version_id,
    q.name||' · v'||e.form_version::text form_version_name,au.id agent_id,e.evaluator_type evaluator,e.status,e.score_percent,e.score_max,e.created_at cohort_at,w.channel,w.queue_id,
    ${details&&dataset==='quality_criteria'?"e.answers,v.schema":"NULL::jsonb answers,NULL::jsonb schema"},
    ${!details&&dataset==='quality_criteria'?"v.schema catalog_schema":"NULL::jsonb catalog_schema"}
    ${details?`,ARRAY(SELECT DISTINCT s.queue_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.queue_id IS NOT NULL) segment_queues,
      ARRAY(SELECT DISTINCT s.agent_id FROM acd_segments s WHERE s.work_item_id=w.id AND s.agent_id IS NOT NULL) segment_agents`:''}
    FROM quality_evaluations e JOIN quality_forms q ON q.id=e.form_id JOIN quality_form_versions v ON v.form_id=e.form_id AND v.version=e.form_version
    JOIN acd_work_items w ON w.id=e.work_item_id LEFT JOIN users au ON au.username=e.agent_username ${dataset==='quality_criteria'?"WHERE e.status='final'":''}`;
  if(dataset.startsWith('outbound_'))return `SELECT a.id::text,a.campaign_id::text,c.name campaign_name,a.channel,a.status,a.dial_state,a.message_state,
    a.created_at cohort_at,NULL::text agent_id,NULL::text queue_id FROM outbound_attempt_ledger a JOIN outbound_campaigns c ON c.id=a.campaign_id
    WHERE ${dataset==='outbound_attempts'?"a.channel='voice'":"a.channel IN ('sms','whatsapp','email')"}`;
  throw fail('Reporting dataset is unavailable.');
}

function sourceDimensions(row,keys=Object.keys(dimensionColumns)) {
  const group=row.config?.groups?.find(g=>g.id===row.group_id);
  const values={...row,agent_name:row.agent_name||row.agent_id||'Unassigned',planning_group_name:group?.name||group?.id||'Unassigned',
    activity_name:row.activity,campaign_name:row.campaign_name,form_version_name:row.form_version_name};
  const dimensions={};
  for(const [dimension,column] of Object.entries(dimensionColumns).filter(([key])=>keys.includes(key))){
    const id=values[column] == null ? '__unassigned__' : String(values[column]);
    dimensions[dimension]={id,label:values[dimension+'_name']||values[column]||'Unassigned'};
  }
  return dimensions;
}
function selectedWhere(spec,values) {
  const d=businessDataset(spec),where=[];
  for(const dimension of d.dimensions){
    const field=BUSINESS_DIMENSIONS[dimension].filter;
    if(['criterion','field','choice'].includes(dimension))continue; // Expanded against the retained form version below.
    if(spec[field]?.length)where.push(`COALESCE(f.${dimensionColumns[dimension]},'__unassigned__')=ANY($${values.push(spec[field])}::text[])`);
  }
  if(spec.teamIds.length)where.push(`u.agent_groups && $${values.push(spec.teamIds)}::text[]`);
  return where;
}

export async function readBusinessCatalog(db,scope,dataset) {
  const access=await businessAccess(db,scope,dataset),d=businessDataset(dataset),values=[],where=businessScopeSql(dataset,access,values);
  const columns=[...new Set(d.dimensions.filter(x=>!['criterion','field','choice'].includes(x)).map(x=>dimensionColumns[x]))];
  const extra=additionalSource(dataset,false)?.columns|| (d.category==='Workforce'?['f.unit_name','f.group_id','f.config']:d.category==='Quality'?['f.form_version_name',...(dataset==='quality_criteria'?['f.catalog_schema']:[])]:['f.campaign_name']);
  const select=[...columns.map(c=>'f.'+c),...extra,`${name} agent_name`,"COALESCE(u.agent_groups,'{}') team_ids"];
  const rows=(await db.query(`WITH f AS (${source(dataset)}) SELECT DISTINCT ${select.join(',')} FROM f LEFT JOIN users u ON u.id=f.agent_id
    WHERE ${where.length?where.join(' AND '):'TRUE'} LIMIT 10001`,values)).rows;
  if(rows.length>10000)throw fail('The source catalog is too large. Narrow source-data permissions.',422);
  const facets=Object.fromEntries(d.dimensions.map(key=>[BUSINESS_DIMENSIONS[key].facet,new Map()]));
  for(const row of rows){
    const dimensions=sourceDimensions(row,d.dimensions);
    for(const key of d.dimensions){
      if(['criterion','field','choice'].includes(key))continue;
      const value=dimensions[key];facets[BUSINESS_DIMENSIONS[key].facet].set(value.id,{id:value.id,name:value.label,...(key==='agent'?{team_ids:row.team_ids}:{})});
    }
    if(facets.fields)for(const value of formChoiceFacets(row)){facets.fields.set(value.field.id,{id:value.field.id,name:value.field.label});for(const c of value.choices)facets.choices.set(c.id,{id:c.id,name:c.label});}
    if(facets.criteria)for(const criterion of listCriteria(row.catalog_schema)){
      const id=row.form_version_id+':'+criterion.id;
      facets.criteria.set(id,{id,name:row.form_version_name+' · '+criterion.label});
    }
  }
  const result=Object.fromEntries(Object.entries(facets).map(([key,map])=>[key,[...map.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id))]));
  const teamIds=[...new Set((result.agents||[]).flatMap(a=>a.team_ids))];
  result.teams=(await db.query('SELECT id,name FROM agent_groups WHERE id=ANY($1::text[]) ORDER BY name',[teamIds])).rows;
  return result;
}
export async function validateBusinessSelection(db,scope,spec) {
  const catalog=await readBusinessCatalog(db,scope,spec.dataset),d=businessDataset(spec);
  for(const dimension of d.dimensions){const {filter,facet}=BUSINESS_DIMENSIONS[dimension];
    if(spec[filter]?.some(id=>!catalog[facet].some(value=>value.id===id)))throw fail('One or more source filters are unavailable in this scope.',403);
  }
  if(spec.teamIds.some(id=>!catalog.teams.some(t=>t.id===id)))throw fail('One or more source teams are unavailable in this scope.',403);
  return catalog;
}

export function evaluationSamples(row, dataset) {
  if(dataset==='quality_evaluations'){
    const scored=row.status==='final'&&valid(row.score_percent)&&Number(row.score_percent)<=100&&valid(row.score_max)&&Number(row.score_max)>0;
    const key={final:'final',draft:'draft',ai_draft:'aiDraft',reviewed:'reviewed',disputed:'disputed',ai_processing:'processing'}[row.status];
    return [{values:{evaluations:1,[key]:1,scored:scored?1:0,scoreSum:scored?Number(row.score_percent):null}}];
  }
  return listCriteria(row.schema).map(c=>{
    const answer=row.answers?.[c.id],na=answer?.na===true,max=Number(c.maxScore),weight=c.weight==null?1:Number(c.weight);
    const scored=!na&&valid(answer?.score)&&Number(answer.score)<=max&&max>0&&Number.isFinite(weight)&&weight>0;
    return {criterion:{id:row.form_version_id+':'+c.id,label:row.form_version_name+' · '+c.label},values:{answers:1,scored:scored?1:0,notApplicable:na?1:0,missing:!na&&!scored?1:0,
      earnedPoints:scored?Number(answer.score)*weight:null,possiblePoints:scored?max*weight:null,criticalFailures:scored&&c.criticalFail&&Number(answer.score)===0?1:0}};
  });
}
export function outboundSample(row,dataset) {
  if(dataset==='outbound_attempts')return {[row.status]:1};
  const current=row.message_state;
  const outcome=['delivered','read','replied','unconfirmed'].includes(current)?current:
    ['failed_transient','failed_permanent','undeliverable'].includes(current)?'failed':
    ['suppressed','skipped','cancelled'].includes(current)?'excluded':
    ['pending','rendered','queued','sending','accepted','sent','throttled'].includes(current)?'inFlight':'unconfirmed';
  return {[outcome]:1};
}
export function forecastSample(row,asOf) {
  const complete=+new Date(row.cohort_at)+900000<=asOf,forecast=valid(row.forecast_offered)?Number(row.forecast_offered):null,actual=complete&&valid(row.actual_offered)?Number(row.actual_offered):null;
  const paired=complete&&forecast!==null&&actual!==null;
  return {forecastOffered:forecast,actualOffered:actual,pairedIntervals:paired?1:0,absoluteError:paired?Math.abs(forecast-actual):null,pairedActual:paired?actual:null,pairedForecast:paired?forecast:null};
}

// Clip before splitting into local days, and apply grace once per activity.
// Identical overlapping evidence is counted once; conflicting states are unknown.
export function activitySamples(row,intervals,days,window,adherence=false) {
  const start=Math.max(+new Date(row.starts_at),+new Date(window.from)),end=Math.min(+new Date(row.ends_at),+new Date(window.to));
  if(end<=start)return [];
  const allowed=(row.config?.activityStates?.[row.activity]||[]).map(state),relevant=intervals.filter(r=>+new Date(r.started_at)<end&&+new Date(r.ended_at)>start);
  const points=[...new Set([start,end,...relevant.flatMap(r=>[Math.max(start,+new Date(r.started_at)),Math.min(end,+new Date(r.ended_at))])])].sort((a,b)=>a-b);
  const spans=[];let mismatch=0;
  if(adherence)for(let i=1;i<points.length;i++){
    const from=points[i-1],to=points[i],statuses=new Set(relevant.filter(r=>+new Date(r.started_at)<=from&&+new Date(r.ended_at)>=to).map(r=>state(r.status)));
    const kind=!allowed.length?'unmappedSeconds':statuses.size!==1?'unknownSeconds':allowed.includes([...statuses][0])?'adherentSeconds':'outSeconds';
    if(kind==='outSeconds')mismatch+=(to-from)/1000;
    spans.push({from,to,kind});
  }
  return days.flatMap(day=>{
    const from=Math.max(start,+new Date(day.from)),to=Math.min(end,+new Date(day.to));if(to<=from)return [];
    const seconds=(to-from)/1000,values={scheduledSeconds:seconds};
    if(!adherence)Object.assign(values,{paidSeconds:row.paid===true?seconds:0,onQueueSeconds:row.activity==='on_queue'?seconds:0,offQueueSeconds:row.activity!=='on_queue'?seconds:0});
    else {
      Object.assign(values,{observedSeconds:0,unknownSeconds:0,unmappedSeconds:0,adherentSeconds:0,outSeconds:0});
      for(const span of spans){const duration=Math.max(0,Math.min(to,span.to)-Math.max(from,span.from))/1000;
        values[span.kind==='outSeconds'&&mismatch<=60?'adherentSeconds':span.kind]+=duration;
      }
      values.observedSeconds=values.adherentSeconds+values.outSeconds;
    }
    return [{date:day.date,values}];
  });
}

export function aggregateBusiness(samples,spec,{maxGroups=10000}={}) {
  const metrics=businessMetrics(spec),sums=metrics.filter(m=>m.aggregation!=='ratio'),groups=new Map();
  const empty=()=>({values:Object.fromEntries(sums.map(m=>[m.id,0])),valid:new Set(),ids:new Set()});
  const total=empty();
  for(const sample of samples){
    const dims=spec.groupBy==='day'?['day']:spec.groupBy.endsWith('_day')?[spec.groupBy.slice(0,-4),'day']:[spec.groupBy];
    const keys=dims.map(d=>d==='day'?sample.date:sample.dimensions[d].id),key=JSON.stringify(keys);
    if(!groups.has(key)&&groups.size>=maxGroups)throw fail('Too many report groups. Narrow the reporting period or filters.',422);
    if(!groups.has(key)){const dimensions=Object.fromEntries(dims.filter(d=>d!=='day').map(d=>[d,sample.dimensions[d]]));groups.set(key,{key,dimensions,date:dims.includes('day')?sample.date:null,...Object.fromEntries(Object.entries(dimensions).map(([d,v])=>[d,v.label])),...empty()});}
    const row=groups.get(key);
    for(const target of [row,total]){target.ids.add(sample.id);for(const m of sums){const value=sample.values[m.id];
      // Outcome counts have a meaningful zero. Missing measurements do not.
      if(valid(value)){target.values[m.id]+=Number(value);target.valid.add(m.id);}
      else if(!(m.id in sample.values)&&m.unit==='count')target.valid.add(m.id);
    }}
  }
  const finish=({values,valid:present,ids,...rest})=>{
    const result={...rest,total:ids.size,...Object.fromEntries(sums.map(m=>[m.id,present.has(m.id)?values[m.id]:null]))};
    for(const m of metrics.filter(m=>m.aggregation==='ratio'))result[m.id]=result[m.numerator]!=null&&result[m.denominator]>0?m.scale*result[m.numerator]/result[m.denominator]:null;
    return result;
  };
  return {rows:[...groups.values()].map(finish).sort((a,b)=>(a.date||'').localeCompare(b.date||'')||a.key.localeCompare(b.key)),totals:finish(total)};
}

export async function readBusiness(db,spec,scope,now,{background=false}={}) {
  const d=businessDataset(spec),window=await resolveWindow(db,spec,now),access=await businessAccess(db,scope,spec.dataset);
  await validateBusinessSelection(db,scope,spec);
  const values=[window.from,window.to,spec.timezone],where=businessScopeSql(spec.dataset,access,values),activity=['wfm_schedule','wfm_adherence'].includes(spec.dataset),limit=background?1000000:200000;
  where.push(activity?'f.starts_at<$2::timestamptz AND f.ends_at>$1::timestamptz':'f.cohort_at >= $1::timestamptz AND f.cohort_at < $2::timestamptz',...selectedWhere(spec,values));
  const records=(await db.query(`WITH f AS (${source(spec.dataset,true)}) SELECT f.*,${name} agent_name,(f.cohort_at AT TIME ZONE $3)::date::text local_date
    FROM f LEFT JOIN users u ON u.id=f.agent_id WHERE ${where.join(' AND ')} ORDER BY f.cohort_at,f.id LIMIT $${values.push(limit+1)}`,values)).rows;
  if(records.length>limit)throw fail('Too many source records. Narrow the reporting period or filters.',422);
  let days=[],byAgent=new Map();
  if(activity){
    days=(await db.query(`SELECT d::date::text date,d AT TIME ZONE $3 AS "from",(d+interval '1 day') AT TIME ZONE $3 AS "to"
      FROM generate_series($1::date::timestamp,($2::date-1)::timestamp,interval '1 day') d`,[window.fromDate,window.toDateExclusive,spec.timezone])).rows;
    if(spec.dataset==='wfm_adherence'){
      const ids=[...new Set(records.map(r=>r.agent_id))];
      const intervals=(await db.query(`SELECT user_id,status,started_at,ended_at FROM cc_agent_status_intervals WHERE user_id=ANY($1::text[]) AND started_at<$3 AND ended_at>$2
        UNION ALL SELECT a.agent_id,${effectiveAgentStatusSql('a')},a.status_started_at,$3::timestamptz FROM acd_agent_state a LEFT JOIN cc_user_statuses s ON s.id=a.status_id
        WHERE a.agent_id=ANY($1::text[]) AND a.status_started_at<$3 LIMIT $4`,[ids,window.from,window.to,limit+1])).rows;
      if(intervals.length>limit)throw fail('Too many status intervals. Narrow the period or agent selection.',422);
      for(const r of intervals){if(!byAgent.has(r.user_id))byAgent.set(r.user_id,[]);byAgent.get(r.user_id).push(r);}
    }
  }
  const subjects=new Map(),campaigns=new Map(),creators=new Set();let contributionCount=0;
  function* samples(){for(const row of records){
    const dimensions=sourceDimensions(row,d.dimensions);
    const parts=activity?activitySamples(row,byAgent.get(row.agent_id)||[],days,window,spec.dataset==='wfm_adherence'):
      spec.dataset==='wfm_forecast'?[{values:forecastSample(row,+now)}]:d.category==='Quality'?evaluationSamples(row,spec.dataset):d.category==='Outbound'?[{values:outboundSample(row,spec.dataset)}]:additionalSamples(row,spec.dataset,+now);
    for(const part of parts){
      if(part.criterion&&spec.criterionIds.length&&!spec.criterionIds.includes(part.criterion.id))continue;
      if(Object.entries(part.dimensions||{}).some(([key,value])=>spec[BUSINESS_DIMENSIONS[key].filter]?.length&&!spec[BUSINESS_DIMENSIONS[key].filter].includes(value.id)))continue;
      if(++contributionCount>limit)throw fail('Too many reporting contributions. Narrow the reporting period or filters.',422);
      yield {id:row.id+(part.identity?':'+part.identity:'')+(part.criterion?':'+part.criterion.id:''),date:part.date||row.local_date,dimensions:{...dimensions,...part.dimensions,...(part.criterion?{criterion:part.criterion}:{})},values:part.values};
    }
    if(!['Workforce','Outbound','Contacts'].includes(d.category)){const subject={queueIds:[...new Set([row.queue_id,...(row.segment_queues||[])].filter(Boolean))],agentIds:[...new Set([row.agent_id,...(row.segment_agents||[])].filter(Boolean))],channel:row.channel};subjects.set(JSON.stringify(subject),subject);}
    if(d.category==='Contacts')creators.add(row.agent_id);
    if(d.category==='Outbound'){const subject={id:row.campaign_id,channel:row.channel};campaigns.set(JSON.stringify(subject),subject);}
  }
  }
  const result=aggregateBusiness(samples(),spec,{maxGroups:background?50000:10000});
  if(result.rows.length>(background?50000:10000))throw fail('Too many report groups. Narrow the reporting period or filters.',422);
  return {schemaVersion:4,metricVersion:spec.dataset+'-v1',spec,window,...result,sourcePolicyHash:access.hash,sourceSubjects:[...subjects.values()],sourceCampaigns:[...campaigns.values()],sourceCreators:[...creators],
    coverage:{records:records.length,basis:d.description},warnings:['Missing source evidence remains unavailable. These sources do not establish complete historical coverage.',...(spec.teamIds.length?['Team filters use current membership; they do not reconstruct historical team membership.']:[])]};
}
