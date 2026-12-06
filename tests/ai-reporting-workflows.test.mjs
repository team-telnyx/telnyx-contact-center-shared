import {test,beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {init} from 'echarts';
import {readDotEnvPostgres} from './helpers/acd-test-db.mjs';
import {ensureAiReportingSchema} from '../lib/ai-reporting/schema.mjs';
import {defaultSpec,defaultDatasetSpec,parseSpec} from '../lib/ai-reporting/spec.mjs';
import {VISUALIZATIONS,visualizationReason} from '../lib/ai-reporting/visualizations.mjs';
import {chartOptions,staticChartKind} from '../lib/ai-reporting/charts.mjs';
import {reportHtml,dataset} from '../lib/ai-reporting/exports.mjs';
import {saveReport,scopeDigest,readRun,createRun,readReport} from '../lib/ai-reporting/store.mjs';
import {reportingAccess} from '../lib/ai-reporting/access.mjs';
import {replaceShares,openShared,listShared} from '../lib/ai-reporting/sharing.mjs';
import {saveSchedule,scheduleAction,scheduleTimes,enqueueDueSchedules} from '../lib/ai-reporting/schedules.mjs';
import {enqueueJob,claimJob,performJob,readJob,cancelJob,downloadArtifact,listJobs} from '../lib/ai-reporting/jobs.mjs';
import {executeReport} from '../lib/ai-reporting/execute.mjs';
import {emptyScopes} from '../lib/authz/permissions.mjs';
import {UNRESTRICTED,resolveScope} from '../lib/authz/scope.mjs';
import {can} from '../lib/authz/effective.mjs';
import {loadRoute} from './helpers/route-harness.mjs';
process.env.AUTHZ_BUS='off';
const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host));
const schema='ai_reporting_workflows_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1});
await admin.query(`CREATE SCHEMA ${schema}`);
const pool=new pg.Pool({...config,options:`-c search_path=${schema} -c timezone=UTC`,max:8});
// Exercise the real dispatcher and PostgreSQL services, replacing only its
// process-global pool so the HTTP contract stays inside this isolated schema.
const dependencies={'../postgres.mjs':{getPostgresPool:()=>pool}};
for(const file of ['business-catalog','business-data','business-access','spec','data','acd-data','store','planner','sharing','schedules','jobs','access','operational-data','operational-catalog','templates'])
 dependencies['./'+file+'.mjs']=await import('../lib/ai-reporting/'+file+'.mjs');
const {dispatchReporting}=await loadRoute('lib/ai-reporting/api.mjs',dependencies);
async function requestApi(path,body,method=body?'POST':'GET'){
 const authorize=async permission=>{const a=await reportingAccess(pool,'owner',permission);return {user:a.user,can:p=>can(a.access,p),scope:await resolveScope(pool,a.user,a.access,permission)};};
 return dispatchReporting(new Request('http://localhost/api/contact-center/ai-reporting/'+path,{method,...(body?{body:JSON.stringify(body)}:{})}),{params:Promise.resolve({path:path.split('/')})},await authorize('reports:read'),authorize);
}
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await pool.query(`CREATE TABLE users(id text PRIMARY KEY,username text,first_name text,last_name text,agent_groups text[] DEFAULT '{}',roles text[] DEFAULT '{reader}',active boolean DEFAULT true);
 CREATE TABLE cc_roles(id text PRIMARY KEY,name text,description text,is_system boolean,origin text,permissions text[],scopes jsonb,updated_at timestamptz);
 CREATE TABLE agent_groups(id text PRIMARY KEY,name text);
 CREATE TABLE cc_agent_status_intervals(user_id text,status text,status_type text,started_at timestamptz,ended_at timestamptz);
 CREATE TABLE acd_agent_state(agent_id text,workflow_state text,presence text,manual_status text,status_id text,status_started_at timestamptz);
 CREATE TABLE cc_user_statuses(id text,type text);
 CREATE TABLE cc_queues(id text PRIMARY KEY,name text);
 CREATE TABLE cc_queue_user_assignments(queue_id text,user_id text,enabled boolean);
 CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,terminal_at timestamptz);
 CREATE TABLE acd_segments(id uuid PRIMARY KEY,work_item_id uuid,seq int,kind text,queue_id text,agent_id text,started_at timestamptz,ended_at timestamptz,outcome text);
 CREATE TABLE acd_sla_measurements(id uuid PRIMARY KEY,work_item_id uuid,segment_id uuid,queue_id text,channel text,service_agent_id text,started_at timestamptz,deadline_at timestamptz,served_at timestamptz,policy jsonb,excluded_reason text);
 INSERT INTO users(id,username,agent_groups,roles) VALUES('owner','Owner','{one}','{owner}'),('viewer','Viewer','{two}','{reader}'),('a','Alice','{one}','{reader}'),('b','Bob','{two}','{reader}'),('stranger','Stranger','{}','{reader}');
 INSERT INTO agent_groups VALUES('one','Team One'),('two','Team Two');`);
