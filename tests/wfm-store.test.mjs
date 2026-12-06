import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readDotEnvPostgres } from './helpers/acd-test-db.mjs';
import { ensureWfmSchema, ensureWfmRouteCapture } from '../lib/wfm/schema.mjs';
import { createWfmStore, insertDataset, insertForecast, readForecast } from '../lib/wfm/store.mjs';
import { createOperations } from '../lib/wfm/operations.mjs';
import { sampleCsv, validateHistory } from '../lib/wfm/history.mjs';
import { runNextJob, claimJob } from '../lib/wfm/worker.mjs';
import { dispatchWfm } from '../lib/wfm/api.mjs';
import { normalizeSchedule } from '../lib/wfm/scheduling.mjs';
import { createIntegrations, queueDueSources } from '../lib/wfm/integrations.mjs';
import { nativeHistory } from '../lib/wfm/history.mjs';
import { calendarExport } from '../lib/wfm/analytics.mjs';
import { authorizeWfmOperation } from '../lib/wfm/authorization.mjs';

const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host),'Workforce tests require local PostgreSQL');
const schema='wfm_test_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1,connectionTimeoutMillis:3000});await admin.query(`CREATE SCHEMA ${schema}`);
const pool=new pg.Pool({...config,options:`-c search_path=${schema}`,max:10,connectionTimeoutMillis:3000});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await ensureWfmSchema(pool);await ensureWfmSchema(pool);
await pool.query(`CREATE TABLE users(id text PRIMARY KEY,username text,first_name text,last_name text,active boolean,skills jsonb,preferred_languages text[]);
 CREATE TABLE skills(id text PRIMARY KEY,name text,is_active boolean);
 INSERT INTO skills VALUES('support','Support',true);
 CREATE TABLE cc_queues(id text PRIMARY KEY,name text,display_name text,enabled boolean,active boolean);
 CREATE TABLE cc_agent_utilization(agent_id text,budget numeric);
 CREATE TABLE cc_queue_user_assignments(user_id text,queue_id text,enabled boolean,activated_at timestamptz,deactivated_at timestamptz);
 CREATE TABLE cc_agent_channel_policies(agent_id text,channel text,enabled boolean,max_concurrent int,weight numeric);
 CREATE TABLE cc_queue_channels(queue_id text,channel text,enabled boolean,max_concurrent int,weight numeric);
 CREATE TABLE cc_agent_queue_channels(agent_id text,queue_id text,channel text,enabled boolean);
 CREATE TABLE cc_agent_status_intervals(user_id text,status text,started_at timestamptz,ended_at timestamptz);
 CREATE TABLE acd_agent_state(agent_id text,manual_status text,status_started_at timestamptz,presence text,workflow_state text);
 CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,direction text,required_skills jsonb DEFAULT '{}',attributes jsonb DEFAULT '{}');
 CREATE TABLE acd_segments(work_item_id uuid,kind text,queue_id text,started_at timestamptz,answered_at timestamptz,ended_at timestamptz,wrapup_ended_at timestamptz,id uuid PRIMARY KEY DEFAULT gen_random_uuid(),outcome text);
 INSERT INTO users VALUES('a','alice','Alice','Agent',true,'{"support":3}',ARRAY['en']),('b','bob','Bob','Agent',true,'{"support":3}',ARRAY['en']);
 ALTER TABLE users ADD COLUMN roles text[] NOT NULL DEFAULT '{}', ADD COLUMN agent_groups text[] NOT NULL DEFAULT '{}';
 INSERT INTO users(id,username,active,roles) VALUES('manager','manager',true,ARRAY['wfm-test-role']);
 CREATE TABLE cc_roles(id text PRIMARY KEY,permissions jsonb,scopes jsonb);
 INSERT INTO cc_roles VALUES('wfm-test-role','["workforce:*"]','{}');
 INSERT INTO cc_queues VALUES('q','Support','Support',true,true);
 INSERT INTO cc_queue_user_assignments VALUES('a','q',true,NULL,NULL),('b','q',true,NULL,NULL);
 INSERT INTO cc_agent_channel_policies VALUES('a','voice',true,1,1),('b','voice',true,1,1);
 INSERT INTO cc_queue_channels VALUES('q','voice',true,1,1);`);
await ensureWfmRouteCapture(pool);
const store=createWfmStore(pool),ops=createOperations(store),actor='manager';
const integrations=createIntegrations(store,ops);
beforeEach(async()=>{
  await pool.query('TRUNCATE acd_segments,acd_work_items,wfm_audit,wfm_notifications,wfm_metric_observations,wfm_bids,wfm_rounds,wfm_requests,wfm_agent_calendar,wfm_schedule_revisions,wfm_schedules,wfm_forecasts,wfm_forecast_intervals,wfm_interval_facts,wfm_datasets,wfm_jobs,wfm_units CASCADE');
  await pool.query("UPDATE users SET active=true,roles=ARRAY['wfm-test-role'] WHERE id='manager'; UPDATE cc_roles SET permissions='[\"workforce:*\"]',scopes='{}'");
});
const input=()=>({name:'Support',timezone:'UTC',config:{groups:[{id:'voice',name:'Voice',queueId:'q',channel:'voice',skills:{support:2}}],agents:['a','b'].map(id=>({id,workPlanId:'day',maxConsecutiveDays:7})),workPlans:[{id:'day',name:'Day',days:[0,1,2,3,4,5,6],startMinute:540,durationMinutes:120,breaks:[]}],timeOffLimit:1,engagement:{enabled:true,metrics:[{id:'quality',name:'Quality',target:90,minimumSamples:5}]}}});
// sampleCsv has demand on weekdays. Exercise two staffed days regardless of the CI date.
const future = () => {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const daysUntilMonday = (8 - start.getUTCDay()) % 7;
  start.setUTCDate(start.getUTCDate() + 7 + daysUntilMonday);
  return { from: start.toISOString(), to: new Date(start.getTime() + 2 * 86400000).toISOString() };
};
async function setup(){return store.saveUnit(input(),actor);}
async function ready(unit){
  const csv=sampleCsv(unit),job=await store.enqueue(unit.id,{jobKind:'import',name:'Historical traffic',csv,commandId:randomUUID()},actor);assert.equal((await runNextJob(pool)).status,'completed');
  const result=(await pool.query('SELECT result FROM wfm_jobs WHERE id=$1',[job.id])).rows[0].result;await store.commitDataset(unit.id,result.id,{},actor);
  await store.enqueue(unit.id,{jobKind:'forecast',name:'Forecast',datasetIds:[result.id],...future(),commandId:randomUUID()},actor);const calculated=await runNextJob(pool);assert.equal(calculated.status,'completed',JSON.stringify(calculated.error));
  const forecast=await readForecast(pool,calculated.result.id,unit.id);await store.approveForecast(unit.id,forecast.id,{version:1,acknowledgeAssumptions:true},actor);return forecast;
}
async function schedule(unit){const forecast=await ready(unit);await store.enqueue(unit.id,{jobKind:'schedule',name:'Schedule',forecastId:forecast.id,commandId:randomUUID()},actor);const job=await runNextJob(pool);assert.equal(job.status,'completed',JSON.stringify(job.error));return ops.schedule(unit.id,job.result.id);}

