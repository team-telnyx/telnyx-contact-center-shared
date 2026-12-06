import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readDotEnvPostgres} from './helpers/acd-test-db.mjs';
import {ensureWfmSchema} from '../lib/wfm/schema.mjs';
import {ensureAiReportingSchema} from '../lib/ai-reporting/schema.mjs';
import {defaultDatasetSpec,parseSpec} from '../lib/ai-reporting/spec.mjs';
import {BUSINESS_DATASETS} from '../lib/ai-reporting/business-catalog.mjs';
import {activitySamples,aggregateBusiness,readBusinessCatalog,evaluationSamples} from '../lib/ai-reporting/business-data.mjs';
import {executeReport} from '../lib/ai-reporting/execute.mjs';
import {assertBusinessResultAccess} from '../lib/ai-reporting/business-access.mjs';
import {UNRESTRICTED} from '../lib/authz/scope.mjs';
import {createRun,readRun,saveReport,readReport,scopeDigest} from '../lib/ai-reporting/store.mjs';
import {dataset,reportHtml,xlsxExport} from '../lib/ai-reporting/exports.mjs';
import {chartOptions} from '../lib/ai-reporting/charts.mjs';
import {saveSchedule,scheduleAction} from '../lib/ai-reporting/schedules.mjs';
import * as XLSX from 'xlsx';

process.env.AUTHZ_BUS='off';
const config=readDotEnvPostgres();assert.ok(['localhost','127.0.0.1','::1'].includes(config.host));
const schema='ai_reporting_business_'+randomUUID().replaceAll('-',''),admin=new pg.Pool({...config,max:1});
await admin.query(`CREATE SCHEMA ${schema}`);const pool=new pg.Pool({...config,max:4,options:`-c search_path=${schema}`});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
await pool.query(`CREATE TABLE users(id text PRIMARY KEY,username text,first_name text,last_name text,agent_groups text[] DEFAULT '{}',roles text[],active bool DEFAULT true);
 CREATE TABLE agent_groups(id text PRIMARY KEY,name text);CREATE TABLE cc_queues(id text PRIMARY KEY,name text);
 CREATE TABLE cc_roles(id text PRIMARY KEY,name text,description text,is_system bool,origin text,permissions text[],scopes jsonb,updated_at timestamptz);
 INSERT INTO cc_roles VALUES('reporter','Reporter','',false,'custom',ARRAY['reports:*','screen:supervisor.ai-reporting','workforce:read','quality_evaluations:read','campaigns:read','interactions_history:read','workflows:read','forms:read','tasks:read','contacts:read','recordings:read'],'{}',now());
 INSERT INTO users VALUES('owner','Owner','Owner','Tester','{}','{reporter}',true),('a','alice','Alice','Agent','{t1}','{}',true);
 INSERT INTO agent_groups VALUES('t1','Team One');INSERT INTO cc_queues VALUES('q1','Queue One'),('q2','Queue Two');
 CREATE TABLE acd_work_items(id uuid PRIMARY KEY,channel text,queue_id text,created_at timestamptz DEFAULT '2026-11-02T10:00Z');
 CREATE TABLE acd_segments(id uuid PRIMARY KEY,work_item_id uuid,queue_id text,agent_id text);
 CREATE TABLE cc_agent_status_intervals(user_id text,status text,status_type text,started_at timestamptz,ended_at timestamptz);
 CREATE TABLE acd_agent_state(agent_id text,manual_status text,presence text,workflow_state text,status_started_at timestamptz,status_id text);
 CREATE TABLE cc_user_statuses(id text,type text);
 CREATE TABLE quality_forms(id uuid PRIMARY KEY,name text);
 CREATE TABLE quality_form_versions(form_id uuid,version int,schema jsonb,PRIMARY KEY(form_id,version));
 CREATE TABLE quality_evaluations(id uuid PRIMARY KEY,work_item_id uuid,form_id uuid,form_version int,agent_username text,evaluator_type text,status text,score_percent float,score_max float,created_at timestamptz,answers jsonb);
 CREATE TABLE outbound_campaigns(id uuid PRIMARY KEY,name text);
 CREATE TABLE outbound_attempt_ledger(id uuid PRIMARY KEY,campaign_id uuid,channel text,status text,dial_state text,message_state text,created_at timestamptz);`);
