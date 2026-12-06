import {test,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import * as XLSX from 'xlsx';
import {init} from 'echarts';
import {readDotEnvPostgres} from './helpers/acd-test-db.mjs';
import {executeReport} from '../lib/ai-reporting/execute.mjs';
import {readOperationalCatalog,readAvailableOperationalCatalogs} from '../lib/ai-reporting/operational-data.mjs';
import {defaultDatasetSpec,parseSpec,metricsFor,DATASETS} from '../lib/ai-reporting/spec.mjs';
import {reportTemplates} from '../lib/ai-reporting/templates.mjs';
import {dataset,exportReport,reportHtml} from '../lib/ai-reporting/exports.mjs';
import {chartOptions,staticChartKind} from '../lib/ai-reporting/charts.mjs';
import {VISUALIZATIONS,visualizationReason} from '../lib/ai-reporting/visualizations.mjs';
import {UNRESTRICTED} from '../lib/authz/scope.mjs';
import {ensureAiReportingSchema} from '../lib/ai-reporting/schema.mjs';
import {createRun,readRun,saveReport,scopeDigest} from '../lib/ai-reporting/store.mjs';

const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host));
const schema='ai_reporting_operational_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1});
await admin.query(`CREATE SCHEMA ${schema}`);const pool=new pg.Pool({...config,max:4,options:`-c search_path=${schema}`});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await pool.query(`CREATE TABLE users(id text PRIMARY KEY,username text,first_name text,last_name text,agent_groups text[] DEFAULT '{}');
 CREATE TABLE agent_groups(id text PRIMARY KEY,name text);CREATE TABLE cc_queues(id text PRIMARY KEY,name text);
 CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,direction text,queue_id text,state text,created_at timestamptz,terminal_at timestamptz);
 CREATE TABLE acd_segments(id uuid PRIMARY KEY,work_item_id uuid,seq int,kind text,queue_id text,agent_id text,started_at timestamptz,answered_at timestamptz,ended_at timestamptz,wrapup_ended_at timestamptz);
 CREATE TABLE acd_offers(id uuid PRIMARY KEY,work_item_id uuid,agent_id text,created_at timestamptz,state text,terminal_at timestamptz);
 CREATE TABLE acd_events(id bigserial PRIMARY KEY,work_item_id uuid,agent_id text,type text,occurred_at timestamptz,payload jsonb);
 INSERT INTO users VALUES('a','=Alice','Alice','Agent','{t1}'),('b','Bob','Bob','Agent','{t2}'),('owner','Owner','Owner','Test','{}');
 INSERT INTO agent_groups VALUES('t1','First team'),('t2','Second team');INSERT INTO cc_queues VALUES('q1','First queue'),('q2','Second queue');
 CREATE INDEX seg_work ON acd_segments(work_item_id);`);
