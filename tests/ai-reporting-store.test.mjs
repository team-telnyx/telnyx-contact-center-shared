import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readDotEnvPostgres } from './helpers/acd-test-db.mjs';
import { ensureAiReportingSchema } from '../lib/ai-reporting/schema.mjs';
import { executeAgentTime, resolveWindow } from '../lib/ai-reporting/data.mjs';
import { createRun, readRun, saveReport, digest, scopeDigest, listRuns, listRevisions, readRevision, readReport } from '../lib/ai-reporting/store.mjs';
import { executeReport } from '../lib/ai-reporting/execute.mjs';
import { comparisonData } from '../lib/ai-reporting/comparison.mjs';
import { planReport } from '../lib/ai-reporting/planner.mjs';
import { defaultSpec } from '../lib/ai-reporting/spec.mjs';
import { UNRESTRICTED } from '../lib/authz/scope.mjs';
import {loadRoute} from './helpers/route-harness.mjs';
process.env.AUTHZ_BUS='off';
const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host));
const schema='ai_reporting_test_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1,connectionTimeoutMillis:3000});
await admin.query(`CREATE SCHEMA ${schema}`);
const pool=new pg.Pool({...config,options:`-c search_path=${schema}`,max:4,connectionTimeoutMillis:3000});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await pool.query(`CREATE TABLE users(id text PRIMARY KEY,username text,first_name text,last_name text,agent_groups text[] DEFAULT '{}');
CREATE TABLE agent_groups(id text PRIMARY KEY,name text);
CREATE TABLE cc_agent_status_intervals(user_id text,status text,status_type text,started_at timestamptz,ended_at timestamptz);
CREATE TABLE acd_agent_state(agent_id text,workflow_state text,presence text,manual_status text,status_id text,status_started_at timestamptz);
CREATE TABLE cc_user_statuses(id text,type text);
CREATE TABLE app_settings(id text,cc_settings jsonb);
CREATE TABLE cc_queues(id text PRIMARY KEY,name text);
CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,terminal_at timestamptz,queue_id text,created_at timestamptz,direction text,state text);
CREATE TABLE acd_segments(id uuid PRIMARY KEY,work_item_id uuid,seq int,kind text,queue_id text,agent_id text,started_at timestamptz,ended_at timestamptz,outcome text,answered_at timestamptz,wrapup_ended_at timestamptz);
CREATE TABLE acd_offers(id uuid,work_item_id uuid,agent_id text,created_at timestamptz,terminal_at timestamptz,state text);
CREATE TABLE acd_sla_measurements(id uuid PRIMARY KEY,work_item_id uuid,segment_id uuid,queue_id text,channel text,service_agent_id text,started_at timestamptz,deadline_at timestamptz,served_at timestamptz,policy jsonb,excluded_reason text);
INSERT INTO users VALUES('a','alice','Alice','Agent','{team}'),('b','bob','Bob','Agent','{}'),('owner','owner','Owner','Test','{}');
INSERT INTO agent_groups VALUES('team','Support');
INSERT INTO app_settings VALUES('default','{"ai_default_model":"controlled-test-model"}');`);
await ensureAiReportingSchema(pool);await ensureAiReportingSchema(pool);
const spec=()=>({...defaultSpec('UTC'),period:'custom',fromDate:'2026-11-02',toDateExclusive:'2026-11-03'});
beforeEach(async()=>{
  await pool.query(`TRUNCATE cc_ai_reporting_artifacts,cc_ai_reporting_jobs,cc_ai_reporting_schedules,cc_ai_reporting_shares,cc_ai_reporting_report_revisions,cc_ai_reporting_reports,cc_ai_reporting_runs,cc_ai_reporting_plans,cc_agent_status_intervals,acd_agent_state;
INSERT INTO cc_agent_status_intervals VALUES
('a','Offline','active','2026-11-02 00:00Z','2026-11-02 09:00Z'),
('a','Available','active','2026-11-02 09:00Z','2026-11-02 10:00Z'),
('a','Busy','active','2026-11-02 10:00Z','2026-11-02 10:30Z'),
('a','Wrapup','break','2026-11-02 10:30Z','2026-11-02 10:45Z'),
('a','Lunch','break','2026-11-02 10:45Z','2026-11-02 11:00Z'),
('a','Available','active','2026-11-02 11:00Z','2026-11-02 17:00Z'),
('a','Offline','active','2026-11-02 17:00Z','2026-11-03 00:00Z'),
('b','Available','active','2026-11-02 00:00Z','2026-11-03 00:00Z');`);
});
test('PostgreSQL report reconciles seven hours availability, half-hour Busy and quarter-hour ACW/break',async()=>{
 const r=await executeAgentTime(pool,{...spec(),agentIds:['a']},UNRESTRICTED);
 assert.equal(r.totals.available,25200);assert.equal(r.totals.busy,1800);assert.equal(r.totals.wrapup,900);assert.equal(r.totals.break,900);assert.equal(r.totals.loggedInSeconds,28800);assert.equal(r.totals.coveragePct,100);
});
test('DST local calendar days contain 25 or 23 hours, without UTC bucket drift',async()=>{
 for(const [date,end,hours] of [['2026-10-25','2026-10-26',25],['2026-03-29','2026-03-30',23]]){
 const r=await executeAgentTime(pool,{...spec(),timezone:'Europe/Warsaw',fromDate:date,toDateExclusive:end,agentIds:['a'],groupBy:'day'},UNRESTRICTED);
 assert.equal(r.totals.elapsedSeconds,hours*3600);assert.equal(r.rows[0].date,date);assert.equal(r.totals.unknown,hours*3600);
 }
});
test('relative dates resolve to previous complete local week',async()=>{
 const w=await resolveWindow(pool,defaultSpec('Europe/Warsaw'),new Date('2026-11-11T12:00Z'));
 assert.equal(w.from,'2026-11-01T23:00:00.000Z');assert.equal(w.to,'2026-11-08T23:00:00.000Z');
});
test('open status clips to execution time and future part is not counted unknown',async()=>{
 await pool.query("INSERT INTO acd_agent_state VALUES('a','idle','online','Available',null,'2026-11-03 00:00Z')");
 const r=await executeAgentTime(pool,{...spec(),fromDate:'2026-11-03',toDateExclusive:'2026-11-04',agentIds:['a']},UNRESTRICTED,new Date('2026-11-03T12:00Z'));
 assert.equal(r.totals.available,43200);assert.equal(r.totals.unknown,0);assert.equal(r.coverage.openIntervals,1);
});
test('agent and current-team scope applies before reading any source intervals',async()=>{
 const scope={restricted:true,agentIds:['a'],selfId:null};
 const r=await executeAgentTime(pool,spec(),scope);assert.deepEqual(r.sourceAgentIds,['a']);
 await assert.rejects(executeAgentTime(pool,{...spec(),agentIds:['b']},scope),e=>e.status===403);
 const team=await executeAgentTime(pool,{...spec(),teamIds:['team']},UNRESTRICTED);assert.deepEqual(team.sourceAgentIds,['a']);
});
test('stored run is immutable, idempotent and rejects a changed scope or owner',async()=>{
 const args={owner:'owner',scope:UNRESTRICTED,scopeHash:digest(UNRESTRICTED),spec:spec(),requestId:randomUUID()};
 const first=await createRun(pool,args);await pool.query('DELETE FROM cc_agent_status_intervals');
 assert.deepEqual(await createRun(pool,args),first);assert.deepEqual(await readRun(pool,first.runId,'owner',args.scopeHash),first);
 await assert.rejects(readRun(pool,first.runId,'a',args.scopeHash),e=>e.status===404);
 await assert.rejects(readRun(pool,first.runId,'owner','changed'),e=>e.status===403);
 await assert.rejects(createRun(pool,{...args,spec:{...spec(),title:'Different'}}),e=>e.status===409);
});
test('save/reload preserves report, snapshot and conversation; stale version cannot overwrite',async()=>{
 const scopeHash=digest(UNRESTRICTED),run=await createRun(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash,spec:spec(),requestId:randomUUID()});
 const body={spec:run.spec,runId:run.runId,messages:[{role:'user',content:'Last week'}]};
 const doc=await saveReport(pool,'owner',body,scopeHash);assert.equal(doc.run_id,run.runId);assert.equal(doc.messages[0].content,'Last week');
 const changed=await saveReport(pool,'owner',{...body,id:doc.id,version:doc.version},scopeHash);assert.equal(changed.version,2);
 await assert.rejects(saveReport(pool,'owner',{...body,id:doc.id,version:1},scopeHash),e=>e.status===409);
 await assert.rejects(saveReport(pool,'owner',{...body,spec:{...body.spec,title:'Unrun change'}},scopeHash),e=>e.status===409);
});
test('revocation during execution prevents a completed run from being stored',async()=>{
 await assert.rejects(createRun(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash:'scope',spec:spec(),requestId:randomUUID(),reauthorize:async()=>{throw Object.assign(new Error('Revoked'),{status:403});}}),e=>e.status===403);
 assert.equal((await pool.query('SELECT state FROM cc_ai_reporting_runs')).rows[0].state,'failed');
});
test('planner contract receives only scoped labels and replays an idempotent completion',async()=>{
 let calls=0;
 const input={owner:'owner',scope:{restricted:true,agentIds:['a']},scopeHash:'scope',spec:spec(),question:'Group by day',messages:[],requestId:randomUUID()};
 const options={request:async(path,{body})=>{calls++;assert.equal(path,'/ai/chat/completions');assert.equal(body.model,'controlled-test-model');assert.equal(body.enable_thinking,false);assert.ok(!body.messages[1].content.includes('Bob Agent'));return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'report',message:'Grouped by day.',spec:{...spec(),groupBy:'day'}})}}],usage:{prompt_tokens:40,completion_tokens:30}};}};
 const result=await planReport(pool,input,options);assert.equal(result.spec.groupBy,'day');assert.deepEqual(await planReport(pool,input,options),result);assert.equal(calls,1);
});
test('planner errors and malicious measures do not create a report execution',async()=>{
 const input={owner:'owner',scope:UNRESTRICTED,scopeHash:'scope',spec:spec(),question:'Show data',requestId:randomUUID()};
 await assert.rejects(planReport(pool,input,{request:async()=>({choices:[{finish_reason:'length',message:{content:'{}'}}]})}),e=>e.status===502);
 assert.equal((await pool.query('SELECT count(*)::int n FROM cc_ai_reporting_runs')).rows[0].n,0);
});
test('catalog HTTP and AI planning remain available when another operational dataset exceeds its catalog bound',async()=>{
 const workId=randomUUID();
 await pool.query("INSERT INTO acd_work_items(id,channel,created_at,terminal_at,direction,state) VALUES($1,'voice','2026-11-02T10:00Z','2026-11-02T10:10Z','inbound','completed')",[workId]);
 await pool.query(`INSERT INTO acd_segments(id,work_item_id,seq,kind,agent_id,started_at,ended_at)
 SELECT gen_random_uuid(),$1,n,'agent','catalog-agent-'||n,'2026-11-02T10:00Z','2026-11-02T10:10Z' FROM generate_series(1,5001) n`,[workId]);
 try{
  const deps={'../postgres.mjs':{getPostgresPool:()=>pool}};
  for(const file of ['business-catalog','business-data','business-access','spec','data','acd-data','store','planner','sharing','schedules','jobs','access','operational-data','operational-catalog','templates'])deps['./'+file+'.mjs']=await import('../lib/ai-reporting/'+file+'.mjs');
  const {dispatchReporting}=await loadRoute('lib/ai-reporting/api.mjs',deps);
  const response=await dispatchReporting(new Request('http://localhost/catalog?timezone=UTC'),{params:Promise.resolve({path:['catalog']})},{user:{id:'owner'},scope:UNRESTRICTED,can:()=>true},async()=>{throw Error('Unexpected authorization call');});
  assert.equal(response.status,200);const catalog=await response.json();assert.ok(catalog.datasets.some(d=>d.id==='agent_time'));assert.ok(catalog.datasets.some(d=>d.id==='queue_traffic'));assert.ok(!catalog.datasets.some(d=>d.id==='agent_handling'));assert.ok(!catalog.templates.some(t=>t.spec.dataset==='agent_handling'));
  const result=await planReport(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash:'scope',spec:spec(),question:'Group agent time by day',requestId:randomUUID()},{request:async(_path,{body})=>{
   const context=JSON.parse(body.messages[1].content);assert.ok(!context.operationalCatalog.agent_handling);assert.ok(!context.operationalMetrics.agent_handling);assert.ok(!context.operationalDatasets.some(d=>d.id==='agent_handling'));
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'report',message:'Agent time by day.',spec:{...spec(),groupBy:'day'}})}}]};
  }});assert.equal(result.spec.groupBy,'day');
 }finally{await pool.query('DELETE FROM acd_segments WHERE work_item_id=$1',[workId]);await pool.query('DELETE FROM acd_work_items WHERE id=$1',[workId]);}
});
async function baselineDay() {
 await pool.query(`INSERT INTO cc_agent_status_intervals VALUES
 ('a','Available','active','2026-11-01 00:00Z','2026-11-01 12:00Z'),
 ('a','Offline','active','2026-11-01 12:00Z','2026-11-02 00:00Z')`);
}
const comparisonInput=()=>({...spec(),agentIds:['a'],groupBy:'agent_day',comparison:{period:'previous_period'}});
test('comparison aligns ordinal dates, calculates exact deltas and keeps zero-baseline percentages null',async()=>{
 await baselineDay();const r=await executeReport(pool,comparisonInput(),UNRESTRICTED);
 assert.equal(r.comparison.baseline.window.fromDate,'2026-11-01');assert.equal(r.comparison.rows.length,1);
 assert.equal(r.comparison.rows[0].date,'2026-11-02');assert.equal(r.comparison.rows[0].baselineDate,'2026-11-01');
 assert.equal(r.comparison.totals.available.delta,-18000);assert.equal(r.comparison.totals.available.changePct,100*(-18000)/43200);
 assert.equal(r.comparison.totals.busy.baseline,0);assert.equal(r.comparison.totals.busy.changePct,null);
 assert.equal(r.comparison.totals.coveragePct.delta,0);assert.equal(r.comparison.totals.coveragePct.changePct,null);
 assert.ok(comparisonData(r).rows.some(row=>row[7]===-18000));
});
test('incomplete evidence suppresses status changes but preserves observed values and coverage comparison',async()=>{
 await pool.query("INSERT INTO cc_agent_status_intervals VALUES('a','Available','active','2026-11-01 00:00Z','2026-11-01 01:00Z')");
 const r=await executeReport(pool,comparisonInput(),UNRESTRICTED);
 assert.equal(r.comparison.totals.available.current,25200);assert.equal(r.comparison.totals.available.baseline,3600);
 assert.equal(r.comparison.totals.available.delta,null);assert.equal(r.comparison.totals.available.status,'incomplete');assert.ok(r.comparison.totals.coveragePct.delta>90);
});
test('comparison uses complete local calendar periods across DST and rejects partial or overlapping ranges',async()=>{
 await pool.query("INSERT INTO cc_agent_status_intervals VALUES('a','Available','active','2026-10-23 22:00Z','2026-10-25 23:00Z')");
 const input={...comparisonInput(),timezone:'Europe/Warsaw',fromDate:'2026-10-25',toDateExclusive:'2026-10-26'};
 const r=await executeReport(pool,input,UNRESTRICTED);assert.equal(r.totals.available,25*3600);assert.equal(r.comparison.baseline.totals.available,24*3600);assert.equal(r.comparison.totals.available.delta,3600);
 for(const comparison of [{period:'custom',fromDate:'2026-10-24',toDateExclusive:'2026-10-26'},{period:'custom',fromDate:'2026-10-25',toDateExclusive:'2026-10-26'}])await assert.rejects(executeReport(pool,{...input,comparison},UNRESTRICTED),e=>e.status===400);
 await assert.rejects(executeReport(pool,input,UNRESTRICTED,new Date('2026-10-25T12:00Z')),e=>e.status===400);
});
test('both periods share one repeatable-read snapshot despite an intervening source update',async()=>{
 await baselineDay();let changed=false,begins=0;
 const instrumented={connect:async()=>{const db=await pool.connect();return {release:()=>db.release(),query:async(sql,values)=>{
   if(sql.startsWith('BEGIN'))begins++;
   const r=await db.query(sql,values);
   if(!changed&&sql.includes('min(started_at) first')){changed=true;await pool.query("DELETE FROM cc_agent_status_intervals WHERE started_at<'2026-11-02'");}
   return r;
 }};}};
 const r=await executeReport(instrumented,comparisonInput(),UNRESTRICTED);
 assert.equal(begins,1);assert.equal(changed,true);assert.equal(r.comparison.baseline.totals.available,43200);
 assert.equal((await pool.query("SELECT count(*)::int n FROM cc_agent_status_intervals WHERE started_at<'2026-11-02'")).rows[0].n,0);
});
test('saved revisions are immutable, restore is additive, and concurrent updates cannot overwrite',async()=>{
 const scopeHash='scope',first=await saveReport(pool,'owner',{spec:spec(),messages:[{role:'user',content:'Original'}]},scopeHash);
 const writes=await Promise.allSettled([1,2].map(n=>saveReport(pool,'owner',{id:first.id,version:1,spec:{...spec(),title:'Edit '+n},messages:[]},scopeHash)));
 assert.equal(writes.filter(x=>x.status==='fulfilled').length,1);assert.equal(writes.find(x=>x.status==='rejected').reason.status,409);
 const {revision}=await readRevision(pool,first.id,1,'owner',scopeHash);
 const restored=await saveReport(pool,'owner',{id:first.id,version:2,spec:revision.spec,messages:revision.messages,runId:revision.run_id},scopeHash,{restoredFrom:1});
 assert.equal(restored.version,3);assert.equal(restored.messages[0].content,'Original');
 const versions=await listRevisions(pool,first.id,'owner',scopeHash);assert.deepEqual(versions.revisions.map(r=>r.version),[3,2,1]);assert.equal(versions.revisions[0].restored_from,1);
 assert.equal((await readRevision(pool,first.id,1,'owner',scopeHash)).revision.title,first.title);
 await assert.rejects(readRevision(pool,first.id,1,'a',scopeHash),e=>e.status===404);await assert.rejects(listRevisions(pool,first.id,'owner','new-scope'),e=>e.status===403);
});
test('a failed revision insert rolls back the report head and schema upgrades preserve only known history',async()=>{
 const first=await saveReport(pool,'owner',{spec:spec(),messages:[]},'scope');
 const failing={...pool,connect:async()=>{const db=await pool.connect();return {release:()=>db.release(),query:async(sql,values)=>{
   if(sql.includes('INSERT INTO cc_ai_reporting_report_revisions')&&values[1]===2)throw new Error('Controlled revision write failure');return db.query(sql,values);
 }};}};
 await assert.rejects(saveReport(failing,'owner',{id:first.id,version:1,spec:{...spec(),title:'Must roll back'}},'scope'));
 assert.equal((await readReport(pool,first.id,'owner','scope')).version,1);assert.equal((await listRevisions(pool,first.id,'owner','scope')).revisions.length,1);
 await pool.query('DELETE FROM cc_ai_reporting_report_revisions');await pool.query('UPDATE cc_ai_reporting_reports SET version=7');await ensureAiReportingSchema(pool);await ensureAiReportingSchema(pool);
 assert.deepEqual((await listRevisions(pool,first.id,'owner','scope')).revisions.map(r=>r.version),[7]);
});
test('run history pagination preserves microsecond timestamp ties and excludes other owners and scopes',async()=>{
 for(let i=0;i<35;i++)await pool.query("INSERT INTO cc_ai_reporting_runs(id,owner_id,request_id,request_hash,scope_hash,state,spec,created_at) VALUES($1,'owner',$1,'hash','scope','failed',$2,'2026-11-02 10:00:00.123456Z')",[randomUUID(),spec()]);
 const first=await listRuns(pool,'owner','scope'),next=await listRuns(pool,'owner','scope',first.next);
 assert.equal(first.runs.length,30);assert.equal(next.runs.length,5);assert.equal(new Set([...first.runs,...next.runs].map(r=>r.id)).size,35);assert.equal(next.next,null);
 assert.deepEqual((await listRuns(pool,'a','scope')).runs,[]);assert.deepEqual((await listRuns(pool,'owner','changed')).runs,[]);
 await assert.rejects(listRuns(pool,'a','scope',first.next),e=>e.status===404);
});

test('report deletion checks owner and version, removes revisions and retains immutable run history',async()=>{
 const {deleteReport}=await import('../lib/ai-reporting/store.mjs');
 // Reuse the isolated fixture's persisted owner and an ordinary definition.
 const owner=(await pool.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0].id;
 const definition=defaultSpec('UTC'),hash=scopeDigest(UNRESTRICTED);
 const run=await createRun(pool,{owner,scope:UNRESTRICTED,scopeHash:hash,spec:definition,requestId:randomUUID()});
 const report=await saveReport(pool,owner,{spec:definition,messages:[],runId:run.runId},hash);
 await assert.rejects(deleteReport(pool,report.id,'not-owner',1),e=>e.status===404);
 await assert.rejects(deleteReport(pool,report.id,owner,2),e=>e.status===409);
 await deleteReport(pool,report.id,owner,1);assert.equal((await readRun(pool,run.runId,owner,hash)).runId,run.runId);assert.equal((await pool.query('SELECT count(*)::int n FROM cc_ai_reporting_report_revisions WHERE report_id=$1',[report.id])).rows[0].n,0);
});