await ensureWfmSchema(pool);await ensureAiReportingSchema(pool);
const unit=randomUUID(),sandbox=randomUUID(),schedule=randomUUID(),form=randomUUID(),campaign=randomUUID(),otherCampaign=randomUUID(),work=randomUUID();
const unitConfig={groups:[{id:'g',name:'Planning group',queueId:'q1',channel:'voice'}],agents:[{id:'a'}],activityStates:{on_queue:['available']}};
await pool.query('INSERT INTO wfm_units(id,name,timezone,config,created_by) VALUES($1,\'Main\',\'UTC\',$2,\'owner\'),($3,\'Sandbox\',\'UTC\',$4,\'owner\')',[unit,unitConfig,sandbox,{...unitConfig,sandbox:true}]);
await pool.query("INSERT INTO wfm_schedules(id,unit_id,name,from_at,to_at,draft,created_by,published_revision) VALUES($1,$2,'Schedule','2026-11-02','2026-11-03','{}','owner',1)",[schedule,unit]);
await pool.query("INSERT INTO wfm_schedule_revisions(schedule_id,revision,document,published_by) VALUES($1,1,'{}','owner')",[schedule]);
await pool.query("INSERT INTO wfm_agent_calendar(id,unit_id,schedule_id,revision,agent_id,starts_at,ends_at,activity,group_id,data) VALUES($1,$2,$3,1,'a','2026-11-02T10:00Z','2026-11-02T11:00Z','on_queue','g','{\"paid\":true}')",[randomUUID(),unit,schedule]);
await pool.query("INSERT INTO cc_agent_status_intervals VALUES('a','Available','active','2026-11-02T10:00Z','2026-11-02T10:20Z'),('a','Break','break','2026-11-02T10:20Z','2026-11-02T10:30Z')");
const forecast=randomUUID(),history=randomUUID();
await pool.query("INSERT INTO wfm_forecasts(id,unit_id,name,status,input,summary,created_by,approved_at) VALUES($1,$2,'Forecast','approved','{}','{}','owner',now())",[forecast,unit]);
await pool.query("INSERT INTO wfm_forecast_intervals VALUES($1,'g','2026-11-02T10:00Z','{\"offered\":100}'),($1,'g','2026-11-02T10:15Z','{\"offered\":100}')",[forecast]);
await pool.query("INSERT INTO wfm_datasets(id,unit_id,name,kind,source,status,checksum,validation,created_by,committed_at) VALUES($1,$2,'Actuals','history','controlled','committed','test','{}','owner',now())",[history,unit]);
await pool.query("INSERT INTO wfm_interval_facts(dataset_id,group_id,interval_start,offered) VALUES($1,'g','2026-11-02T10:00Z',80)",[history]);
await pool.query("INSERT INTO quality_forms VALUES($1,'Scorecard')",[form]);
await pool.query("INSERT INTO acd_work_items(id,channel,queue_id) VALUES($1,'voice','q1')",[work]);
await pool.query("INSERT INTO acd_segments VALUES($1,$2,'q1','a'),($3,$2,'q2','a')",[randomUUID(),work,randomUUID()]);
await pool.query(`ALTER TABLE acd_work_items ADD COLUMN direction text DEFAULT 'inbound', ADD COLUMN attributes jsonb DEFAULT '{}';
 ALTER TABLE acd_segments ADD COLUMN seq int, ADD COLUMN kind text, ADD COLUMN outcome text, ADD COLUMN started_at timestamptz, ADD COLUMN answered_at timestamptz;
 CREATE TABLE acd_sla_measurements(work_item_id uuid,channel text,queue_id text,served_at timestamptz,service_agent_id text);
 CREATE TABLE cc_widget_handoffs(work_item_id uuid);
 CREATE TABLE acd_assistant_invites(work_item_id uuid,provider_call_id text,transcript_state jsonb);`);