await ensureAiReportingSchema(pool);
beforeEach(async()=>pool.query('TRUNCATE cc_ai_reporting_artifacts,cc_ai_reporting_jobs,cc_ai_reporting_schedules,cc_ai_reporting_shares,cc_ai_reporting_report_revisions,cc_ai_reporting_reports,cc_ai_reporting_runs,cc_ai_reporting_plans,acd_events,acd_offers,acd_segments,acd_work_items'));
const now=new Date('2026-11-11T12:00Z');
const spec=id=>({...defaultDatasetSpec(id,'UTC'),period:'custom',fromDate:'2026-11-02',toDateExclusive:'2026-11-03'});
async function work({channel='voice',direction='inbound',queue='q1',state='completed',created='2026-11-02T10:00Z',end='2026-11-02T10:10Z'}={}){const id=randomUUID();await pool.query('INSERT INTO acd_work_items VALUES($1,$2,$3,$4,$5,$6,$7)',[id,channel,direction,queue,state,created,end]);return id;}
async function segment(w,{seq=1,kind='agent',queue='q1',agent='a',start='2026-11-02T10:00Z',answer='2026-11-02T10:01Z',end='2026-11-02T10:10Z',wrapup='2026-11-02T10:12Z'}={}){const id=randomUUID();await pool.query('INSERT INTO acd_segments VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,w,seq,kind,queue,agent,start,answer,end,wrapup]);return id;}
async function offer(w,{agent='a',state='accepted',created='2026-11-02T10:00:05Z',end=null,accepted=null}={}){const id=randomUUID();await pool.query('INSERT INTO acd_offers VALUES($1,$2,$3,$4,$5,$6)',[id,w,agent,created,state,end]);if(accepted)await pool.query("INSERT INTO acd_events(work_item_id,agent_id,type,occurred_at,payload) VALUES($1,$2,'offer_accepted',$3,$4)",[w,agent,accepted,{offer_id:id}]);return id;}
const run=(id,patch={},scope=UNRESTRICTED)=>executeReport(pool,{...spec(id),...patch},scope,now);
const queueScope=q=>({restricted:true,queueIds:[q],teamAgentIds:[],selfId:null,channels:['voice']});

test('all registered datasets and complete templates validate; incompatible operations are rejected',()=>{
 assert.equal(DATASETS.length,23);assert.equal(reportTemplates().length,64);assert.equal(new Set(reportTemplates().map(t=>t.id)).size,64);
 for(const t of reportTemplates())assert.deepEqual(parseSpec(t.spec),t.spec);
 for(const patch of [{queueIds:['q1']},{agentIds:['a']},{groupBy:'queue'},{metrics:['segmentSeconds']},{sql:'select *'}])assert.throws(()=>parseSpec({...spec('interaction_outcomes'),...patch}));
 assert.throws(()=>parseSpec({...spec('agent_handling'),charts:['stackedBar']}));
 assert.throws(()=>parseSpec({...spec('routing_offers'),directions:['external']}));
});
test('an oversized operational catalog cannot disable unrelated datasets and unexpected database failures remain visible',async()=>{
 const w=await work();
 await pool.query(`INSERT INTO acd_segments(id,work_item_id,seq,kind,queue_id,agent_id,started_at,ended_at)
 SELECT gen_random_uuid(),$1,n,'agent','q1','catalog-agent-'||n,'2026-11-02T10:00Z','2026-11-02T10:10Z' FROM generate_series(1,5001) n`,[w]);
 await assert.rejects(readOperationalCatalog(pool,UNRESTRICTED,'agent_handling'),e=>e.status===422);
 const catalogs=await readAvailableOperationalCatalogs(pool,UNRESTRICTED);assert.ok(!catalogs.agent_handling);assert.equal(catalogs.interaction_outcomes.records,1);assert.equal(catalogs.routing_offers.records,0);
 await assert.rejects(readAvailableOperationalCatalogs({query:async()=>{throw Error('Controlled database failure');}},UNRESTRICTED),/Controlled database failure/);
});
test('unique created-interaction cohort does not multiply transfers, excludes end boundary and old created work',async()=>{
 const w=await work();await segment(w);await segment(w,{seq:2,queue:'q2',agent:'b'});await segment(w,{seq:3});
 await work({state:'abandoned'});await work({state:'open',end:null});await work({created:'2026-11-01T23:59:59Z'});await work({created:'2026-11-03T00:00Z'});
 const r=await run('interaction_outcomes');assert.equal(r.totals.total,3);assert.equal(r.totals.completed,1);assert.equal(r.totals.abandoned,1);assert.equal(r.totals.pending,1);
});
test('interaction scope follows participation while segment scope never crosses transfer queues or role clauses',async()=>{
 const w=await work({queue:'q2'});await segment(w);await segment(w,{seq:2,queue:'q2',agent:'b'});
 const other=await work({queue:'q2'});await segment(other,{queue:'q2',agent:'b'});
 const chat=await work({queue:'q2',channel:'chat'});await segment(chat,{queue:'q2',agent:'b'});
 const scope={restricted:true,clauses:[queueScope('q1'),{...queueScope('q2'),channels:['chat']}]};
 const interactions=await run('interaction_outcomes',{},scope);assert.equal(interactions.totals.total,2);
 const handling=await run('agent_handling',{},scope);assert.equal(handling.totals.total,2);assert.equal(handling.totals.connectedSecondsCount,1);
 const intersection=await run('agent_handling',{}, {reportingScopes:[scope,queueScope('q1')]});assert.equal(intersection.totals.total,1);
 await assert.rejects(run('agent_handling',{queueIds:['q2']},queueScope('q1')),e=>e.status===403);
});
test('handling sums measured seconds, exposes weighted denominators and never treats missing wrapup as zero',async()=>{
 const w=await work();await segment(w);await segment(w,{seq:2,start:'2026-11-02T10:00Z',end:'2026-11-02T10:20Z',answer:null,wrapup:null});
 const r=await run('agent_handling');assert.equal(r.totals.total,2);assert.equal(r.totals.segmentSeconds,1800);assert.equal(r.totals.segmentSecondsAverage,900);
 assert.equal(r.totals.connectedSeconds,540);assert.equal(r.totals.connectedSecondsCount,1);assert.equal(r.totals.wrapupSeconds,120);assert.equal(r.totals.handlingSeconds,720);assert.equal(r.totals.handlingSecondsAverage,720);assert.equal(r.totals.handlingSecondsCount,1);
 const c=await readOperationalCatalog(pool,UNRESTRICTED,'agent_handling');assert.deepEqual(c.agents.map(a=>a.id),['a']);assert.equal(c.records,2);
 const average=await run('agent_handling',{metrics:['handlingSecondsAverage']});assert.equal(chartOptions(average,'bar').series[0].data[0],720/3600);
 assert.equal(dataset(average).headers.filter(h=>h==='Average complete handling time (seconds)').length,1);
});
test('open, invalid, future wrapup and non-voice answer evidence remain unavailable',async()=>{
 const w=await work({channel:'chat'});await segment(w,{wrapup:null});await segment(w,{seq:2,end:null});await segment(w,{seq:3,start:'2026-11-02T10:11Z',end:'2026-11-02T10:10Z'});
 await segment(w,{seq:4,wrapup:'2026-11-12T00:00Z'});
 const r=await run('agent_handling');assert.equal(r.totals.total,3);assert.equal(r.totals.connectedSeconds,null);assert.equal(r.totals.wrapupSeconds,null);assert.equal(r.totals.handlingSeconds,null);assert.equal(r.totals.segmentSecondsCount,2);
 const box=chartOptions(r,'boxplot');assert.deepEqual(box.series[0].data[1],[]);
});
test('segment ending cohort includes previous-day starts, uses current team membership and local DST dates',async()=>{
 const w=await work();await segment(w,{start:'2026-11-01T23:00Z',answer:'2026-11-01T23:05Z',end:'2026-11-02T01:00Z',wrapup:'2026-11-02T01:01Z'});await segment(w,{seq:2,agent:'b'});
 const r=await run('agent_handling',{teamIds:['t1']});assert.equal(r.totals.total,1);assert.equal(r.totals.segmentSeconds,7200);
 await segment(w,{seq:3,start:'2026-10-25T00:00Z',end:'2026-10-25T22:59:59Z',wrapup:null});
 const dst=await run('agent_handling',{timezone:'Europe/Warsaw',fromDate:'2026-10-25',toDateExclusive:'2026-10-26',groupBy:'day'});assert.equal(dst.rows[0].date,'2026-10-25');assert.equal(dst.totals.total,1);
});
test('offers retain accepted outcomes after cancellation and use the queue active at offer creation',async()=>{
 const w=await work({queue:'q2'});await segment(w,{kind:'queue_wait',agent:null,start:'2026-11-02T10:00Z',end:'2026-11-02T10:01Z'});await segment(w,{seq:2,kind:'queue_wait',queue:'q2',agent:null,start:'2026-11-02T10:05Z',end:'2026-11-02T10:06Z'});
 const id=await offer(w,{state:'cancelled',end:'2026-11-02T10:05Z',accepted:'2026-11-02T10:00:10Z'});
 // Duplicate persisted events must not multiply the offer.
 await pool.query("INSERT INTO acd_events(work_item_id,agent_id,type,occurred_at,payload) VALUES($1,'a','offer_accepted','2026-11-02T10:00:11Z',$2)",[w,{offer_id:id}]);
 await offer(w,{state:'cancelled',end:'2026-11-02T10:00:15Z'});await offer(w,{state:'no_answer',end:'2026-11-02T10:00:15Z'});
 const r=await run('routing_offers',{groupBy:'queue'},queueScope('q1'));assert.equal(r.totals.total,3);assert.equal(r.totals.accepted,1);assert.equal(r.totals.acceptanceEvents,1);assert.equal(r.totals.cancelled,1);assert.equal(r.totals.no_answer,1);assert.equal(r.rows[0].queueId,'q1');
 assert.equal((await run('routing_offers',{},queueScope('q2'))).totals.total,0);
});
test('current accepted offers without events are counted but not credited timestamped history; future events are ignored',async()=>{
 const w=await work();await offer(w);await offer(w,{state:'cancelled',end:'2026-11-02T10:00:15Z',accepted:'2026-11-12T00:00Z'});
 const r=await run('routing_offers');assert.equal(r.totals.accepted,1);assert.equal(r.totals.acceptanceEvents,0);assert.equal(r.totals.cancelled,1);
});
test('comparisons align direction groups and suppress duration deltas when measurements are incomplete',async()=>{
 const w=await work();await segment(w,{wrapup:null});const old=await work({created:'2026-11-01T10:00Z',end:'2026-11-01T10:10Z'});await segment(old,{start:'2026-11-01T10:00Z',answer:'2026-11-01T10:01Z',end:'2026-11-01T10:10Z',wrapup:'2026-11-01T10:12Z'});
 const time=await run('agent_handling',{comparison:{period:'previous_period'}});assert.equal(time.comparison.totals.handlingSeconds.delta,null);assert.equal(time.comparison.totals.segmentSeconds.delta,0);
 await work({direction:'outbound'});await work({direction:'outbound',created:'2026-11-01T10:00Z',end:'2026-11-01T10:10Z'});
 const r=await run('interaction_outcomes',{groupBy:'direction',comparison:{period:'previous_period'}});assert.equal(r.comparison.rows.length,2);assert.deepEqual(r.comparison.rows.map(r=>r.direction).sort(),['inbound','outbound']);
});
test('percentile and calculated-duration comparisons use source measurement coverage for groups and totals',async()=>{
 const current=await work();await segment(current);
 const old=await work({created:'2026-11-01T10:00Z',end:'2026-11-01T10:05Z'});
 await segment(old,{start:'2026-11-01T10:00Z',answer:'2026-11-01T10:01Z',end:'2026-11-01T10:05Z',wrapup:'2026-11-01T10:06Z'});
 const calculated={id:'calc_double',label:'Double median',unit:'seconds',expression:{op:'multiply',left:{metric:'handlingSecondsP50'},right:{value:2}}};
 const patch={metrics:['handlingSecondsP50','handlingSecondsP90','handlingSecondsP95','calc_double'],calculatedMetrics:[calculated],charts:['bar','table'],comparison:{period:'previous_period'}};
 const complete=await run('agent_handling',patch);
 for(const changes of [complete.comparison.totals,complete.comparison.rows[0].changes])for(const id of patch.metrics){
  assert.equal(changes[id].status,'compared');assert.equal(changes[id].delta,id==='calc_double'?720:360);assert.equal(changes[id].changePct,100);
 }
 const exported=dataset(complete);assert.ok(exported.rows.some(row=>row.includes('compared')));
 await segment(current,{seq:2,wrapup:null});
 const partial=await run('agent_handling',patch);for(const id of patch.metrics){assert.equal(partial.comparison.totals[id].status,'incomplete');assert.equal(partial.comparison.totals[id].delta,null);}
});
test('operational results save immutably and all exports preserve units, nulls, dates and complete-file summaries',async()=>{
 const w=await work();await segment(w,{wrapup:null});const input={...spec('agent_handling'),charts:['bar','table']},hash=scopeDigest(UNRESTRICTED);
 const r=await createRun(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash:hash,spec:input,requestId:randomUUID()});await saveReport(pool,'owner',{spec:input,runId:r.runId,messages:[]},hash);
 await pool.query('DELETE FROM acd_segments');assert.deepEqual(await readRun(pool,r.runId,'owner',hash),JSON.parse(JSON.stringify(r)));
 const data=dataset(r);assert.ok(data.headers.includes('Complete handling time (seconds)'));assert.equal(data.rows[0][data.headers.indexOf('Complete handling time (seconds)')],null);
 const csv=(await exportReport(r,'csv','report')).bytes.toString();assert.ok(csv.includes('Complete handling time measurements'));assert.ok(reportHtml(r,'report').includes('Closed agent segments'));
 const workbook=XLSX.read((await exportReport(r,'xlsx','report')).bytes,{type:'buffer'});assert.ok(workbook.SheetNames.includes('1 Summary'));assert.equal(chartOptions(r,'bar').yAxis.name,'Hours');
});
test('all compatible chart types render for each added dataset without inventing unavailable time',async()=>{
 const w=await work();await segment(w);await offer(w);
 for(const id of ['interaction_outcomes','agent_handling','routing_offers']){
  const r=await run(id,{groupBy:'day'});
  for(const v of VISUALIZATIONS){if(['table','pivot'].includes(v.id)||visualizationReason(r.spec,v.id))continue;const chart=init(null,null,{renderer:'svg',ssr:true,width:1040,height:420});try{chart.setOption(chartOptions(r,staticChartKind(v.id)));assert.ok(chart.renderToSVGString().includes('<svg'),id+' '+v.id);}finally{chart.dispose();}}
  assert.ok(metricsFor(r.spec).every(m=>Number.isFinite(r.totals[m.id])||r.totals[m.id]===null));
 }
});

test('exact source percentiles use valid raw durations and cannot be merged into Other',async()=>{
 const w=await work();await segment(w,{start:'2026-11-02T10:00Z',end:'2026-11-02T10:10Z',wrapup:'2026-11-02T10:11Z'});await segment(w,{seq:2,agent:'b',start:'2026-11-02T10:00Z',end:'2026-11-02T10:20Z',wrapup:'2026-11-02T10:21Z'});await segment(w,{seq:3,wrapup:null});
 const r=await run('agent_handling',{metrics:['handlingSecondsP50','handlingSecondsP95'],charts:['bar','table']});assert.equal(r.totals.handlingSecondsCount,2);assert.equal(r.totals.handlingSecondsP50,960);assert.equal(r.totals.handlingSecondsP95,1230);assert.ok(r.rows.every(row=>!('_samples'in row)));
 assert.throws(()=>parseSpec({...r.spec,display:{sortMetric:'handlingSecondsP95',limit:5,other:true}}),/exact source percentiles/);
});

test('queue, agent and channel preserve transfers while handled work is deduplicated across the whole team',async()=>{
 const call=await work(),chat=await work({channel:'chat'});
 await segment(call,{agent:'a',queue:'q1'});
 await segment(call,{seq:2,agent:'b',queue:'q2'});
 await segment(chat,{agent:'a',queue:'q1'});
 const patch={metrics:['handledInteractions'],groupBy:'queue_agent_channel',charts:['bar','table']};
 const full=await run('agent_handling',patch),narrow=await run('agent_handling',patch,queueScope('q1'));
 assert.equal(full.rows.length,3);
 assert.deepEqual(full.rows.map(r=>r.handledInteractions),[1,1,1]);
 assert.equal(full.totals.handledInteractions,2);
 assert.deepEqual(narrow.rows.map(r=>[r.queueId,r.agentId,r.channel,r.handledInteractions]),[['q1','a','voice',1]]);
});

test('live queue ranking uses every authorized queue before paging and excludes earlier transfer visits',async()=>{
 const {liveQueueTool}=await import('../lib/admin-chat/supervisor-monitoring.mjs');
 const db=await pool.connect();await db.query('BEGIN');
 try{
  await db.query("ALTER TABLE acd_work_items ADD COLUMN enqueued_at timestamptz; INSERT INTO cc_queues SELECT 'empty-'||i,'Before '||i FROM generate_series(1,30) i");
  const w=randomUUID();await db.query("INSERT INTO acd_work_items(id,channel,queue_id,state,enqueued_at) VALUES($1,'voice','q2','queued',now()-interval '2 minutes')",[w]);
  await db.query("INSERT INTO acd_segments(id,work_item_id,seq,kind,queue_id,started_at,ended_at) VALUES($1,$2,1,'queue_wait','q1',now()-interval '1 hour',now()-interval '10 minutes')",[randomUUID(),w]);
  const ranked=await liveQueueTool(db,async()=>UNRESTRICTED).run({channel:'voice',sort:'longestWait'});
  assert.equal(ranked.items.length,25);assert.equal(ranked.items[0].id,'q2');assert.equal(ranked.items[0].waiting,1);assert.ok(ranked.items[0].longestWaitSeconds>=119);
  const own=await liveQueueTool(db,async()=>queueScope('q1')).run({channel:'all',sort:'waiting'});
  assert.deepEqual(own.items.map(r=>[r.id,r.channel,r.waiting]),[['q1','voice',0]]);
 }finally{await db.query('ROLLBACK');db.release();}
});
