import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import * as XLSX from 'xlsx';
import { readDotEnvPostgres } from './helpers/acd-test-db.mjs';
import { executeAcd, readAcdCatalog, subjectInScope } from '../lib/ai-reporting/acd-data.mjs';
import { defaultDatasetSpec, defaultSpec, parseSpec } from '../lib/ai-reporting/spec.mjs';
import { chartOptions } from '../lib/ai-reporting/charts.mjs';
import { dataset, csvExport, xlsxExport, reportHtml } from '../lib/ai-reporting/exports.mjs';
import { ensureAiReportingSchema } from '../lib/ai-reporting/schema.mjs';
import { createRun, readRun, saveReport, scopeDigest } from '../lib/ai-reporting/store.mjs';
import { UNRESTRICTED } from '../lib/authz/scope.mjs';
import { executeReport } from '../lib/ai-reporting/execute.mjs';

const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host));
const schema='ai_acd_test_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1});
await admin.query(`CREATE SCHEMA ${schema}`);
const pool=new pg.Pool({...config,max:4,options:`-c search_path=${schema}`});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await pool.query(`CREATE TABLE users(id text PRIMARY KEY);
INSERT INTO users VALUES('owner');
CREATE TABLE cc_queues(id text PRIMARY KEY,name text);
INSERT INTO cc_queues VALUES('q1','Queue One'),('q2','Queue Two');
CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,terminal_at timestamptz);
CREATE TABLE acd_segments(id uuid PRIMARY KEY,work_item_id uuid,seq int,kind text,queue_id text,agent_id text,started_at timestamptz,ended_at timestamptz,outcome text);
CREATE TABLE acd_sla_measurements(id uuid PRIMARY KEY,work_item_id uuid,segment_id uuid,queue_id text,channel text,service_agent_id text,started_at timestamptz,deadline_at timestamptz,served_at timestamptz,policy jsonb,excluded_reason text);`);
await ensureAiReportingSchema(pool);
beforeEach(async()=>{await pool.query('TRUNCATE cc_ai_reporting_artifacts,cc_ai_reporting_jobs,cc_ai_reporting_schedules,cc_ai_reporting_shares,cc_ai_reporting_report_revisions,cc_ai_reporting_reports,cc_ai_reporting_runs,cc_ai_reporting_plans,acd_sla_measurements,acd_segments,acd_work_items');});
const asOf=new Date('2026-11-11T12:00:00Z');
const spec=dataset=>({...defaultDatasetSpec(dataset,'UTC'),period:'custom',fromDate:'2026-11-02',toDateExclusive:'2026-11-03'});
async function work(channel='voice') { const id=randomUUID();await pool.query('INSERT INTO acd_work_items VALUES($1,$2,NULL)',[id,channel]);return id; }
async function visit(id,{queue='q1',seq=1,start='2026-11-02T10:00:00Z',end='2026-11-02T10:00:10Z',outcome='answered',agent='a'}={}) {
  const sid=randomUUID();await pool.query('INSERT INTO acd_segments VALUES($1,$2,$3,\'queue_wait\',$4,NULL,$5,$6,$7)',[sid,id,seq,queue,start,end,outcome]);
  if(agent)await pool.query('INSERT INTO acd_segments VALUES($1,$2,$3,\'agent\',$4,$5,$6,$6,\'completed\')',[randomUUID(),id,seq+1,queue,agent,end || start]);
  return sid;
}
async function measurement({queue='q1',channel='voice',status='configured',served='2026-11-02T10:00:20Z',end=null,excluded=null,start='2026-11-02T10:00:00Z',deadline='2026-11-02T10:00:20Z',agent='a',policy=null,workId=null,segmentId=null}={}) {
  const wid=workId || await work(channel),id=randomUUID();
  if(end)await pool.query('UPDATE acd_work_items SET terminal_at=$2 WHERE id=$1',[wid,end]);
  await pool.query('INSERT INTO acd_sla_measurements VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)',[id,wid,segmentId,queue,channel,agent,start,deadline,served,JSON.stringify(policy || {status,thresholdSeconds:20,warningPercentage:80,targetPercentage:80}),excluded]);
  return id;
}
test('versioned contracts preserve agent v1 and reject cross-dataset metrics, filters and code',()=>{
  assert.equal(parseSpec(defaultSpec()).schemaVersion,1);
  assert.equal(parseSpec(spec('sla')).schemaVersion,2);
  for(const change of [{metrics:['available']},{agentIds:['a']},{teamIds:['t']},{sql:'SELECT 1'},{groupBy:'agent'},{channels:['rcs']}]) assert.throws(()=>parseSpec({...spec('sla'),...change}));
});
test('queue visits count transfers/reentries separately without joining agent or SLA multiplicity',async()=>{
  const w=await work();const first=await visit(w);await visit(w,{queue:'q2',seq:3,end:'2026-11-02T10:00:30Z'});await visit(w,{seq:5,outcome:'abandoned',agent:null,end:'2026-11-02T10:01:00Z'});
  await measurement({workId:w,segmentId:first});await measurement({workId:w,segmentId:first,status:'disabled'});
  const r=await executeAcd(pool,spec('queue_traffic'),UNRESTRICTED,asOf);
  assert.equal(r.totals.total,3);assert.equal(r.totals.answered,2);assert.equal(r.totals.abandoned,1);assert.equal(r.totals.waitSeconds,100);assert.equal(r.totals.averageWaitSeconds,100/3);
  assert.equal(r.rows.find(x=>x.queueId==='q1').total,2);
});
test('Copilot voice arrivals count repeat queue entries and exclude other channels',async()=>{
  const {queueReportTemplates}=await import('../lib/admin-chat/report-templates.mjs');
  const definition=queueReportTemplates.find(t=>t.id==='voice-queue-arrivals');
  const w=await work('voice');await visit(w);await visit(w,{seq:3,outcome:'abandoned',agent:null});
  await visit(await work('chat'));
  const r=await executeAcd(pool,{...spec(definition.dataset),channels:definition.channels,groupBy:definition.groupBy,metrics:definition.metrics},UNRESTRICTED,asOf);
  assert.equal(r.totals.total,2);assert.equal(r.totals.answered,1);assert.equal(r.totals.abandoned,1);
});
test('SLA deadline boundary, unserved, exclusions and weighted totals use recorded policy',async()=>{
  await measurement();await measurement({queue:'q2',served:'2026-11-02T10:00:21Z'});
  await measurement({queue:'q2',served:null,end:'2026-11-02T10:00:10Z'});
  await measurement({queue:'q2',served:null});
  await measurement({excluded:'short_abandon',served:null});await measurement({status:'disabled'});await measurement({status:'not_configured'});
  const r=await executeAcd(pool,spec('sla'),UNRESTRICTED,asOf);
  assert.equal(r.totals.total,7);assert.equal(r.totals.met,1);assert.equal(r.totals.breached,2);assert.equal(r.totals.unserved,1);assert.equal(r.totals.evaluated,4);assert.equal(r.totals.slaPct,25);
  assert.equal(r.rows.find(x=>x.queueId==='q1').slaPct,100);assert.equal(r.rows.find(x=>x.queueId==='q2').slaPct,0);
});
test('open SLA uses a fixed execution timestamp; future service evidence is not successful',async()=>{
  await measurement({start:'2026-11-11T11:59:50Z',deadline:'2026-11-11T12:00:10Z',served:'2026-11-11T12:00:05Z'});
  const r=await executeAcd(pool,{...spec('sla'),period:'today'},UNRESTRICTED,asOf);
  assert.equal(r.totals.pending,1);assert.equal(r.totals.met,0);assert.equal(r.totals.slaPct,null);
});
test('invalid or absent configured evidence is unavailable; all-excluded denominator stays null',async()=>{
  await measurement({deadline:null});await measurement({policy:{status:'unexpected'}});await measurement({excluded:'short_abandon'});
  const r=await executeAcd(pool,spec('sla'),UNRESTRICTED,asOf);
  assert.equal(r.totals.unavailable,2);assert.equal(r.totals.evaluated,0);assert.equal(r.totals.slaPct,null);
  const exported=dataset(r);assert.equal(exported.rows[0].at(-1),null);
  const book=XLSX.read(xlsxExport(r),{type:'buffer'});const rows=XLSX.utils.sheet_to_json(book.Sheets['Report data'],{header:1,defval:null});assert.equal(rows[1].at(-1),null);
});
test('messaging SLA counts first human response measurements, not queue acceptance or repeated visits',async()=>{
  const w=await work('chat');await visit(w);await visit(w,{queue:'q2',seq:3});
  await measurement({workId:w,channel:'chat',served:'2026-11-02T10:00:30Z'});
  const r=await executeAcd(pool,spec('sla'),UNRESTRICTED,asOf);assert.equal(r.totals.total,1);assert.equal(r.totals.breached,1);
  const traffic=await executeAcd(pool,spec('queue_traffic'),UNRESTRICTED,asOf);assert.equal(traffic.totals.total,2);
});
test('started cohort has exclusive end and local-date grouping across DST',async()=>{
  for(const start of ['2026-10-24T22:00:00Z','2026-10-25T22:59:59Z','2026-10-25T23:00:00Z']) await measurement({start,deadline:'2026-10-26T00:00:00Z',served:'2026-10-26T00:00:00Z'});
  const r=await executeAcd(pool,{...spec('sla'),timezone:'Europe/Warsaw',fromDate:'2026-10-25',toDateExclusive:'2026-10-26',groupBy:'day'},UNRESTRICTED,asOf);
  assert.equal(r.totals.total,2);assert.equal(r.rows[0].date,'2026-10-25');
});
test('row-level queue/channel role clauses and operation intersections do not cross transfer boundaries',async()=>{
  const w=await work();await visit(w);await visit(w,{queue:'q2',seq:3});await measurement();await measurement({queue:'q2'});await measurement({queue:'q2',channel:'chat'});await measurement({channel:'chat'});
  const one={restricted:true,queueIds:['q1'],teamAgentIds:[],channels:['voice'],selfId:null};
  const two={restricted:true,queueIds:['q2'],teamAgentIds:[],channels:['chat'],selfId:null};
  const scopes={restricted:true,clauses:[one,two]};
  const r=await executeAcd(pool,spec('sla'),scopes,asOf);assert.equal(r.totals.total,2);assert.ok(r.sourceSubjects.every(s=>subjectInScope(scopes,s)));
  const intersection={reportingScopes:[scopes,one]};const narrow=await executeAcd(pool,spec('sla'),intersection,asOf);assert.equal(narrow.totals.total,1);
  const traffic=await executeAcd(pool,spec('queue_traffic'),one,asOf);assert.equal(traffic.totals.total,1);assert.equal(traffic.rows[0].queueId,'q1');
  await assert.rejects(executeAcd(pool,{...spec('sla'),queueIds:['q2']},one,asOf),e=>e.status===403);
  const catalog=await readAcdCatalog(pool,one);assert.deepEqual(catalog.queues,[{id:'q1',name:'Queue One'}]);assert.deepEqual(catalog.channels,['voice']);
  assert.equal(subjectInScope(one,{queueIds:['q2'],channel:'voice'}),false);
});
test('team-only and self-only scopes use attributed evidence, not unrelated queues',async()=>{
  await measurement({agent:'a'});await measurement({agent:'b'});await measurement({agent:null});
  const scope={restricted:true,queueIds:[],teamAgentIds:['a'],selfId:'b'};
  const r=await executeAcd(pool,spec('sla'),scope,asOf);assert.equal(r.totals.total,2);
  const empty=await executeAcd(pool,spec('sla'),{...scope,teamAgentIds:[],selfId:null},asOf);assert.equal(empty.totals.total,0);assert.equal(empty.totals.slaPct,null);assert.deepEqual(empty.rows,[]);
});
test('ACD runs save/reopen immutable snapshots and export counts, numeric cells and escaped labels',async()=>{
  await measurement();await pool.query("UPDATE cc_queues SET name='=HYPERLINK(unsafe)' WHERE id='q1'");
  const scopeHash=scopeDigest(UNRESTRICTED),run=await createRun(pool,{owner:'owner',scope:UNRESTRICTED,scopeHash,spec:spec('sla'),requestId:randomUUID()});
  const saved=await saveReport(pool,'owner',{spec:run.spec,runId:run.runId,messages:[{role:'user',content:'Queue SLA'}]},scopeHash);
  await pool.query('DELETE FROM acd_sla_measurements');assert.equal(saved.run_id,run.runId);assert.deepEqual(await readRun(pool,run.runId,'owner',scopeHash),JSON.parse(JSON.stringify(run)));
  assert.ok(csvExport(run).toString().includes("'=HYPERLINK"));assert.deepEqual(dataset(run,'donut').headers,['Outcome','Count']);
  const options=chartOptions(run,'stackedBar');assert.equal(options.yAxis.name,'Count');assert.equal(options.series[0].data[0],1);
  assert.ok(reportHtml(run).includes('Values are outcome counts.'));
  const book=XLSX.read(xlsxExport(run),{type:'buffer'});assert.equal(book.Sheets['Report data'].D2.t,'n');assert.equal(book.Sheets['Report data'].A2.f,undefined);
});
test('SLA comparison uses independently weighted rates and includes baseline-only groups without invented zeroes',async()=>{
 await measurement();await measurement({served:null});
 await measurement({start:'2026-11-01T10:00Z',deadline:'2026-11-01T10:00:20Z',served:'2026-11-01T10:00:10Z'});
 await measurement({queue:'q2',start:'2026-11-01T10:00Z',deadline:'2026-11-01T10:00:20Z',served:'2026-11-01T10:00:10Z'});
 const r=await executeReport(pool,{...spec('sla'),comparison:{period:'previous_period'}},UNRESTRICTED,asOf);
 assert.equal(r.comparison.totals.slaPct.current,50);assert.equal(r.comparison.totals.slaPct.baseline,100);assert.equal(r.comparison.totals.slaPct.delta,-50);assert.equal(r.comparison.totals.slaPct.changePct,null);
 const only=r.comparison.rows.find(r=>r.queue==='Queue Two');assert.equal(only.current,null);assert.equal(only.changes.met.current,null);assert.equal(only.changes.met.delta,null);assert.equal(only.changes.met.status,'missing');
 const data=dataset(r);assert.equal(data.headers[6],'Baseline');assert.ok(data.rows.some(row=>row[7]===-50));
 const chart=chartOptions(r,'stackedBar');assert.equal(chart.series.length,16);assert.ok(chart.series.some(s=>s.data.includes(null)));
 const book=XLSX.read(xlsxExport(r),{type:'buffer'});assert.equal(book.Sheets['Report data'].F2.t,'n');const html=reportHtml(r);assert.ok(html.includes('Baseline: 2026-11-01'));assert.ok(html.includes('SLA unavailable · Baseline'));
});
test('queue comparison preserves ordinal-day groups and empty baselines have no relative changes',async()=>{
 await visit(await work());const r=await executeReport(pool,{...spec('queue_traffic'),groupBy:'queue_day',comparison:{period:'previous_period'}},UNRESTRICTED,asOf);
 assert.equal(r.comparison.totals.total.baseline,null);assert.equal(r.comparison.totals.total.delta,null);assert.equal(r.comparison.rows[0].baselineDate,'2026-11-01');
 assert.deepEqual(dataset(r,'donut').headers,['Group','Current date','Baseline date','Measure','Unit','Current','Baseline','Change','Change (%)','Evidence']);
});