await pool.query("UPDATE acd_work_items SET attributes=jsonb_build_object('ai_call_control_id','test-origin') WHERE id=$1",[work]);
await pool.query("UPDATE acd_segments SET seq=1,kind='queue_wait',outcome='answered',started_at='2026-11-02T10:00Z' WHERE work_item_id=$1 AND queue_id='q1'",[work]);
await pool.query("UPDATE acd_segments SET seq=3,kind='queue_wait',started_at='2026-11-02T10:05Z' WHERE work_item_id=$1 AND queue_id='q2'",[work]);
await pool.query("INSERT INTO acd_segments(id,work_item_id,queue_id,agent_id,seq,kind,answered_at) VALUES($1,$2,'q1','a',2,'agent','2026-11-02T10:00:20Z')",[randomUUID(),work]);
const formSchema={sections:[{id:'s',criteria:[{id:'a',label:'Greeting',maxScore:5,weight:2,criticalFail:true},{id:'b',label:'Verification',maxScore:5,weight:1}]}]};
await pool.query('INSERT INTO quality_form_versions VALUES($1,1,$2)',[form,formSchema]);
for(const [status,percent,score] of [['final',100,4],['final',50,1],['draft',90,5]])await pool.query("INSERT INTO quality_evaluations VALUES($1,$2,$3,1,'alice','human',$4,$5,15,'2026-11-02T10:00Z',$6)",[randomUUID(),work,form,status,percent,{a:{score},b:{na:true}}]);
await pool.query("INSERT INTO outbound_campaigns VALUES($1,'Campaign One'),($2,'Campaign Two')",[campaign,otherCampaign]);
for(const status of ['claimed','dialing','answered','completed','failed','suppressed','skipped','cancelled'])await pool.query("INSERT INTO outbound_attempt_ledger VALUES($1,$2,'voice',$3,'human',NULL,'2026-11-02T10:00Z')",[randomUUID(),campaign,status]);
for(const message of ['delivered','read','replied','sent','accepted','failed_permanent','unconfirmed','suppressed'])await pool.query("INSERT INTO outbound_attempt_ledger VALUES($1,$2,'sms','completed',NULL,$3,'2026-11-02T10:00Z')",[randomUUID(),campaign,message]);
await pool.query(`CREATE TABLE acd_messages(id uuid,created_at timestamptz,sender_role text,work_item_id uuid);
 CREATE TABLE aa_workflows(id uuid,name text);CREATE TABLE aa_workflow_sessions(id uuid,started_at timestamptz,completed_at timestamptz,status text,workflow_id uuid,work_item_id uuid);
 CREATE TABLE aa_ai_handoff_events(id uuid,created_at timestamptz,status text,work_item_id uuid);
 CREATE TABLE acd_chat_copilot_requests(work_item_id uuid,agent_id text,request_id uuid,created_at timestamptz,state text);
 CREATE TABLE form_definitions(id uuid,name text);CREATE TABLE form_versions(form_id uuid,version int,schema jsonb);
 CREATE TABLE form_submissions(id uuid,created_at timestamptz,status text,agent_username text,form_id uuid,form_version int,work_item_id uuid,data jsonb);
 CREATE TABLE tasks(id text,created_at timestamptz,resolved_at timestamptz,status text,assigned_to text,task_type text,priority text,interaction_id text,deleted_at timestamptz);
 CREATE TABLE contacts(id text,created_at timestamptz,created_by text,phone text,mobile text,business_phone_1 text,business_phone_2 text,home_phone_1 text,home_phone_2 text,email_address_1 text,email_address_2 text,deleted_at timestamptz);
 CREATE TABLE acd_recordings(id uuid,work_item_id uuid);CREATE TABLE acd_transcripts(id uuid,work_item_id uuid);`);