await ensureAiReportingSchema(pool);
const hash=scopeDigest(UNRESTRICTED);
const spec=()=>({...defaultSpec('UTC'),title:'Workflow acceptance',period:'custom',fromDate:'2026-11-02',toDateExclusive:'2026-11-03'});
const relative=()=>({...spec(),period:'last_week',fromDate:undefined,toDateExclusive:undefined});
beforeEach(async()=>{
 await pool.query('TRUNCATE cc_ai_reporting_artifacts,cc_ai_reporting_jobs,cc_ai_reporting_schedules,cc_ai_reporting_shares,cc_ai_reporting_report_revisions,cc_ai_reporting_reports,cc_ai_reporting_runs,cc_ai_reporting_plans,cc_agent_status_intervals,cc_roles');
 await pool.query("UPDATE users SET active=true; UPDATE users SET agent_groups='{two}' WHERE id='viewer'; UPDATE users SET roles='{owner}' WHERE id='owner'");
 await pool.query("INSERT INTO cc_roles(id,name,permissions,scopes) VALUES('owner','Owner','{screen:supervisor.ai-reporting,reports:*}',$1),('reader','Reader','{screen:supervisor.ai-reporting,reports:read,reports:create,reports:export}',$2)",[emptyScopes(),{...emptyScopes(),teams:{mode:'own'}}]);
 await pool.query("INSERT INTO cc_agent_status_intervals VALUES('a','Available','active','2026-11-02','2026-11-03'),('b','Busy','active','2026-11-02','2026-11-03')");
});
const report=async(input=spec())=>saveReport(pool,'owner',{spec:input,messages:[{role:'user',content:'Private conversation'}]},hash);
const job=async(input=spec(),owner='owner',scope=hash)=>enqueueJob(pool,owner,scope,{kind:'run',spec:input,requestId:randomUUID()});
const schedule=async()=>{const r=await report(relative());return saveSchedule(pool,'owner',hash,{reportId:r.id,reportVersion:1,cadence:'weekly',timezone:'Europe/Warsaw',localTime:'08:00',weekday:1,formats:[],enabled:true});};

test('recipient API retains active supervisors without agent history when read and share are unrestricted',async()=>{
 const response=await requestApi('recipients');assert.equal(response.status,200);
 const value=await response.json();assert.ok(value.users.some(u=>u.id==='viewer'));assert.ok(value.users.some(u=>u.id==='owner'));
 const r=await report();const shared=await requestApi('reports/'+r.id+'/shares',{version:1,shares:[{kind:'user',subject_id:'viewer'}]});assert.equal(shared.status,200);
 await pool.query("UPDATE users SET active=false WHERE id='viewer'");
 assert.ok(!(await (await requestApi('recipients')).json()).users.some(u=>u.id==='viewer'));
});
test('delete API intersects operation scope for explicit agents, teams and saved snapshots before any mutation',async()=>{
 const outside=await report({...spec(),agentIds:['b']}),outsideTeam=await report({...spec(),teamIds:['two']}),inside=await report({...spec(),agentIds:['a']});
 const run=await createRun(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash:hash,spec:spec(),requestId:randomUUID()});
 const snapshot=await saveReport(pool,'owner',{spec:spec(),runId:run.runId},hash);
 await pool.query("UPDATE cc_roles SET permissions='{screen:supervisor.ai-reporting,reports:read,reports:create}' WHERE id='owner'");
 await pool.query("INSERT INTO cc_roles(id,name,permissions,scopes) VALUES('deleter','Team deletion','{reports:delete}',$1)",[{...emptyScopes(),teams:{mode:'list',ids:['one']}}]);
 await pool.query("UPDATE users SET roles='{owner,deleter}' WHERE id='owner'");
 for(const r of [outside,outsideTeam,snapshot]){
  const response=await requestApi('reports/'+r.id+'/delete',{version:1});assert.equal(response.status,403,await response.text());
  assert.equal((await readReport(pool,r.id,'owner',hash)).version,1);
 }
 assert.equal((await requestApi('reports/'+inside.id+'/delete',{version:2})).status,409);
 assert.equal((await requestApi('reports/'+inside.id,{version:1},'DELETE')).status,200);
 await assert.rejects(readReport(pool,inside.id,'owner',hash),e=>e.status===404);
});