test('schema is repeatable; scope and optimistic versions protect units',async()=>{
  const unit=await setup();await assert.rejects(store.unit(unit.id,{restricted:true,queueIds:['other']}),e=>e.status===404);
  const results=await Promise.allSettled([store.saveUnit({...input(),name:'A',version:1},actor,null,unit.id),store.saveUnit({...input(),name:'B',version:1},actor,null,unit.id)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'version_conflict');
});
test('persistent import → forecast → schedule → publication notifies only assigned agents',async()=>{
  const unit=await setup(),s=await schedule(unit);assert.ok(s.draft.shifts.length>0);assert.equal((await ops.selfSchedule('a',future())).length,0);
  const published=await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);assert.equal(published.revision,1);
  const mine=await ops.selfSchedule('a',future()),other=await ops.selfSchedule('outsider',future());assert.ok(mine.length>0);assert.equal(other.length,0);
  assert.deepEqual(await ops.selfSchedule('a',{...future(),unitId:unit.id}),mine);
  assert.deepEqual(await ops.selfSchedule('outsider',{...future(),unitId:unit.id}),[]);
  assert.deepEqual(await ops.selfSchedule('a',{...future(),unitId:randomUUID()}),[]);
  assert(mine.every(row=>typeof row.data.shiftLocked==='boolean'));
  const notices=await ops.selfNotifications('a');assert.equal(notices.items.length,1);await assert.rejects(ops.acknowledge('outsider',notices.items[0].id),e=>e.status===404);assert.ok((await ops.acknowledge('a',notices.items[0].id)).acknowledged_at);
  await assert.rejects(ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor),e=>e.code==='version_conflict');
  assert.equal((await ops.revision(unit.id,s.id,1)).document.shifts.length,s.draft.shifts.length);
});
test('external forecast jobs persist scenario and calendar corrections without changing source facts',async()=>{
  const from=future().from,boundary=new Date(Date.parse(from)+900000).toISOString(),to=new Date(Date.parse(from)+1800000).toISOString();
  const unit=await store.saveUnit({...input(),config:{...input().config,calendar:[{from,to:boundary,factor:3,reason:'Campaign'}]}},actor);
  await store.enqueue(unit.id,{jobKind:'import',kind:'forecast',name:'External forecast',rows:[from,boundary].map(at=>({interval_start_utc:at,group_id:'voice',offered_count:20,handled_count:20,total_handle_seconds:6000})),commandId:randomUUID()},actor);
  const imported=await runNextJob(pool);assert.equal(imported.status,'completed',JSON.stringify(imported.error));
  await store.commitDataset(unit.id,imported.result.id,{},actor);
  const adjustments=[{from,to,volume:2,effort:2,reason:'Higher volume and effort'}];
  await store.enqueue(unit.id,{jobKind:'forecast',name:'Adjusted external forecast',datasetIds:[imported.result.id],from,to,adjustments,commandId:randomUUID()},actor);
  const job=await runNextJob(pool);assert.equal(job.status,'completed',JSON.stringify(job.error));
  const forecast=await readForecast(pool,job.result.id,unit.id);
  assert.deepEqual(forecast.intervals.map(i=>i.offered),[120,40]);
  assert.deepEqual(forecast.intervals.map(i=>i.aht),[600,600]);
  assert.equal(forecast.summary.offered,160);assert.equal(forecast.summary.capacityComplete,true);
  assert.deepEqual(forecast.input.adjustments,adjustments);
  assert.ok(forecast.intervals[0].rostered>forecast.intervals[1].rostered);
  assert.ok((await pool.query('SELECT offered FROM wfm_interval_facts WHERE dataset_id=$1',[imported.result.id])).rows.every(r=>r.offered===20));
  await store.approveForecast(unit.id,forecast.id,{version:1,acknowledgeAssumptions:true},actor);
});
test('calendar UIDs survive republication and edits while distinct activities retain distinct identities',async()=>{
  const unit=await setup(),s=await schedule(unit);
  const first=await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);
  const before=await ops.selfSchedule('a',future()),uids=rows=>calendarExport(rows).match(/^UID:.+$/gm);
  assert.equal(new Set(uids(before)).size,before.length);
  const second=await ops.publishSchedule(unit.id,s.id,{version:first.version,acknowledgeCoverage:true},actor);
  const repeated=await ops.selfSchedule('a',future());
  assert.deepEqual(uids(repeated),uids(before));assert.notEqual(repeated[0].id,before[0].id);
  assert.match(calendarExport(repeated),/SEQUENCE:2/);
  const document=structuredClone(s.draft),activity=document.shifts.find(shift=>shift.agentId==='a').activities[0];
  activity.activity='training';activity.groupId=null;
  const edited=await ops.saveSchedule(unit.id,s.id,{version:second.version,name:s.name,document},actor);
  await ops.publishSchedule(unit.id,s.id,{version:edited.version,acknowledgeCoverage:true},actor);
  const updated=await ops.selfSchedule('a',future());
  assert.deepEqual(uids(updated),uids(before));assert.match(calendarExport(updated),/SUMMARY:training/);assert.match(calendarExport(updated),/SEQUENCE:3/);
});
test('jobs deduplicate commands, enforce payload identity and discard canceled work',async()=>{
  const unit=await setup(),body={jobKind:'import',name:'Traffic',rows:[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}],commandId:randomUUID()};
  const a=await store.enqueue(unit.id,body,actor),b=await store.enqueue(unit.id,body,actor);assert.equal(a.id,b.id);
  await assert.rejects(store.enqueue(unit.id,{...body,name:'Different'},actor),e=>e.code==='idempotency_conflict');
  const claimed=await claimJob(pool);assert.equal(claimed.id,a.id);await store.cancelJob(unit.id,a.id,actor);assert.equal(await runNextJob(pool),null);assert.equal((await pool.query('SELECT count(*) FROM wfm_datasets')).rows[0].count,'0');
});
test('a schedule subset publishes without acknowledging demand outside its own period',async()=>{
  const unit=await setup(),period=future(),from=new Date(Date.parse(period.from)+9*3600000).toISOString(),to=new Date(Date.parse(from)+2*3600000).toISOString(),intervals=[];
  for(let t=Date.parse(period.from);t<Date.parse(period.to);t+=900000)intervals.push({groupId:'voice',at:new Date(t).toISOString(),offered:1,productive:1,rostered:1});
  const forecast=await store.transaction(db=>insertForecast(db,unit,{name:'Full-period forecast',unitSnapshot:unit},{intervals,summary:{...period,volumeComplete:true,capacityComplete:true}},actor));
  await store.approveForecast(unit.id,forecast.id,{version:1,acknowledgeAssumptions:true},actor);
  await store.enqueue(unit.id,{jobKind:'schedule',forecastId:forecast.id,from,to,commandId:randomUUID()},actor);
  const job=await runNextJob(pool);assert.equal(job.status,'completed',JSON.stringify(job.error));
  const schedule=await ops.schedule(unit.id,job.result.id);assert.equal(schedule.coverage.intervals.length,8);assert.equal(schedule.coverage.uncoveredMinutes,0);
  await ops.publishSchedule(unit.id,schedule.id,{version:schedule.version},actor);
  const revision=await ops.revision(unit.id,schedule.id,1);assert.equal(revision.document.coverage.intervals.length,8);assert.equal(revision.document.coverage.uncoveredMinutes,0);
});
test('workers recheck fresh role definitions and scope before computation and before committing',async()=>{
  const unit=await setup(),rows=[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}];
  const reset=()=>pool.query("UPDATE users SET active=true,roles=ARRAY['wfm-test-role'] WHERE id='manager'; UPDATE cc_roles SET permissions='[\"workforce:*\"]',scopes='{}'");
  for(const revoke of [
    ()=>pool.query("UPDATE users SET active=false WHERE id='manager'"),
    ()=>pool.query("UPDATE users SET roles='{}' WHERE id='manager'"),
    ()=>pool.query("UPDATE cc_roles SET permissions='[\"workforce:forecast\"]'"),
    ()=>pool.query("UPDATE cc_roles SET scopes=' {\"queues\":{\"mode\":\"list\",\"ids\":[\"outside\"]}}'")
  ]){
    await reset();const job=await store.enqueue(unit.id,{jobKind:'import',rows,commandId:randomUUID()},actor);await revoke();
    let computed=false;const result=await runNextJob(pool,{jobId:job.id,inlineCompute:()=>{computed=true;throw Error('Must not compute');}});
    assert.equal(computed,false);assert.equal(result.status,'failed');assert.equal(result.error.code,'authorization_revoked');
  }
  await reset();const job=await store.enqueue(unit.id,{jobKind:'import',rows,commandId:randomUUID()},actor);
  const result=await runNextJob(pool,{jobId:job.id,inlineCompute:async payload=>{await pool.query("UPDATE cc_roles SET permissions='[]'");return validateHistory(payload.input,payload.unit);}});
  assert.equal(result.status,'failed');assert.equal(result.error.code,'authorization_revoked');assert.equal((await pool.query('SELECT count(*) FROM wfm_datasets')).rows[0].count,'0');
  const stored=(await pool.query('SELECT input,status FROM wfm_jobs WHERE id=$1',[job.id])).rows[0];assert.deepEqual(stored.input,{});assert.equal(stored.status,'failed');
});
test('expired worker leases are recovered, and stale configuration cannot publish computed outputs',async()=>{
  const unit=await setup();await store.enqueue(unit.id,{jobKind:'import',rows:[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}],commandId:randomUUID()},actor);const job=await claimJob(pool);await pool.query("UPDATE wfm_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[job.id]);
  await store.saveUnit({...input(),name:'Changed',version:unit.version},actor,null,unit.id);const result=await runNextJob(pool);assert.equal(result.status,'failed');assert.equal(result.error.code,'unit_version_conflict');
});
test('invalid imports never commit, and operational units reject synthetic generators',async()=>{
  const unit=await setup();await assert.rejects(store.enqueue(unit.id,{jobKind:'sample',commandId:randomUUID()},actor),/sandbox/);
  const result=validateHistory({rows:[{interval_start_utc:'invalid'}]},unit);const dataset=await store.transaction(db=>insertDataset(db,unit,{name:'Invalid'},result,actor));assert.equal(dataset.status,'invalid');await assert.rejects(store.commitDataset(unit.id,dataset.id,{},actor),/validated/);
});
test('corrected imports remain distinct from invalid batches while repeated and legacy imports deduplicate',async()=>{
  const unit=await setup(),good={interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0};
  const valid=validateHistory({rows:[good]},unit),invalid=validateHistory({rows:[good,{interval_start_utc:'invalid'}]},unit);
  assert.equal(valid.checksum,invalid.checksum);
  const insert=result=>store.transaction(db=>insertDataset(db,unit,{name:'Traffic'},result,actor));
  const bad=await insert(invalid),repaired=await insert(valid);
  assert.notEqual(repaired.id,bad.id);assert.equal(repaired.status,'validated');assert.equal((await insert(invalid)).id,bad.id);
  await store.commitDataset(unit.id,repaired.id,{},actor);assert.equal((await insert(valid)).id,repaired.id);
  assert.equal((await pool.query('SELECT count(*) FROM wfm_interval_facts WHERE dataset_id=$1',[bad.id])).rows[0].count,'0');
  assert.equal((await pool.query('SELECT count(*) FROM wfm_interval_facts WHERE dataset_id=$1',[repaired.id])).rows[0].count,'1');
  // An existing pre-fix invalid import must not block a corrected import.
  await pool.query('UPDATE wfm_datasets SET checksum=$2 WHERE id=$1',[bad.id,invalid.checksum]);
  assert.equal((await insert(invalid)).id,bad.id);assert.equal((await insert(valid)).id,repaired.id);
  await pool.query('DELETE FROM wfm_interval_facts WHERE dataset_id=$1',[repaired.id]);await pool.query('DELETE FROM wfm_datasets WHERE id=$1',[repaired.id]);
  const legacyRepair=await insert(valid);assert.equal(legacyRepair.status,'validated');assert.notEqual(legacyRepair.id,bad.id);
  await pool.query('DELETE FROM wfm_datasets WHERE id=$1',[bad.id]);await pool.query('UPDATE wfm_datasets SET checksum=$2 WHERE id=$1',[legacyRepair.id,valid.checksum]);
  assert.equal((await insert(valid)).id,legacyRepair.id);
  const laterBad=await insert(invalid);assert.equal(laterBad.status,'invalid');assert.notEqual(laterBad.id,legacyRepair.id);
});
test('concurrent publication across units cannot double-book an agent',async()=>{
  const one=await setup(),two=await store.saveUnit({...input(),name:'Second'},actor),period=future(),start=new Date(Date.parse(period.from)+9*3600000).toISOString(),end=new Date(Date.parse(start)+2*3600000).toISOString();
  const document={...period,shifts:[{id:'s',agentId:'a',start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]}]};const a=await ops.saveSchedule(one.id,null,{name:'A',document},actor),b=await ops.saveSchedule(two.id,null,{name:'B',document},actor);
  const results=await Promise.allSettled([ops.publishSchedule(one.id,a.id,{version:1,acknowledgeCoverage:true},actor),ops.publishSchedule(two.id,b.id,{version:1,acknowledgeCoverage:true},actor)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'infeasible_schedule');
});
test('sandbox schedules and leave cannot block operational or other sandbox planning',async()=>{
  const sandbox=await store.saveUnit({...input(),name:'Sandbox',config:{...input().config,sandbox:true}},actor),real=await setup(),another=await store.saveUnit({...input(),name:'Other sandbox',config:{...input().config,sandbox:true}},actor);
  const period=future(),start=new Date(Date.parse(period.from)+9*3600000).toISOString(),end=new Date(Date.parse(start)+2*3600000).toISOString();
  const document={...period,shifts:[{id:'same-agent',agentId:'a',start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]}]};
  const publish=async unit=>{const draft=await ops.saveSchedule(unit.id,null,{name:'Shift',document},actor);return ops.publishSchedule(unit.id,draft.id,{version:1,acknowledgeCoverage:true},actor);};
  await publish(sandbox);
  await pool.query("INSERT INTO wfm_requests(id,unit_id,agent_id,kind,status,data,request_key) VALUES($1,$2,'a','time_off','approved',$3,$4)",[randomUUID(),sandbox.id,JSON.stringify({from:start,to:end}),randomUUID()]);
  await publish(real);await publish(another);
  assert.equal((await pool.query('SELECT count(DISTINCT unit_id) FROM wfm_agent_calendar')).rows[0].count,'1');
  assert.equal((await pool.query('SELECT DISTINCT unit_id FROM wfm_agent_calendar')).rows[0].unit_id,real.id);
  await assert.rejects(publish(another),e=>e.code==='infeasible_schedule');
  const otherReal=await store.saveUnit({...input(),name:'Other operational unit'},actor);await assert.rejects(publish(otherReal),e=>e.code==='infeasible_schedule');
});
test('request identity is server-bound and approvals serialize time-off quotas',async()=>{
  const unit=await setup();await assert.rejects(ops.createRequest(unit.id,{kind:'time_off',...future(),commandId:randomUUID()},'outsider'),e=>e.status===404);
  const requests=await Promise.all(['a','b'].map(agent=>ops.createRequest(unit.id,{kind:'time_off',...future(),commandId:randomUUID()},agent)));
  const results=await Promise.allSettled(requests.map(r=>ops.decideRequest(unit.id,r.id,{version:1,status:'approved',reason:'Reviewed'},actor)));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'allowance_exhausted');
});
test('bidding requires eligibility, quota policy review and optimistic bid updates',async()=>{
  const unit=await setup(),round=await ops.saveRound(unit.id,null,{name:'Bidding',kind:'work_plan',...future(),options:[{id:'day',name:'Day',quota:1,workPlanId:'day'}],acknowledgedFairness:true},actor);
  await ops.roundAction(unit.id,round.id,{version:1,action:'open'},actor);
  await assert.rejects(ops.bid(unit.id,round.id,{preferences:['day']},'outsider'),e=>e.status===404);
  await ops.bid(unit.id,round.id,{preferences:['day'],version:0},'a');await ops.bid(unit.id,round.id,{preferences:['day'],version:0},'b');await assert.rejects(ops.bid(unit.id,round.id,{preferences:['day'],version:0},'a'),e=>e.code==='version_conflict');
  await ops.roundAction(unit.id,round.id,{version:2,action:'close'},actor);
  const path=['units',unit.id,'rounds',round.id,'action'],guard=(permission,handler)=>async(req,ctx)=>{assert.equal(permission,'workforce:bidding');return handler(req,ctx,{user:{id:actor},scope:null});};
  const response=await dispatchWfm(new Request('http://localhost/api/contact-center/wfm/'+path.join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:3,action:'preview'})}),{params:Promise.resolve({path})},guard,()=>store);
  assert.equal(response.status,200);const preview=await response.json();assert.equal(preview.apiVersion,1);assert.equal(preview.item.allocations.length,1);assert.equal(preview.item.unassigned.length,1);assert.ok(preview.item.tieBreaker);
  const result=await ops.roundAction(unit.id,round.id,{version:3,action:'finalize'},actor);assert.deepEqual(result.result.allocations,preview.item.allocations);assert.equal(result.result.unassigned.length,1);
});
test('scorecard evidence is idempotent and self reads do not reveal peers',async()=>{
  const unit=await setup(),body={observations:[{agentId:'a',metric:'quality',day:'2026-10-01',value:90,samples:5,source:'QA',externalKey:'qa-1'}]};assert.equal((await ops.recordMetrics(unit.id,body,actor)).inserted,1);assert.equal((await ops.recordMetrics(unit.id,body,actor)).inserted,0);
  const mine=await ops.scorecards(unit.id,{},null,'a');assert.equal(mine.length,1);assert.equal(mine[0].score,100);await assert.rejects(ops.scorecards(unit.id,{},null,'outsider'),e=>e.status===404);
});
test('work-plan bidding stores an effective assignment without changing the default plan or rotation',async()=>{
  const unit=await store.saveUnit({...input(),config:{...input().config,agents:[{...input().config.agents[0],rotationPlanIds:['day']}],workPlans:[...input().config.workPlans,{...input().config.workPlans[0],id:'short',name:'Short',durationMinutes:60}]}},actor),period=future();
  const finalize=async()=>{const round=await ops.saveRound(unit.id,null,{name:'Temporary plan',kind:'work_plan',...period,options:[{id:'short',name:'Short',quota:1,workPlanId:'short'}],acknowledgedFairness:true},actor);await ops.roundAction(unit.id,round.id,{version:1,action:'open'},actor);await ops.bid(unit.id,round.id,{preferences:['short'],version:0},'a');await ops.roundAction(unit.id,round.id,{version:2,action:'close'},actor);await ops.roundAction(unit.id,round.id,{version:3,action:'finalize'},actor);return round;};
  const round=await finalize(),saved=await store.unit(unit.id),agent=saved.config.agents[0];
  assert.equal(agent.workPlanId,'day');assert.deepEqual(agent.rotationPlanIds,['day']);assert.deepEqual(agent.workPlanAssignments,[{...period,workPlanId:'short',roundId:round.id}]);
  await store.saveUnit({...saved,name:'Renamed'},actor,null,unit.id);assert.deepEqual((await store.unit(unit.id)).config.agents[0].workPlanAssignments,agent.workPlanAssignments);
  await assert.rejects(finalize(),e=>e.code==='assignment_conflict');assert.equal((await pool.query('SELECT count(*) FROM wfm_agent_calendar')).rows[0].count,'0');
});
test('decisions that publish schedules require both operation grants and their own scopes',async()=>{
  const unit=await setup(),s=await schedule(unit);await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);
  const a=s.draft.shifts.find(s=>s.agentId==='a'),b=s.draft.shifts.find(s=>s.agentId==='b'&&s.start===a.start);
  const trade=await ops.createRequest(unit.id,{kind:'trade',scheduleId:s.id,shiftId:a.id,targetShiftId:b.id,targetAgentId:'b',commandId:randomUUID()},'a');await ops.selfRequestAction(trade.id,{action:'consent',version:1},'b');
  const round=await ops.saveRound(unit.id,null,{name:'VTO',kind:'opportunity',...future(),options:[{id:'vto',name:'Release',type:'vto',scheduleId:s.id,shiftId:a.id,revision:1,quota:1}],acknowledgedFairness:true},actor);await ops.roundAction(unit.id,round.id,{version:1,action:'open'},actor);
  const opportunity=await ops.createRequest(unit.id,{kind:'opportunity',roundId:round.id,optionId:'vto',commandId:randomUUID()},'a');
  let permissions=new Set(['workforce:requests']),scopes={};
  const guard=(permission,handler)=>async(req,ctx)=>permissions.has(permission)?handler(req,ctx,{user:{id:actor},scope:scopes[permission]||null}):Response.json({error:'Forbidden'},{status:403});
  const decide=(request,status='approved')=>{const path=['units',unit.id,'requests',request.id,'decision'];return dispatchWfm(new Request('http://localhost/api/contact-center/wfm/'+path.join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:request.id===trade.id?2:1,status,reason:'Reviewed'})}),{params:Promise.resolve({path})},guard,()=>store);};
  for(const request of [trade,opportunity])assert.equal((await decide(request)).status,403);
  permissions.add('workforce:publish');scopes={'workforce:publish':{restricted:true,queueIds:['outside']}};assert.equal((await decide(trade)).status,404);
  scopes={'workforce:requests':{restricted:true,queueIds:['outside']}};assert.equal((await decide(trade)).status,404);scopes={};
  await pool.query("UPDATE cc_roles SET permissions='[\"workforce:requests\"]'");assert.equal((await decide(trade)).status,403);
  await pool.query("UPDATE cc_roles SET permissions='[\"workforce:*\"]',scopes='{\"queues\":{\"mode\":\"list\",\"ids\":[\"outside\"]}}'");assert.equal((await decide(trade)).status,403);
  await pool.query("UPDATE cc_roles SET scopes='{}'");assert.equal((await ops.schedule(unit.id,s.id)).published_revision,1);
  permissions.delete('workforce:publish');assert.equal((await decide(opportunity,'denied')).status,200);
  permissions.add('workforce:publish');assert.equal((await decide(trade)).status,200);assert.equal((await ops.schedule(unit.id,s.id)).published_revision,2);
});
test('whole-shift trade requires counterparty consent and atomically republishes a revision',async()=>{
  const unit=await setup(),s=await schedule(unit);await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);
  const a=s.draft.shifts.find(s=>s.agentId==='a'),b=s.draft.shifts.find(s=>s.agentId==='b'&&s.start===a.start);
  const request=await ops.createRequest(unit.id,{kind:'trade',scheduleId:s.id,shiftId:a.id,targetShiftId:b.id,targetAgentId:'b',commandId:randomUUID()},'a');
  await assert.rejects(ops.decideRequest(unit.id,request.id,{status:'approved',version:1,reason:'Review'},actor),e=>e.code==='consent_required');
  await assert.rejects(ops.selfRequestAction(request.id,{action:'consent',version:1},'a'),e=>e.status===403);
  await ops.selfRequestAction(request.id,{action:'consent',version:1},'b');await ops.decideRequest(unit.id,request.id,{status:'approved',version:2,reason:'Both agreed'},actor);
  const updated=await ops.schedule(unit.id,s.id);assert.equal(updated.published_revision,2);assert.equal(updated.draft.shifts.find(s=>s.id===a.id).agentId,'b');
});
test('schedule-set allocation creates a validated draft and an open opportunity cannot exceed quota',async()=>{
  const unit=await setup(),period=future(),start=new Date(Date.parse(period.from)+9*3600000).toISOString(),end=new Date(Date.parse(start)+2*3600000).toISOString(),shift={start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]};
  const round=await ops.saveRound(unit.id,null,{name:'Concrete schedule',kind:'schedule_set',...period,options:[{id:'option',name:'Day',quota:1,shifts:[shift]}],acknowledgedFairness:true},actor);
  await ops.roundAction(unit.id,round.id,{version:1,action:'open'},actor);await ops.bid(unit.id,round.id,{version:0,preferences:['option']},'a');assert.equal((await ops.selfRounds('a'))[0].bid.version,1);
  await ops.roundAction(unit.id,round.id,{version:2,action:'close'},actor);const allocation=await ops.roundAction(unit.id,round.id,{version:3,action:'finalize'},actor);const draft=await ops.schedule(unit.id,allocation.result.schedule.id);assert.equal(draft.published_revision,0);assert.equal(draft.draft.shifts[0].agentId,'a');
  const open=await ops.saveRound(unit.id,null,{name:'Extra shift',kind:'opportunity',...period,options:[{id:'option',name:'Day',quota:1,shift}],acknowledgedFairness:true},actor);await ops.roundAction(unit.id,open.id,{version:1,action:'open'},actor);
  const requests=await Promise.all(['a','b'].map(agent=>ops.createRequest(unit.id,{kind:'opportunity',roundId:open.id,optionId:'option',commandId:randomUUID()},agent)));
  const result=await Promise.allSettled(requests.map(r=>ops.decideRequest(unit.id,r.id,{version:1,status:'approved',reason:'Covered'},actor)));assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(result.find(r=>r.status==='rejected').reason.code,'capacity_exhausted');
});
test('contests snapshot measurable results and recognize ties without exposing peer data to agents',async()=>{
  const unit=await setup();await ops.recordMetrics(unit.id,{observations:['a','b'].map(id=>({agentId:id,metric:'quality',day:'2026-10-02',value:90,samples:5,source:'QA',externalKey:id}))},actor);
  const r=await ops.saveRound(unit.id,null,{name:'Quality recognition',kind:'contest',from:'2026-10-01T00:00:00Z',to:'2026-10-08T00:00:00Z',options:[],metricIds:['quality'],reward:'Recognition badge',acknowledgedFairness:true},actor);
  await ops.roundAction(unit.id,r.id,{version:1,action:'open'},actor);await ops.roundAction(unit.id,r.id,{version:2,action:'close'},actor);const result=await ops.roundAction(unit.id,r.id,{version:3,action:'finalize'},actor);assert.deepEqual(result.result.winners,['a','b']);
  const self=(await ops.selfRounds('a'))[0];assert.equal(self.recognition,'Recognition badge');assert.equal(self.result,undefined);assert.equal(self.data.agentIds,undefined);
});
test('actual API dispatcher supports mobile-shaped self routes, per-operation RBAC and pagination',async()=>{
  const unit=await setup(),permissions=new Set(['workforce:self']);let userId='a';
  const guard=(required,handler)=>async(req,ctx)=>{if(!(Array.isArray(required)?required:[required]).some(p=>permissions.has(p)))return Response.json({error:'Forbidden'},{status:403});return handler(req,ctx,{user:{id:userId},scope:null,can:p=>permissions.has(p)});};
  const call=(path,method='GET',body)=>dispatchWfm(new Request('http://localhost/api/contact-center/wfm/'+path,{method,headers:{Authorization:'Bearer controlled-test',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}),{params:Promise.resolve({path:path.split('?')[0].split('/')})},guard,()=>store);
  assert.equal((await call('units')).status,403);assert.equal((await call('me/units')).status,200);
  const response=await call('me/requests','POST',{unitId:unit.id,agentId:'b',kind:'preference',preferredStart:600,commandId:randomUUID()});assert.equal(response.status,201);assert.equal((await response.json()).item.agent_id,'a');
  permissions.add('workforce:read');const listed=await (await call('units?pageSize=1')).json();assert.equal(listed.apiVersion,1);assert.equal(listed.pagination.pageSize,1);
  assert.equal((await call(`units/${unit.id}/forecasts`,'POST',{})).status,403);
});
test('job authors can cancel with only their operation grant and cannot borrow another operation scope',async()=>{
  const unit=await setup();
  let userId=actor,permissions=new Set(),operationScopes={};
  const guard=(required,handler)=>async(req,ctx)=>{
    if(!(Array.isArray(required)?required:[required]).some(p=>permissions.has(p)))return Response.json({error:'Forbidden'},{status:403});
    return handler(req,ctx,{user:{id:userId},can:p=>permissions.has(p),scope:Array.isArray(required)?null:operationScopes[required]||null});
  };
  const cancel=id=>dispatchWfm(new Request(`http://localhost/api/contact-center/wfm/units/${unit.id}/jobs/${id}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),{params:Promise.resolve({path:['units',unit.id,'jobs',id,'cancel']})},guard,()=>store);
  for(const [kind,permission] of [['import','workforce:import'],['native_history','workforce:import'],['sample','workforce:import'],['forecast','workforce:forecast'],['schedule','workforce:schedule']]){
    const job=await store.enqueue(unit.id,{jobKind:'import',rows:[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}],commandId:randomUUID()},actor);
    await pool.query('UPDATE wfm_jobs SET kind=$2 WHERE id=$1',[job.id,kind]);
    permissions=new Set(['workforce:configure']);assert.equal((await cancel(job.id)).status,403);
    permissions=new Set([permission]);userId='other';assert.equal((await cancel(job.id)).status,403);userId=actor;
    permissions.add(permission==='workforce:import'?'workforce:forecast':'workforce:import');operationScopes={[permission]:{restricted:true,queueIds:['outside']}};
    assert.equal((await cancel(job.id)).status,404,'another operation grant must not widen job scope');
    permissions=new Set([permission]);operationScopes={};assert.equal((await cancel(job.id)).status,200);
    assert.equal((await pool.query('SELECT status FROM wfm_jobs WHERE id=$1',[job.id])).rows[0].status,'canceled');
  }
});
test('native ingestion counts queue visits and completed handling in the correct interval',async()=>{
  const unit=await setup(),id=randomUUID();await pool.query("INSERT INTO acd_work_items VALUES($1,'voice','inbound','{\"support\":2}','{}')",[id]);await pool.query("INSERT INTO acd_segments VALUES($1,'queue_wait','q','2026-09-01T08:01Z',NULL,'2026-09-01T08:02Z',NULL),($1,'agent','q','2026-09-01T08:02Z','2026-09-01T08:02Z','2026-09-01T08:10Z','2026-09-01T08:11Z')",[id]);
  const result=await nativeHistory(pool,unit,{from:'2026-09-01T08:00:00Z',to:'2026-09-01T08:30:00Z'});assert.equal(result.validation.valid,true);assert.equal(result.facts[0].offered,1);assert.equal(result.facts[0].handled,1);assert.equal(result.facts[0].handleSeconds,540);assert.equal(result.facts[1].offered,0);
});
test('route snapshots preserve historical skills after a work item changes queues or requirements',async()=>{
  const value=input();value.config.groups.push({...value.config.groups[0],id:'advanced',name:'Advanced',skills:{support:4}});const unit=await store.saveUnit(value,actor),id=randomUUID();
  await pool.query("INSERT INTO acd_work_items VALUES($1,'voice','inbound','{\"support\":2}','{}')",[id]);
  await pool.query("INSERT INTO acd_segments(work_item_id,kind,queue_id,started_at) VALUES($1,'queue_wait','q','2026-09-02T08:00:00Z')",[id]);
  await pool.query("UPDATE acd_work_items SET required_skills='{\"support\":4}' WHERE id=$1",[id]);
  await pool.query("INSERT INTO acd_segments(work_item_id,kind,queue_id,started_at) VALUES($1,'queue_wait','q','2026-09-02T08:15:00Z')",[id]);
  const result=await nativeHistory(pool,unit,{from:'2026-09-02T08:00:00Z',to:'2026-09-02T08:30:00Z'});assert.equal(result.facts.filter(f=>f.groupId==='voice').reduce((s,f)=>s+f.offered,0),1);assert.equal(result.facts.filter(f=>f.groupId==='advanced').reduce((s,f)=>s+f.offered,0),1);
});
test('scheduled ingestion is durable, deduplicated and stops after authorization revocation',async()=>{
  const unit=await setup(),source=await integrations.saveSource(unit.id,null,{name:'Daily',enabled:true,cadenceHours:24,initialDays:1},actor);
  assert.equal(await queueDueSources(pool,{authorize:async()=>true}),1);assert.equal(await queueDueSources(pool,{authorize:async()=>true}),0);
  const job=(await pool.query('SELECT * FROM wfm_jobs WHERE unit_id=$1',[unit.id])).rows[0];assert.equal(job.input.sourceId,source.id);const result=await runNextJob(pool,{jobId:job.id});assert.equal(result.status,'completed');assert.ok((await integrations.sources(unit.id))[0].last_to);
  await pool.query("UPDATE wfm_sources SET next_run_at=now()-interval '1 second' WHERE id=$1",[source.id]);assert.equal(await queueDueSources(pool,{authorize:async()=>false}),0);assert.equal((await integrations.sources(unit.id))[0].enabled,false);
});
test('HR leave balances are idempotent, private and debited from paid work-plan minutes',async()=>{
  const unit=await setup(),balance={agentId:'a',remainingMinutes:120,asOf:'2026-10-01T00:00:00Z',source:'HR',externalKey:'balance-1'};
  assert.equal((await integrations.importBalances(unit.id,{balances:[balance]},actor)).inserted,1);assert.equal((await integrations.importBalances(unit.id,{balances:[balance]},actor)).inserted,0);
  await assert.rejects(integrations.importBalances(unit.id,{balances:[{...balance,remainingMinutes:90}]},actor),e=>e.code==='idempotency_conflict');
  const period=future(),from=new Date(Date.parse(period.from)+9*3600000).toISOString(),to=new Date(Date.parse(from)+2*3600000).toISOString(),r=await ops.createRequest(unit.id,{kind:'time_off',from,to,commandId:randomUUID()},'a');await ops.decideRequest(unit.id,r.id,{version:1,status:'approved',reason:'HR reviewed'},actor);
  assert.equal((await integrations.balances(unit.id,null,'a'))[0].availableMinutes,0);assert.equal((await integrations.balances(unit.id,null,'b')).length,0);
  const next=await ops.createRequest(unit.id,{kind:'time_off',from:new Date(Date.parse(from)+86400000).toISOString(),to:new Date(Date.parse(to)+86400000).toISOString(),commandId:randomUUID()},'a');await assert.rejects(ops.decideRequest(unit.id,next.id,{version:1,status:'approved',reason:'Reviewed'},actor),e=>e.code==='insufficient_leave_balance');
});
test('up-to-date sources wait for the next interval without starving other due sources',async()=>{
  const unit=await setup(),available=new Date(Math.floor(Date.now()/900000)*900000).toISOString();
  const sources=[];
  for(let i=0;i<6;i++){
    const source=await integrations.saveSource(unit.id,null,{name:'Source '+i,enabled:true,cadenceHours:1,initialDays:1},actor);sources.push(source);
    await pool.query("UPDATE wfm_sources SET last_to=$2,next_run_at=now()-interval '2 minutes'+make_interval(secs=>$3) WHERE id=$1",[source.id,i<5?available:new Date(Date.parse(available)-900000).toISOString(),i]);
  }
  assert.equal(await queueDueSources(pool),0);
  const current=(await pool.query('SELECT next_run_at FROM wfm_sources WHERE id=ANY($1::uuid[])',[sources.slice(0,5).map(s=>s.id)])).rows;
  assert.ok(current.every(s=>s.next_run_at.toISOString()===new Date(Date.parse(available)+900000).toISOString()));
  assert.equal(await queueDueSources(pool),1,'the sixth source is no longer blocked by current sources');
  assert.equal((await pool.query('SELECT input FROM wfm_jobs')).rows[0].input.sourceId,sources[5].id);
});
test('activity placement checks attendees and resources, then stays draft until publication',async()=>{
  const unit=await store.saveUnit({...input(),config:{...input().config,activityResources:[{id:'room',name:'Coaching room',capacity:1}]}},actor),s=await schedule(unit),shift=s.draft.shifts[0],from=shift.start,to=new Date(Date.parse(from)+1800000).toISOString();
  await assert.rejects(ops.activity(unit.id,s.id,{version:s.version,from,to,activity:'training',agentIds:['a','b'],resourceIds:['room']},actor),e=>e.code==='infeasible_activity');
  const saved=await ops.activity(unit.id,s.id,{version:s.version,from,to,activity:'coaching',agentIds:['a'],resourceIds:['room']},actor);assert.equal(saved.version,s.version+1);assert.equal((await ops.selfSchedule('a',future())).length,0);
  await ops.publishSchedule(unit.id,s.id,{version:saved.version,acknowledgeCoverage:true},actor);assert.ok((await ops.selfSchedule('a',future())).some(a=>a.activity==='coaching'));
});

test('VTO removes only the offered published shift and respects its owner and revision',async()=>{
  const unit=await setup(),s=await schedule(unit);await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);const shift=s.draft.shifts.find(s=>s.agentId==='a');
  const round=await ops.saveRound(unit.id,null,{name:'Voluntary time off',kind:'opportunity',...future(),options:[{id:'vto',name:'Release shift',type:'vto',scheduleId:s.id,shiftId:shift.id,revision:1,quota:1}],acknowledgedFairness:true},actor);await ops.roundAction(unit.id,round.id,{version:1,action:'open'},actor);
  const request=await ops.createRequest(unit.id,{kind:'opportunity',roundId:round.id,optionId:'vto',commandId:randomUUID()},'a');
  await assert.rejects(ops.decideRequest(unit.id,request.id,{version:1,status:'approved',reason:'Review'},actor),e=>e.code==='coverage_gap'&&e.details.uncoveredMinutes>0);
  const unchanged=await ops.schedule(unit.id,s.id);assert.equal(unchanged.published_revision,1);assert.equal(unchanged.draft.shifts.length,s.draft.shifts.length);
  assert.equal((await pool.query('SELECT status FROM wfm_requests WHERE id=$1',[request.id])).rows[0].status,'pending');assert.equal((await pool.query('SELECT data FROM wfm_rounds WHERE id=$1',[round.id])).rows[0].data.options[0].quota,1);
  await ops.decideRequest(unit.id,request.id,{version:1,status:'approved',reason:'Coverage gap reviewed',acknowledgeCoverage:true},actor);
  assert.equal((await pool.query('SELECT decision FROM wfm_requests WHERE id=$1',[request.id])).rows[0].decision.acknowledgedCoverage,true);
  const updated=await ops.schedule(unit.id,s.id);assert.equal(updated.published_revision,2);assert.equal(updated.draft.shifts.length,s.draft.shifts.length-1);assert.ok(!(await ops.selfSchedule('a',future())).some(r=>r.data.shiftId===shift.id));assert.equal((await ops.revision(unit.id,s.id,1)).document.shifts.length,s.draft.shifts.length);
});
test('trade discovery is self-bound, and availability cannot invalidate published work',async()=>{
  const unit=await setup(),s=await schedule(unit);await ops.publishSchedule(unit.id,s.id,{version:s.version,acknowledgeCoverage:true},actor);const shift=s.draft.shifts.find(s=>s.agentId==='a');
  const candidates=await ops.tradeCandidates('a',{unitId:unit.id,scheduleId:s.id,shiftId:shift.id});assert.ok(candidates.length);assert.ok(candidates.every(c=>c.agentId==='b'&&!c.activities));await assert.rejects(ops.tradeCandidates('b',{unitId:unit.id,scheduleId:s.id,shiftId:shift.id}),e=>e.status===400);
  const request=await ops.createRequest(unit.id,{kind:'availability',from:'2028-01-01T00:00:00Z',to:'2028-01-02T00:00:00Z',commandId:randomUUID()},'a');await assert.rejects(ops.decideRequest(unit.id,request.id,{version:1,status:'approved',reason:'Reviewed'},actor),e=>e.code==='published_shift_conflict');
  assert.equal((await ops.selfRequests('a',{page:100,pageSize:1})).pagination.total,1);
});
test('trade discovery finds a feasible candidate after more than 200 unavailable shifts',async()=>{
  const earlyIds=Array.from({length:201},(_,i)=>'trade-early-'+i),period=future(),first=new Date(Date.parse(period.from)+9*3600000).toISOString(),second=new Date(Date.parse(first)+86400000).toISOString(),end=start=>new Date(Date.parse(start)+2*3600000).toISOString();
  await pool.query("INSERT INTO users(id,username,active,skills,preferred_languages) SELECT id,id,true,'{}',ARRAY['en'] FROM unnest($1::text[]) id",[earlyIds]);
  try {
    const unit=await store.saveUnit({...input(),config:{...input().config,agents:[...earlyIds.map(id=>({id,workPlanId:'day',availability:[{from:first,to:end(first)}]})),...['a','b'].map(id=>({id,workPlanId:'day',availability:[{from:second,to:end(second)}]}))]}},actor);
    const shift=(agentId,start)=>({id:agentId,agentId,start,end:end(start),activities:[{start,end:end(start),activity:'training'}]});
    const draft=await ops.saveSchedule(unit.id,null,{name:'Large published schedule',document:{...period,shifts:[...earlyIds.map(id=>shift(id,first)),shift('a',second),shift('b',second)]}},actor);
    await ops.publishSchedule(unit.id,draft.id,{version:1},actor);
    const candidates=await ops.tradeCandidates('a',{unitId:unit.id,scheduleId:draft.id,shiftId:'a'});
    assert.deepEqual(candidates.map(c=>c.agentId),['b']);assert.equal(candidates[0].shiftId,'b');
  } finally { await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[earlyIds]); }
});
test('an in-flight canceled computation cannot commit its output',async()=>{
  const unit=await setup(),rows=[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}],job=await store.enqueue(unit.id,{jobKind:'import',rows,commandId:randomUUID()},actor);
  const result=await runNextJob(pool,{jobId:job.id,inlineCompute:async payload=>{await store.cancelJob(unit.id,job.id,actor);return validateHistory(payload.input,payload.unit);}});assert.equal(result.status,'canceled');assert.equal((await pool.query('SELECT count(*) FROM wfm_datasets')).rows[0].count,'0');
});
test('optional leaderboard shares only opted-in pseudonyms and sufficient evidence',async()=>{
  const unit=await setup();await store.saveUnit({...unit,config:{...unit.config,engagement:{...unit.config.engagement,publicRanking:true}}},actor,null,unit.id);
  await ops.recordMetrics(unit.id,{observations:['a','b'].map(agentId=>({agentId,metric:'quality',day:'2026-10-01',value:90,samples:5,source:'QA',externalKey:agentId}))},actor);
  assert.equal((await ops.leaderboard(unit.id,'a')).length,0);await ops.engagementPreferences(unit.id,'a',{version:0,optIn:true,displayName:'Blue owl'});const board=await ops.leaderboard(unit.id,'b');assert.deepEqual(board,[{rank:1,displayName:'Blue owl',score:100,me:false}]);await ops.engagementPreferences(unit.id,'a',{version:1,optIn:false,displayName:'Blue owl'});assert.equal((await ops.leaderboard(unit.id,'b')).length,0);
});
test('native queue backlog and service cohorts retain their interval meaning',async()=>{
  const unit=await setup(),id=randomUUID();await pool.query("INSERT INTO acd_work_items VALUES($1,'voice','inbound','{\"support\":2}','{}')",[id]);await pool.query("INSERT INTO acd_segments(work_item_id,kind,queue_id,started_at,ended_at,answered_at,outcome) VALUES($1,'queue_wait','q','2026-09-03T08:14:50Z','2026-09-03T08:15:05Z','2026-09-03T08:15:05Z','answered')",[id]);
  const result=await nativeHistory(pool,unit,{from:'2026-09-03T08:00:00Z',to:'2026-09-03T08:30:00Z'});assert.equal(result.facts[0].backlog,1);assert.equal(result.facts[1].backlog,0);assert.equal(result.facts[0].serviceMetrics.withinTarget,1);assert.equal(result.facts[0].serviceMetrics.answered,1);
});
test('retention preview is stable, requires the exact reviewed set and preserves committed history',async()=>{
  const unit=await setup(),rows=[{interval_start_utc:'2026-01-01T00:00:00Z',group_id:'voice',offered_count:0}],job=await store.enqueue(unit.id,{jobKind:'import',rows,commandId:randomUUID()},actor);await runNextJob(pool,{jobId:job.id});await pool.query("UPDATE wfm_jobs SET created_at='2025-01-01' WHERE id=$1",[job.id]);
  const before='2025-12-01T00:00:00Z',preview=await ops.retention(unit.id,{before},actor);assert.equal(preview.counts.jobs,1);assert.equal(preview.previewHash,(await ops.retention(unit.id,{before},actor)).previewHash);await assert.rejects(ops.retention(unit.id,{before,apply:true,previewHash:'stale'},actor),e=>e.code==='version_conflict');await ops.retention(unit.id,{before,apply:true,previewHash:preview.previewHash},actor);assert.equal((await pool.query('SELECT count(*) FROM wfm_datasets')).rows[0].count,'1');
});

test('a single workload group cannot silently absorb different routing requirements',async()=>{
  const unit=await setup(),id=randomUUID();await pool.query("INSERT INTO acd_work_items VALUES($1,'voice','inbound','{\"support\":4}','{}')",[id]);await pool.query("INSERT INTO acd_segments(work_item_id,kind,queue_id,started_at) VALUES($1,'queue_wait','q','2026-09-04T08:00:00Z')",[id]);
  await assert.rejects(nativeHistory(pool,unit,{from:'2026-09-04T08:00:00Z',to:'2026-09-04T08:15:00Z'}),e=>e.code==='unmapped_native_routes');
});

test('read-only directory and dashboard respect unit scope without configure permission',async()=>{
  const unit=await setup(),scope={restricted:true,queueIds:['q'],agentIds:['a','b']};
  assert.deepEqual((await store.directory(unit.id,scope)).agents.map(a=>a.name),['Alice Agent','Bob Agent']);
  await assert.rejects(store.directory(unit.id,{restricted:true,queueIds:['other']}),e=>e.status===404);
  const guard=(required,handler)=>async(req,ctx)=>required==='workforce:read'?handler(req,ctx,{user:{id:'reader'},scope,can:p=>p==='workforce:read'}):Response.json({error:'Forbidden'},{status:403});
  for(const path of ['dashboard',`units/${unit.id}/directory`]){
    const response=await dispatchWfm(new Request('http://localhost/api/contact-center/wfm/'+path),{params:Promise.resolve({path:path.split('/')})},guard,()=>store);assert.equal(response.status,200);const data=await response.json();assert.equal(data.apiVersion,1);if(path==='dashboard')assert.equal(data.totals.units,1);
  }
});
test('a mixed queue/campaign role retains its Workforce queue scope without widening other axes',async()=>{
  const unit=await setup();
  for(const [scopes,allowed] of [
    [{queues:{mode:'list',ids:['q']},campaigns:{mode:'list',ids:['dialer-campaign']}},true],
    [{queues:{mode:'list',ids:['outside']},campaigns:{mode:'list',ids:['dialer-campaign']}},false],
    [{campaigns:{mode:'list',ids:['dialer-campaign']}},false],
    [{queues:{mode:'list',ids:['q']},campaigns:{mode:'list',ids:['dialer-campaign']},channels:{mode:'list',ids:['chat']}},false]
  ]){await pool.query('UPDATE cc_roles SET scopes=$1',[JSON.stringify(scopes)]);assert.equal(await authorizeWfmOperation(pool,actor,unit,'workforce:read'),allowed);}
});
test('configuration catalog excludes campaign-only grants and intersects agent/team restrictions',async()=>{
  const campaign={restricted:true,campaignIds:['dialer-only']};
  const hidden=await store.catalog(campaign);assert.deepEqual(hidden,{queues:[],agents:[],skills:[],channels:[]});
  const allowed=await store.catalog({restricted:true,campaignIds:['dialer-only'],queueIds:['q'],agentIds:['a','b'],teamAgentIds:['a'],channels:['voice']});
  assert.deepEqual(allowed.queues.map(q=>q.id),['q']);assert.deepEqual(allowed.agents.map(a=>a.id),['a']);assert.deepEqual(allowed.channels,['voice']);
  const union=await store.catalog({restricted:true,clauses:[campaign,{restricted:true,queueIds:['q'],agentIds:['b']}]});assert.deepEqual(union.agents.map(a=>a.id),['b']);
});
test('simulation evidence is sandbox-only and never contaminates operational analytics or directory',async()=>{
  const {createAnalytics}=await import('../lib/wfm/analytics.mjs'),{readAgents}=await import('../lib/wfm/store.mjs');
  const real=await setup(),demo=await store.saveUnit({...input(),name:'Demo',config:{...input().config,sandbox:true}},actor);
  const data={agents:[{id:'a',name:'Simulated Alice',active:true}],facts:[{at:'2026-11-01T09:00:00.000Z',groupId:'voice',offered:15}],activities:[{agent_id:'a',activity:'on_queue',group_id:'voice',starts_at:'2026-11-01T09:00:00.000Z',ends_at:'2026-11-01T09:15:00.000Z',data:{paid:true}}],statuses:[{user_id:'a',status:'available',started_at:'2026-11-01T09:00:00.000Z',ended_at:'2026-11-01T09:15:00.000Z'}]};
  for(const unit of [real,demo])await pool.query('INSERT INTO wfm_simulations(unit_id,data) VALUES($1,$2)',[unit.id,JSON.stringify(data)]);
  assert.equal((await store.directory(demo.id)).agents[0].name,'Simulated Alice');assert.equal((await store.directory(real.id)).agents[0].name,'Alice Agent');assert.equal((await readAgents(pool,real)).length,2);
  const analytics=createAnalytics(store),period={from:'2026-11-01T09:00:00.000Z',to:'2026-11-01T09:15:00.000Z'};
  const actual=await analytics.intraday(demo.id,period);assert.equal(actual.intervals[0].actual,15);assert.equal(actual.intervals[0].scheduled,1);assert.match(actual.source,/Simulated/);
  assert.equal((await analytics.report(demo.id,period)).adherence.rows[0].adherence,100);assert.equal((await analytics.report(real.id,period)).simulated,false);assert.equal((await analytics.report(real.id,period)).adherence.rows.length,0);
});
