import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { agentTimeline, aggregateTime, parseSpec, defaultSpec, statusCategory } from '../lib/ai-reporting/spec.mjs';
import { parsePlan } from '../lib/ai-reporting/planner.mjs';
import { scopeDigest } from '../lib/ai-reporting/store.mjs';
import { csvExport, xlsxExport, reportHtml, dataset } from '../lib/ai-reporting/exports.mjs';
const row = (status, from, to, type = 'active') => ({ user_id: 'a', status, status_type: type, started_at: new Date(from), ended_at: new Date(to) });
test('scope identity ignores database ordering but detects revoked membership and changed limits', () => {
  const a={restricted:true,agentIds:['b','a'],teamAgentIds:['a','b'],channels:['voice','chat']};
  assert.equal(scopeDigest(a),scopeDigest({...a,agentIds:['a','b'],teamAgentIds:['b','a'],channels:['chat','voice']}));
  assert.notEqual(scopeDigest(a),scopeDigest({...a,agentIds:['a']}));
  assert.notEqual(scopeDigest(a),scopeDigest({...a,channels:['voice']}));
});
test('historical Wrapup is ACW even when tagged break; Offline is never online', () => {
  assert.equal(statusCategory('Wrapup','break'),'wrapup'); assert.equal(statusCategory('Offline','break'),'offline');
  assert.equal(statusCategory('Lunch','break'),'break'); assert.equal(statusCategory('Agent Not Answering','active'),'other');
});
test('sweep clips evidence, deduplicates equal statuses and marks conflicts unknown', () => {
  const spans = agentTimeline([row('Available',-1000,6000),row('Available',0,4000),row('Busy',3000,8000)],0,10000);
  const totals = spans.reduce((s,r) => { s[r.category]=(s[r.category]||0)+(r.to-r.from)/1000; return s; },{});
  assert.deepEqual(totals,{available:3,unknown:5,busy:2});
  assert.equal(spans.reduce((s,r)=>s+r.to-r.from,0),10000);
});
test('midnight splits conserve exact elapsed seconds; weighted coverage excludes missing evidence', () => {
  const spec=defaultSpec(), agents=[{id:'a',name:'A'},{id:'b',name:'B'}],days=[{date:'one',from:new Date(0),to:new Date(10000)},{date:'two',from:new Date(10000),to:new Date(20000)}];
  const r=aggregateTime(agents,[row('Available',5000,15000)],days,{...spec,groupBy:'day'});
  assert.equal(r.totals.available,10);assert.equal(r.totals.unknown,30);assert.equal(r.totals.coveragePct,25);
  assert.deepEqual(r.rows.map(r=>r.available),[5,5]);assert.equal(r.totals.loggedInSeconds,10);
});
test('strict spec rejects SQL, unknown measures, invalid calendar dates and duplicate chart types', () => {
  assert.throws(()=>parseSpec({...defaultSpec(),sql:'select * from users'}));
  assert.throws(()=>parseSpec({...defaultSpec(),metrics:['salary']}));
  assert.throws(()=>parseSpec({...defaultSpec(),period:'custom',fromDate:'2026-02-30',toDateExclusive:'2026-03-03'}));
  assert.throws(()=>parseSpec({...defaultSpec(),charts:['donut','donut']}));
  assert.throws(()=>parseSpec({...defaultSpec(),timezone:'Europe/Unknown'}));
});
test('planner accepts a clarification and rejects incomplete or executable output', () => {
  assert.deepEqual(parsePlan('{"action":"clarify","message":"Which agent?"}'),{action:'clarify',message:'Which agent?'});
  assert.throws(()=>parsePlan('{"action":"report",')); assert.throws(()=>parsePlan(JSON.stringify({action:'report',message:'Done',spec:{...defaultSpec(),sql:'DROP TABLE users'}})));
});
function fixture() {
  const spec={...defaultSpec(),metrics:['available','unknown']};
  return {...aggregateTime([{id:'a',name:'=HYPERLINK("bad")'}],[row('Available',0,1234)],[{date:'2026-11-02',from:new Date(0),to:new Date(2000)}],spec),
    spec,runId:'fixture',metricVersion:'v1',window:{from:'2026-11-02',to:'2026-11-03',requestedTo:'2026-11-03',asOf:'2026-11-11',timezone:'UTC'},coverage:{basis:'elapsed'},warnings:['<script>alert(1)</script>']};
}
test('CSV neutralizes formula text and preserves exact numeric values and all rows', () => {
  const r=fixture(),csv=csvExport(r).toString();assert.ok(csv.includes("'=HYPERLINK"));assert.ok(csv.includes('"1.234"'));assert.equal(dataset(r).headers.filter(x=>x==='Unknown (seconds)').length,1);
  assert.deepEqual(dataset(r,'donut').rows,[['Available',1.234],['Unknown',0.766]]);
});
test('XLSX round-trip retains numeric precision, literal strings and metadata', () => {
  const book=XLSX.read(xlsxExport(fixture()),{type:'buffer',cellDates:true}),rows=XLSX.utils.sheet_to_json(book.Sheets['Report data'],{header:1});
  assert.equal(rows[1][0],'=HYPERLINK("bad")');assert.equal(rows[1][2],1.234);assert.equal(book.Sheets['Report data'].A2.f,undefined);assert.ok(book.Sheets.Metadata);
});
test('PDF HTML escapes untrusted text and embeds a static SVG chart', () => {
  const html=reportHtml(fixture());assert.ok(html.includes('<svg'));assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));assert.ok(!html.includes('<script>'));assert.ok(html.includes('Run ID'));
});
