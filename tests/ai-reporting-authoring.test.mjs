import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultDatasetSpec,parseSpec} from '../lib/ai-reporting/spec.mjs';
import {applyCalculatedMetrics,evaluateFormula} from '../lib/ai-reporting/formulas.mjs';
import {rankedRows} from '../lib/ai-reporting/ranking.mjs';
import {pivotData,drillSpec} from '../lib/ai-reporting/exploration.mjs';
import {dataset,reportSections} from '../lib/ai-reporting/exports.mjs';
import {chartOptions} from '../lib/ai-reporting/charts.mjs';
import {scopeDigest} from '../lib/ai-reporting/hash.mjs';
import {requestValidatedPlan} from '../lib/ai-reporting/planner.mjs';
import {pollJobList,mergeJobPoll,appendJobPage} from '../lib/ai-reporting/job-list.mjs';

const ratio={id:'calc_share',label:'Observed available share',unit:'percent',expression:{op:'multiply',left:{op:'divide',left:{metric:'available'},right:{metric:'busy'}},right:{value:100}}};
test('job polling updates first and older active pages while retaining cursor, terminal rows and concurrent pagination',async()=>{
 const jobs=Array.from({length:30},(_,i)=>({id:String(i),state:i===0?'running':'completed'}));
 const previous=appendJobPage({jobs,next:'29'},{jobs:[{id:'30',state:'running'},{id:'31',state:'completed'}],next:'31'}),calls=[];
 const api=async path=>{calls.push(path);if(path==='jobs')return {jobs:[{id:'new',state:'queued'},...jobs.slice(0,29).map(j=>({...j,state:'completed'}))],next:'28'};return {job:{id:'30',state:'failed',error:'Controlled failure'}};};
 const update=await pollJobList(api,previous),concurrent=appendJobPage(previous,{jobs:[{id:'32',state:'completed'}],next:'32'});
 const merged=mergeJobPoll(concurrent,update);
 assert.deepEqual(calls,['jobs','jobs/30']);assert.equal(merged.next,'32');assert.equal(merged.jobs[0].id,'new');assert.equal(merged.jobs.find(j=>j.id==='0').state,'completed');assert.equal(merged.jobs.find(j=>j.id==='30').state,'failed');assert.ok(merged.jobs.some(j=>j.id==='32'));
 const appended=appendJobPage(merged,{jobs:[{id:'0',state:'running'},{id:'33',state:'completed'}],next:null});assert.equal(appended.jobs.find(j=>j.id==='0').state,'completed');assert.equal(new Set(appended.jobs.map(j=>j.id)).size,appended.jobs.length);assert.equal(appended.next,null);
});
test('planner repairs one invalid unit combination and accounts for both real request usages',async()=>{
 const spec={...defaultDatasetSpec('agent_time'),calculatedMetrics:[ratio],metrics:['available','calc_share'],charts:['bar']};
 let calls=0;
 const result=await requestValidatedPlan({messages:[{role:'user',content:'Only show the calculated share.'}]},async(path,{body})=>{
  calls++;assert.equal(path,'/ai/chat/completions');
  if(calls===2){assert.match(body.messages.at(-1).content,/same unit/);spec.metrics=['calc_share'];}
  return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'report',message:'Share by agent.',spec})}}],usage:{prompt_tokens:10,completion_tokens:20}};
 });
 assert.equal(calls,2);assert.equal(result.validationRepairs,1);assert.deepEqual(result.plan.spec.metrics,['calc_share']);assert.deepEqual(result.usage,{inputTokens:20,outputTokens:40});
});
test('planner bounds correction attempts and never retries provider failures or truncated output',async()=>{
 let calls=0;
 await assert.rejects(requestValidatedPlan({messages:[]},async()=>{calls++;return {choices:[{finish_reason:'stop',message:{content:'invalid'}}]};}),e=>e.status===502);assert.equal(calls,2);
 calls=0;await assert.rejects(requestValidatedPlan({messages:[]},async()=>{calls++;return {choices:[{finish_reason:'length',message:{content:'{}'}}]};}),e=>e.status===502);assert.equal(calls,1);
 calls=0;await assert.rejects(requestValidatedPlan({messages:[]},async()=>{calls++;throw Error('Provider unavailable');}),/Provider unavailable/);assert.equal(calls,1);
});
test('safe calculated measures preserve units and missing evidence for all contract versions',()=>{
 const spec=parseSpec({...defaultDatasetSpec('agent_time'),calculatedMetrics:[ratio],metrics:['calc_share'],charts:['bar','table']});
 const r=applyCalculatedMetrics({spec,rows:[{key:'a',available:10,busy:20},{key:'b',available:10,busy:80},{key:'missing',available:null,busy:10}],totals:{available:20,busy:100}});
 assert.deepEqual(r.rows.map(row=>row.calc_share),[50,12.5,null]);assert.equal(r.totals.calc_share,20);assert.equal(chartOptions(r,'bar').yAxis.name,'%');
 assert.equal(evaluateFormula({op:'divide',left:{value:1},right:{value:0}},{}),null);
 for(const d of ['queue_traffic','routing_offers','outbound_attempts']){
  const base=defaultDatasetSpec(d),formula={id:'calc_double',label:'Double',unit:'count',expression:{op:'multiply',left:{metric:base.metrics[0]},right:{value:2}}};
  assert.equal(parseSpec({...base,calculatedMetrics:[formula],metrics:[formula.id],charts:['bar']}).calculatedMetrics.length,1);
 }
});
test('formula validation rejects code, cross-dataset references, invalid units, cycles and excessive depth',()=>{
 const base=defaultDatasetSpec('agent_time'),make=m=>({...base,calculatedMetrics:[m],metrics:[m.id],charts:['table']});
 for(const patch of [{expression:{metric:'password'}},{expression:{code:'process.env'}},{id:'available'},{unit:'seconds'},{expression:{metric:'calc_share'}}])assert.throws(()=>parseSpec(make({...ratio,...patch})));
 const invalid={id:'calc_bad',label:'Bad',unit:'count',expression:{op:'add',left:{metric:'final'},right:{metric:'averageScorePct'}}};
 assert.throws(()=>parseSpec({...defaultDatasetSpec('quality_evaluations'),calculatedMetrics:[invalid],metrics:[invalid.id],charts:['table']}));
 let expression={value:1};for(let i=0;i<20;i++)expression={op:'add',left:expression,right:{value:1}};
 assert.throws(()=>parseSpec(make({...ratio,expression})),/at most 32 nodes/);
 assert.throws(()=>parseSpec({...base,calculatedMetrics:[ratio],metrics:['available','calc_share'],charts:['bar']}),/same unit/);
 assert.throws(()=>parseSpec({...base,calculatedMetrics:[ratio],metrics:['calc_share'],charts:['pie']}),/Calculated measures/);
});
test('Other ranking computes weighted scores from raw denominators, keeps nulls last and does not mutate full data',()=>{
 const spec=parseSpec({...defaultDatasetSpec('quality_evaluations'),metrics:['averageScorePct'],charts:['bar','table'],display:{sortMetric:'averageScorePct',direction:'desc',limit:1,other:true}});
 const rows=[{key:'a',averageScorePct:100,scoreSum:100,scored:1},{key:'b',averageScorePct:80,scoreSum:80,scored:1},{key:'c',averageScorePct:20,scoreSum:60,scored:3},{key:'d',averageScorePct:null,scoreSum:null,scored:0}];
 const r={spec,rows},ranked=rankedRows(r);assert.equal(ranked.length,2);assert.equal(ranked[0].key,'a');assert.equal(ranked[1].averageScorePct,35);assert.equal(rows.length,4);
 assert.equal(dataset(r).rows.length,4);assert.equal(chartOptions(r,'bar').series[0].data[1],35);
 assert.throws(()=>parseSpec({...spec,comparison:{period:'previous_period'}}),/Other groups/);
});
test('pivot tables preserve stable identities, numeric values and unavailable days in exports',()=>{
 const spec=parseSpec({...defaultDatasetSpec('wfm_schedule'),groupBy:'agent_day',charts:['pivot'],metrics:['scheduledSeconds']});
 const rows=[{key:'1',date:'2026-11-02',dimensions:{agent:{id:'a',label:'Same name'}},scheduledSeconds:3600},{key:'2',date:'2026-11-03',dimensions:{agent:{id:'b',label:'Same name'}},scheduledSeconds:7200}];
 const result={spec,rows,totals:{total:2,scheduledSeconds:10800},window:{},coverage:{records:2,basis:'Test'},warnings:[]};
 const pivot=pivotData(result);assert.deepEqual(pivot.rows,[['Same name',3600,null],['Same name',null,7200]]);assert.ok(pivot.headers[1].endsWith('(seconds)'));assert.deepEqual(dataset(result,'pivot'),pivot);
 assert.equal(reportSections(result).find(s=>s.id==='pivot').chart,false);
 assert.throws(()=>parseSpec({...spec,groupBy:'agent'}),/group-and-day/);
});
test('drill-down uses stable dimension IDs, preserves filters and creates a fresh local-date definition',()=>{
 const spec=parseSpec({...defaultDatasetSpec('quality_evaluations','Europe/Warsaw'),groupBy:'form_version_day'});
 const result={spec,rows:[{key:'row',date:'2026-10-25',dimensions:{form_version:{id:'f:1',label:'Untrusted display label'}}}]};
 const drill=drillSpec(result,'row','agent');assert.deepEqual(drill.formVersionIds,['f:1']);assert.equal(drill.fromDate,'2026-10-25');assert.equal(drill.toDateExclusive,'2026-10-26');assert.equal(drill.timezone,'Europe/Warsaw');assert.equal(drill.groupBy,'agent');assert.ok(!drill.comparison);
 assert.throws(()=>drillSpec(result,'forged','agent'));
 assert.equal(scopeDigest({restricted:false}),scopeDigest({restricted:false,_reportingOwner:'actor',_reportingPermission:'reports:export'}));
});