test('shared definitions omit private conversation and snapshots; recipients execute within their own scope',async()=>{
 const r=await report();await replaceShares(pool,r.id,'owner',hash,{version:1,shares:[{kind:'user',subject_id:'viewer'}]},UNRESTRICTED);
 const viewer=await reportingAccess(pool,'viewer'),shared=await openShared(pool,r.id,'viewer',viewer.scope);
 assert.deepEqual(shared.report.messages,[]);assert.equal(shared.result,null);assert.equal(shared.report.shared,true);
 const result=await executeReport(pool,shared.report.spec,viewer.scope);assert.deepEqual(result.sourceAgentIds,['b']);
 assert.equal((await listShared(pool,'viewer')).reports.length,1);
 await assert.rejects(openShared(pool,r.id,'stranger',UNRESTRICTED),e=>e.status===404);
 await assert.rejects(saveReport(pool,'viewer',{id:r.id,version:1,spec:spec()},viewer.scopeHash),e=>e.status===409);
 await replaceShares(pool,r.id,'owner',hash,{version:1,shares:[]},UNRESTRICTED);
 await assert.rejects(openShared(pool,r.id,'viewer',viewer.scope),e=>e.status===404);
});
test('team shares use live membership; fixed unauthorized filters and owner revocation fail closed',async()=>{
 const r=await report();await replaceShares(pool,r.id,'owner',hash,{version:1,shares:[{kind:'team',subject_id:'two'}]},UNRESTRICTED);
 await openShared(pool,r.id,'viewer',(await reportingAccess(pool,'viewer')).scope);
 await pool.query("UPDATE users SET agent_groups='{}' WHERE id='viewer'");
 await assert.rejects(openShared(pool,r.id,'viewer',UNRESTRICTED),e=>e.status===404);
 await pool.query("UPDATE users SET agent_groups='{two}' WHERE id='viewer'");
 await saveReport(pool,'owner',{id:r.id,version:1,spec:{...spec(),agentIds:['a']}},hash);
 await assert.rejects(openShared(pool,r.id,'viewer',(await reportingAccess(pool,'viewer')).scope),e=>e.status===403);
 await pool.query("UPDATE users SET active=false WHERE id='owner'");
 await assert.rejects(openShared(pool,r.id,'viewer',UNRESTRICTED),e=>e.status===403);
});
test('scheduled wall clock handles DST gaps, repeated times and exclusive next occurrence',async()=>{
 const daily={cadence:'daily',timezone:'Europe/Warsaw',localTime:'02:30',weekday:1};
 assert.equal((await scheduleTimes(pool,daily,new Date('2026-03-28T23:00Z'))).next.toISOString(),'2026-03-29T01:30:00.000Z');
 assert.equal((await scheduleTimes(pool,daily,new Date('2026-10-24T23:00Z'))).next.toISOString(),'2026-10-25T01:30:00.000Z');
 assert.equal((await scheduleTimes(pool,daily,new Date('2026-10-25T01:30Z'))).next.toISOString(),'2026-10-26T01:30:00.000Z');
});
test('schedules reject unavailable export scopes on create, update and resume before changing stored configuration',async()=>{
 const outside=await report({...relative(),agentIds:['b']}),inside=await report({...relative(),agentIds:['a']});
 const body=r=>({reportId:r.id,reportVersion:1,cadence:'daily',timezone:'UTC',localTime:'08:00',weekday:1,formats:['csv'],enabled:true});
 const existing=await saveSchedule(pool,'owner',hash,body(outside));
 await scheduleAction(pool,existing.id,'owner',hash,{version:1,action:'pause'});
 await pool.query("UPDATE cc_roles SET permissions='{screen:supervisor.ai-reporting,reports:read,reports:create,reports:schedule}' WHERE id='owner'");
 await pool.query("INSERT INTO cc_roles(id,name,permissions,scopes) VALUES('exporter','Team export','{reports:export}',$1)",[{...emptyScopes(),teams:{mode:'list',ids:['one']}}]);
 await pool.query("UPDATE users SET roles='{owner,exporter}' WHERE id='owner'");
 await assert.rejects(saveSchedule(pool,'owner',hash,body(outside)),e=>e.status===403);
 await assert.rejects(saveSchedule(pool,'owner',hash,{...body(outside),id:existing.id,version:2}),e=>e.status===403);
 await assert.rejects(scheduleAction(pool,existing.id,'owner',hash,{version:2,action:'resume'}),e=>e.status===403);
 const rows=(await pool.query('SELECT version,enabled FROM cc_ai_reporting_schedules')).rows;assert.deepEqual(rows,[{version:2,enabled:false}]);
 assert.equal((await saveSchedule(pool,'owner',hash,body(inside))).enabled,true);
 assert.equal((await saveSchedule(pool,'owner',hash,{...body(outside),formats:[]})).enabled,true);
});
test('two schedulers enqueue one latest missed occurrence and retain a pinned definition version',async()=>{
 const s=await schedule();await pool.query("UPDATE cc_ai_reporting_schedules SET next_at='2026-10-01' WHERE id=$1",[s.id]);
 await saveReport(pool,'owner',{id:s.report_id,version:1,spec:{...relative(),title:'Changed later'}},hash);
 const now=new Date('2026-11-11T12:00Z');await Promise.all([enqueueDueSchedules(pool,now),enqueueDueSchedules(pool,now)]);
 const rows=(await pool.query('SELECT * FROM cc_ai_reporting_jobs')).rows;assert.equal(rows.length,1);assert.equal(rows[0].spec.title,'Workflow acceptance');
 assert.equal(rows[0].scheduled_for.toISOString(),'2026-11-09T07:00:00.000Z');
 assert.ok((await pool.query('SELECT next_at FROM cc_ai_reporting_schedules')).rows[0].next_at>now);
});
test('pause and delete cancel pending schedule jobs; stale actions cannot change schedules',async()=>{
 const s=await schedule();await pool.query("UPDATE cc_ai_reporting_schedules SET next_at='2026-10-01' WHERE id=$1",[s.id]);await enqueueDueSchedules(pool);
 await assert.rejects(scheduleAction(pool,s.id,'owner',hash,{version:2,action:'pause'}),e=>e.status===409);
 await scheduleAction(pool,s.id,'owner',hash,{version:1,action:'pause'});assert.equal((await pool.query('SELECT state FROM cc_ai_reporting_jobs')).rows[0].state,'cancelled');
 await scheduleAction(pool,s.id,'owner',hash,{version:2,action:'resume'});
 await pool.query("UPDATE cc_ai_reporting_schedules SET next_at='2026-10-01'");await enqueueDueSchedules(pool,new Date('2026-11-18T12:00Z'));
 await scheduleAction(pool,s.id,'owner',hash,{version:3,action:'delete'});
 assert.ok((await pool.query('SELECT state FROM cc_ai_reporting_jobs')).rows.every(r=>r.state==='cancelled'));
});
test('revoked scheduler permissions disable schedules without producing work',async()=>{
 await schedule();await pool.query("UPDATE cc_ai_reporting_schedules SET next_at='2026-10-01'");await pool.query("UPDATE cc_roles SET permissions='{screen:supervisor.ai-reporting,reports:read}' WHERE id='owner'");
 await enqueueDueSchedules(pool);assert.equal((await pool.query('SELECT enabled FROM cc_ai_reporting_schedules')).rows[0].enabled,false);assert.equal((await pool.query('SELECT * FROM cc_ai_reporting_jobs')).rowCount,0);
});
test('background enqueue is idempotent, private and bounded; claims limit global concurrency',async()=>{
 const request={kind:'run',spec:spec(),requestId:randomUUID()},a=await enqueueJob(pool,'owner',hash,request);assert.equal((await enqueueJob(pool,'owner',hash,request)).id,a.id);
 await assert.rejects(enqueueJob(pool,'owner',hash,{...request,spec:{...spec(),title:'Changed'}}),e=>e.status===409);
 await assert.rejects(readJob(pool,a.id,'viewer',hash),e=>e.status===404);
 for(let i=0;i<3;i++)await job();await assert.rejects(job(),e=>e.status===429);
 const claims=await Promise.all([claimJob(pool),claimJob(pool),claimJob(pool)]);assert.equal(claims.filter(Boolean).length,2);assert.equal(new Set(claims.filter(Boolean).map(c=>c.id)).size,2);
});
test('job execution stores one immutable result; export artifacts expire and obey current permission',async()=>{
 await job();const claimed=await claimJob(pool);assert.equal(await performJob(pool,claimed.id,claimed.lease_token),true);
 const r=await readRun(pool,claimed.id,'owner',hash);assert.equal(r.totals.available,86400);assert.equal(r.totals.busy,86400);
 assert.equal(await performJob(pool,claimed.id,claimed.lease_token),false);
 const ex=await enqueueJob(pool,'owner',hash,{kind:'export',runId:r.runId,format:'csv',requestId:randomUUID()});const c=await claimJob(pool);await performJob(pool,c.id,c.lease_token);
 assert.match((await downloadArtifact(pool,ex.id,'csv','owner',hash)).bytes.toString(),/86400/);
 await pool.query("UPDATE cc_roles SET permissions='{screen:supervisor.ai-reporting,reports:read}' WHERE id='owner'");await assert.rejects(downloadArtifact(pool,ex.id,'csv','owner',hash),e=>e.status===403);
 await pool.query("UPDATE cc_roles SET permissions='{screen:supervisor.ai-reporting,reports:*}' WHERE id='owner'");await pool.query("UPDATE cc_ai_reporting_artifacts SET expires_at=now()-interval '1 second'");await assert.rejects(downloadArtifact(pool,ex.id,'csv','owner',hash),e=>e.status===404);
});
test('revocation during queued or active work prevents result publication',async()=>{
 await job();const c=await claimJob(pool);await pool.query("UPDATE users SET active=false WHERE id='owner'");assert.equal(await performJob(pool,c.id,c.lease_token),false);assert.equal((await readJob(pool,c.id,'owner',hash)).state,'failed');
 await pool.query("UPDATE users SET active=true WHERE id='owner'");await job();const d=await claimJob(pool);
 assert.equal(await performJob(pool,d.id,d.lease_token,{execute:async(...args)=>{const r=await executeReport(...args);await pool.query("UPDATE users SET active=false WHERE id='owner'");return r;}}),false);
 assert.equal((await pool.query('SELECT * FROM cc_ai_reporting_runs')).rowCount,0);
});
test('cancellation and expired lease fencing prevent stale workers from publishing',async()=>{
 const a=await job();await cancelJob(pool,a.id,'owner',hash);assert.equal(await claimJob(pool),null);
 await job();const c=await claimJob(pool);await pool.query("UPDATE cc_ai_reporting_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[c.id]);const d=await claimJob(pool);assert.equal(d.id,c.id);assert.notEqual(d.lease_token,c.lease_token);assert.equal(d.attempts,2);
 assert.equal(await performJob(pool,c.id,c.lease_token),false);
 const completed=await performJob(pool,d.id,d.lease_token,{execute:async(...args)=>{const r=await executeReport(...args);await cancelJob(pool,d.id,'owner',hash);return r;}});
 assert.equal(completed,false);assert.equal((await readJob(pool,d.id,'owner',hash)).state,'cancelled');assert.equal((await pool.query('SELECT * FROM cc_ai_reporting_runs')).rowCount,0);
});
test('large background reports exceed synchronous group limit and keep every row in CSV',async()=>{
 await pool.query("INSERT INTO users(id,username,roles) SELECT 'load-'||n,'Load '||n,'{reader}' FROM generate_series(1,40)n");
 const input={...spec(),fromDate:'2026-01-01',toDateExclusive:'2026-11-01',groupBy:'agent_day'};
 await pool.query("INSERT INTO cc_agent_status_intervals SELECT id,'Available','active','2026-01-01'::timestamptz,'2026-11-01'::timestamptz FROM users WHERE id LIKE 'load-%'");
 try{
 await assert.rejects(executeReport(pool,input,UNRESTRICTED),e=>e.status===422);
 const r=await executeReport(pool,input,UNRESTRICTED,new Date(),{background:true});assert.equal(r.rows.length,42*304);assert.equal(dataset(r).rows.length,r.rows.length);
 }finally{await pool.query("DELETE FROM cc_agent_status_intervals WHERE user_id LIKE 'load-%'");await pool.query("DELETE FROM users WHERE id LIKE 'load-%'");}
});
test('background execution reads more than 200,000 source intervals without truncating evidence',async()=>{
 await pool.query("INSERT INTO cc_agent_status_intervals SELECT 'a','Available','active','2026-11-02T00:00Z'::timestamptz+n*interval '1 second','2026-11-02T00:00Z'::timestamptz+(n+1)*interval '1 second' FROM generate_series(0,200000)n");
 const input={...spec(),agentIds:['a'],toDateExclusive:'2026-11-05',groupBy:'day'};
 await assert.rejects(executeReport(pool,input,UNRESTRICTED),e=>e.status===422);
 const r=await executeReport(pool,input,UNRESTRICTED,new Date(),{background:true});assert.equal(r.totals.available,200001);assert.equal(r.rows.length,3);assert.equal(r.totals.unknown,3*86400-200001);
});
test('every accepted visualization renders static SVG for every dataset and preserves table data',async()=>{
 const fixture=await executeReport(pool,{...spec(),groupBy:'day'},UNRESTRICTED);
 assert.ok(fixture.rows.length > 0);
 assert.equal(VISUALIZATIONS.length,24);
 for(const type of ['agent_time','queue_traffic','sla'])for(const v of VISUALIZATIONS){
  const s={...defaultDatasetSpec(type),groupBy:'day',charts:[v.id]};if(visualizationReason(s,v.id))continue;parseSpec(s);
  const r=type==='agent_time'?{...fixture,spec:{...fixture.spec,...s}}:{...fixture,spec:s,rows:[{key:'x',date:'2026-11-02',queue:'Queue',...Object.fromEntries(s.metrics.map((m,i)=>[m,i+1]))}],totals:{...Object.fromEntries(s.metrics.map((m,i)=>[m,i+1])),slaPct:80,coveragePct:100}};
  if(['table','pivot'].includes(v.id))continue;const chart=init(null,null,{renderer:'svg',ssr:true,width:1040,height:440});try{chart.setOption(chartOptions(r,staticChartKind(v.id)));assert.match(chart.renderToSVGString(),/<svg/);}finally{chart.dispose();}
  assert.ok(reportHtml(r,v.id).includes('Report data'));
 }
 assert.throws(()=>parseSpec({...spec(),metrics:['busy'],charts:['scatter3d']}));
 assert.throws(()=>parseSpec({...spec(),groupBy:'agent',charts:['calendar']}));
});
test('percent stacks normalize selected measures per group and keep empty groups null',()=>{
 const r={spec:{...spec(),metrics:['available','busy'],charts:['normalizedBar']},rows:[{available:3600,busy:10800},{available:0,busy:0}],totals:{available:3600,busy:10800}};
 const o=chartOptions(r,'normalizedBar');assert.deepEqual(o.series.map(s=>s.data),[[25,null],[75,null]]);
 assert.equal(chartOptions({...r,spec:{...r.spec,charts:['bar3d']}},'bar3d').series[0].type,'bar3D');
});