const workflow=randomUUID(),submission=randomUUID();
await pool.query("INSERT INTO acd_messages VALUES($1,'2026-11-02T10:00Z','customer',$2),($3,'2026-11-02T10:01Z','agent',$2)",[randomUUID(),work,randomUUID()]);
await pool.query("INSERT INTO aa_workflows VALUES($1,'Controlled workflow')",[workflow]);
await pool.query("INSERT INTO aa_workflow_sessions VALUES($1,'2026-11-02T10:00Z','2026-11-02T10:10Z','completed',$2,$3)",[randomUUID(),workflow,work]);
await pool.query("INSERT INTO aa_ai_handoff_events VALUES($1,'2026-11-02T10:00Z','processed',$2)",[randomUUID(),work]);
await pool.query("INSERT INTO acd_chat_copilot_requests VALUES($1,'a',$2,'2026-11-02T10:00Z','completed')",[work,randomUUID()]);
await pool.query("INSERT INTO form_definitions VALUES($1,'Controlled form')",[form]);
await pool.query('INSERT INTO form_versions VALUES($1,1,$2)',[form,{fields:[{id:'choice',type:'select',label:'Decision',options:[{label:'Accepted',value:'yes'},{label:'Rejected',value:'no'}]},{id:'consent',type:'checkbox',label:'Permission'},{id:'secret',type:'text',label:'Private note'}]}]);
await pool.query("INSERT INTO form_submissions VALUES($1,'2026-11-02T10:00Z','submitted','alice',$2,1,$3,$4)",[submission,form,work,{choice:'yes',consent:false,secret:'NEVER_EXPOSE_THIS_TEXT'}]);
await pool.query("INSERT INTO tasks VALUES('task','2026-11-02T10:00Z','2026-11-02T11:00Z','resolved','a','followup','high',$1,NULL)",[work]);
await pool.query("INSERT INTO contacts(id,created_at,created_by,phone,email_address_1) VALUES('contact','2026-11-02T10:00Z','a','private-number','private-email')");
for(let i=0;i<2;i++){await pool.query('INSERT INTO acd_recordings VALUES($1,$2)',[randomUUID(),work]);await pool.query('INSERT INTO acd_transcripts VALUES($1,$2)',[randomUUID(),work]);}
const now=new Date('2026-11-12T12:00Z'),scope={...UNRESTRICTED,_reportingOwner:'owner'};
const spec=id=>({...defaultDatasetSpec(id,'UTC'),period:'custom',fromDate:'2026-11-02',toDateExclusive:'2026-11-03'});
const run=(id,patch={},access=scope)=>executeReport(pool,{...spec(id),...patch},access,now);

test('published activity and adherence retain unknown coverage and use weighted denominators',async()=>{
 const planned=await run('wfm_schedule');assert.equal(planned.totals.scheduledSeconds,3600);assert.equal(planned.totals.paidSeconds,3600);assert.equal(planned.totals.total,1);
 const adherence=await run('wfm_adherence');assert.equal(adherence.totals.observedSeconds,1800);assert.equal(adherence.totals.unknownSeconds,1800);assert.equal(adherence.totals.outSeconds,600);assert.equal(adherence.totals.adherencePct,100*1200/1800);assert.equal(adherence.totals.coveragePct,50);
 const catalog=await readBusinessCatalog(pool,scope,'wfm_schedule');assert.deepEqual(catalog.units.map(u=>u.id),[unit]);assert.deepEqual(catalog.agents.map(u=>u.id),['a']);
 await assert.rejects(run('wfm_schedule',{unitIds:[sandbox]}),e=>e.status===403);
});
test('activity overlap conflicts are unknown; grace applies once before a midnight split',()=>{
 const window={from:'2026-11-02T23:59:00Z',to:'2026-11-03T00:01:00Z'};
 const row={starts_at:window.from,ends_at:window.to,activity:'on_queue',config:unitConfig};
 const days=[{date:'2026-11-02',from:window.from,to:'2026-11-03T00:00Z'},{date:'2026-11-03',from:'2026-11-03T00:00Z',to:window.to}];
 const bad=[{started_at:window.from,ended_at:window.to,status:'break'}];
 assert.deepEqual(activitySamples(row,bad,days,window,true).map(p=>p.values.outSeconds),[60,60]);
 const conflict=[...bad,{...bad[0],status:'available'}];assert.equal(activitySamples(row,conflict,days,window,true).reduce((s,p)=>s+p.values.unknownSeconds,0),120);
});
test('forecast WAPE pairs only measured intervals and preserves missing actuals',async()=>{
 const result=await run('wfm_forecast');assert.equal(result.totals.forecastOffered,200);assert.equal(result.totals.actualOffered,80);assert.equal(result.totals.pairedIntervals,1);assert.equal(result.totals.wapePct,25);
 assert.equal(result.totals.pairedForecast,100);assert.equal(result.totals.pairedActual,80);
});
test('quality final-only score and exact-version criterion scoring do not multiply participation',async()=>{
 const evaluations=await run('quality_evaluations',{metrics:['averageScorePct'],charts:['bar','table']});assert.equal(evaluations.totals.evaluations,3);assert.equal(evaluations.totals.scored,2);assert.equal(evaluations.totals.averageScorePct,75);assert.equal(evaluations.totals.draft,1);
 assert.equal(chartOptions(evaluations,'bar').yAxis.name,'%');
 const criteria=await run('quality_criteria');assert.equal(criteria.totals.answers,4);assert.equal(criteria.totals.scored,2);assert.equal(criteria.totals.notApplicable,2);assert.equal(criteria.totals.criterionScorePct,50);
 assert.equal(criteria.rows.find(r=>r.dimensions.criterion.id.endsWith(':b')).criterionScorePct,null);
 const invalid=evaluationSamples({form_version_id:'x:1',form_version_name:'X',schema:formSchema,answers:{a:{score:'bad'}}},'quality_criteria');assert.equal(invalid[0].values.missing,1);assert.equal(invalid[0].values.earnedPoints,null);
});
test('outbound state counts are disjoint and sent/accepted do not imply delivery',async()=>{
 const voice=await run('outbound_attempts');assert.equal(voice.totals.total,8);for(const m of BUSINESS_DATASETS.find(d=>d.id==='outbound_attempts').metrics)assert.equal(voice.totals[m.id],1);
 const messages=await run('outbound_messages');assert.equal(messages.totals.total,8);assert.equal(messages.totals.delivered,1);assert.equal(messages.totals.inFlight,2);assert.equal(messages.totals.failed,1);assert.equal(messages.totals.unconfirmed,1);
});
test('source scopes intersect reporting grants without mixing correlated channels and campaigns',async()=>{
 const limited={_reportingOwner:'owner',restricted:true,clauses:[{restricted:true,campaignIds:[campaign],channels:['voice']},{restricted:true,campaignIds:[otherCampaign],channels:['sms']}]};
 assert.equal((await run('outbound_attempts',{},limited)).totals.total,8);assert.equal((await run('outbound_messages',{},limited)).totals.total,0);
 assert.equal((await run('outbound_attempts',{}, {_reportingOwner:'owner',restricted:true,queueIds:['q1']})).totals.total,0);
 await assert.rejects(run('quality_evaluations',{formVersionIds:['forged:1']}),e=>e.status===403);
 const quality=await run('quality_evaluations',{}, {_reportingOwner:'owner',restricted:true,queueIds:['q2'],channels:['voice']});assert.equal(quality.totals.evaluations,3);
});
test('assisted intake counts the first queue once, with its own service evidence and scope',async()=>{
 const first=await run('assisted_intake',{metrics:['averageWaitSeconds'],charts:['table']});
 assert.equal(first.totals.averageWaitSeconds,20);
 assert.equal(first.totals.total,1);
 const transferred=await run('assisted_intake',{}, {...scope,restricted:true,queueIds:['q2']});
 assert.equal(transferred.totals.total,0);
});
test('staffing separates historical observed service from the schedule published at the instant',async()=>{
 const {staffingTool}=await import('../lib/admin-chat/supervisor-monitoring.mjs');
 const db=await pool.connect();await db.query('BEGIN');
 try{
  await db.query("ALTER TABLE acd_segments ADD COLUMN ended_at timestamptz; CREATE TEMP TABLE cc_queue_user_assignments(user_id text,queue_id text,enabled bool,activated_at timestamptz,deactivated_at timestamptz)");
  const doc={unitVersion:1,shifts:[{agentId:'a',activities:[{activity:'on_queue',groupId:'g',start:'2026-11-02T10:00Z',end:'2026-11-02T11:00Z'}]}]};
  await db.query("UPDATE wfm_schedule_revisions SET document=$2,published_at='2026-11-01' WHERE schedule_id=$1",[schedule,doc]);
  const tool=staffingTool(db,async()=>UNRESTRICTED,{user:{id:'owner'}},true);
  const input={queueId:'q1',channel:'voice',asOf:'2026-11-02T10:00:30Z'};
  const r=await tool.run(input);assert.equal(r.serving,1);assert.equal(r.scheduled,1);assert.equal(r.assigned,null);assert.equal(r.hasCapacity,null);
  await db.query('UPDATE wfm_units SET version=version+1 WHERE id=$1',[unit]);
  assert.equal((await tool.run(input)).scheduled,null);
  const blocked=staffingTool(db,async()=>UNRESTRICTED,{user:{id:'owner'}},true,async()=>false);
  assert.equal((await blocked.run(input)).scheduled,null);
 } finally {await db.query('ROLLBACK');db.release();}
});
test('business comparisons align stable dimension identities and export exact units in every domain',async()=>{
 for(const d of BUSINESS_DATASETS){const r=await run(d.id,{charts:['bar','table'],comparison:{period:'previous_period'}});assert.equal(r.comparison.rows.length,r.rows.length);assert.ok(r.comparison.rows.every(row=>Object.values(row.changes).every(c=>c.status==='missing')));
  const data=dataset(r);assert.ok(data.rows.length);assert.ok(!data.headers.includes('Closed visits'));assert.ok(reportHtml(r,'report').includes(d.label));const book=XLSX.read(xlsxExport(r,'all'),{type:'buffer'});assert.ok(book.Sheets['Report data']);
 }
 assert.throws(()=>parseSpec({...spec('quality_evaluations'),metrics:['final','averageScorePct'],charts:['bar']}));
 assert.throws(()=>parseSpec({...spec('wfm_schedule'),charts:['donut']}));
 assert.throws(()=>parseSpec({...spec('outbound_attempts'),agentIds:['a']}));
});
test('empty measurements remain null and weighted totals never average subgroup rates',()=>{
 const s={...spec('quality_evaluations'),metrics:['averageScorePct'],charts:['table']};
 const samples=[{id:'1',dimensions:{form_version:{id:'one',label:'One'}},values:{scoreSum:100,scored:1}},{id:'2',dimensions:{form_version:{id:'two',label:'Two'}},values:{scoreSum:100,scored:3}}];
 assert.equal(aggregateBusiness(samples,s).totals.averageScorePct,50);assert.equal(aggregateBusiness([],s).totals.averageScorePct,null);
});
test('source permission revocation blocks stored runs, saved definitions and exports',async()=>{
 const hash=scopeDigest(scope),r=await createRun(pool,{owner:'owner',scope,scopeHash:hash,spec:spec('quality_evaluations'),requestId:randomUUID()});
 const report=await saveReport(pool,'owner',{spec:r.spec,messages:[],runId:r.runId},hash);await readReport(pool,report.id,'owner',hash);
 await pool.query("UPDATE cc_roles SET permissions=array_remove(permissions,'quality_evaluations:read') WHERE id='reporter'");
 try{await assert.rejects(readRun(pool,r.runId,'owner',hash),e=>e.status===403);await assert.rejects(readReport(pool,report.id,'owner',hash),e=>e.status===403);await assert.rejects(assertBusinessResultAccess(pool,r,scope),e=>e.status===403);}
 finally{await pool.query("UPDATE cc_roles SET permissions=array_append(permissions,'quality_evaluations:read') WHERE id='reporter'");}
});
test('WFM schedules require workforce export authorization on save and resume, while data-only schedules remain available',async()=>{
 const hash=scopeDigest(UNRESTRICTED),definition={...defaultDatasetSpec('wfm_schedule','UTC'),unitIds:[unit]};
 const r=await saveReport(pool,'owner',{spec:definition},hash);
 const input={reportId:r.id,reportVersion:1,cadence:'daily',timezone:'UTC',localTime:'08:00',weekday:1,formats:['xlsx'],enabled:true};
 const before=Number((await pool.query('SELECT count(*) n FROM cc_ai_reporting_schedules')).rows[0].n);
 await assert.rejects(saveSchedule(pool,'owner',hash,input),e=>e.status===403&&/Workforce export/.test(e.message));
 assert.equal(Number((await pool.query('SELECT count(*) n FROM cc_ai_reporting_schedules')).rows[0].n),before);
 const dataOnly=await saveSchedule(pool,'owner',hash,{...input,formats:[]});assert.equal(dataOnly.enabled,true);
 await pool.query("UPDATE cc_roles SET permissions=array_append(permissions,'workforce:export') WHERE id='reporter'");
 let saved;
 try{saved=await saveSchedule(pool,'owner',hash,input);await scheduleAction(pool,saved.id,'owner',hash,{version:1,action:'pause'});}
 finally{await pool.query("UPDATE cc_roles SET permissions=array_remove(permissions,'workforce:export') WHERE id='reporter'");}
 await assert.rejects(scheduleAction(pool,saved.id,'owner',hash,{version:2,action:'resume'}),e=>e.status===403&&/Workforce export/.test(e.message));
 const row=(await pool.query('SELECT version,enabled FROM cc_ai_reporting_schedules WHERE id=$1',[saved.id])).rows[0];assert.deepEqual(row,{version:2,enabled:false});
});

test('additional approved domains retain their fact grains and omit private content',async()=>{
 const expected={message_volumes:['customer',1],workflow_sessions:['completionSeconds',600],ai_handoffs:['processed',1],copilot_requests:['completed',1],form_submissions:['submitted',1],form_choices:['selected',2],task_outcomes:['resolutionSeconds',3600],contact_activity:['both',1],artifact_coverage:['both',1]};
 for(const [id,[metric,value]]of Object.entries(expected)){const r=await run(id);assert.equal(r.totals[metric],value,id);assert.ok(!JSON.stringify(r).includes('NEVER_EXPOSE'));assert.ok(!JSON.stringify(r).includes('private-number'));}
 const facets=await readBusinessCatalog(pool,scope,'form_choices');assert.equal(facets.fields.length,2);assert.ok(facets.fields.every(f=>!f.id.endsWith(':secret')));
 const chosen=await run('form_choices',{choiceIds:[form+':1:choice:"yes"']});assert.equal(chosen.totals.selected,1);
 assert.equal((await run('artifact_coverage')).totals.total,1);
 assert.equal((await run('contact_activity',{}, {_reportingOwner:'owner',restricted:true,channels:['voice']})).totals.total,0);
});

test('calculated native measures execute before comparison and reusable templates retain private snapshots',async()=>{
 const {listLibraryTemplates}=await import('../lib/ai-reporting/sharing.mjs');
 const metric={id:'calc_share',label:'Final share',unit:'percent',expression:{op:'multiply',left:{op:'divide',left:{metric:'final'},right:{metric:'evaluations'}},right:{value:100}}};
 const r=await run('quality_evaluations',{calculatedMetrics:[metric],metrics:['calc_share'],charts:['bar','table'],comparison:{period:'previous_period'}});
 assert.ok(Math.abs(r.totals.calc_share-100*2/3)<1e-10);assert.equal(r.comparison.totals.calc_share.baseline,null);
 const hash=scopeDigest(scope),report=await saveReport(pool,'owner',{spec:r.spec,messages:[],isTemplate:true,tags:['Quality','Weekly']},hash);
 const library=await listLibraryTemplates(pool,'owner',hash,scope),item=library.templates.find(t=>t.id==='saved:'+report.id);
 assert.ok(item);assert.deepEqual(item.tags,['Quality','Weekly']);assert.ok(!('result'in item));assert.ok(!('messages'in item));
 const updated=await saveReport(pool,'owner',{id:report.id,version:1,spec:r.spec,messages:[]},hash);assert.equal(updated.is_template,true);assert.deepEqual(updated.tags,['Quality','Weekly']);
});
