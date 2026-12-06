import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import Papa from 'papaparse';
import { defaultSpec } from '../lib/ai-reporting/spec.mjs';
import { reportSections, reportCsvExport, reportHtml, reportXlsxExport, exportReport } from '../lib/ai-reporting/exports.mjs';

function fixture() {
  const spec={...defaultSpec('UTC'),title:'Complete report <test>',metrics:['available','busy','wrapup'],charts:['table','bar3d','donut','scatter3d']};
  const rows=Array.from({length:61},(_,i)=>({key:String(i),agent:i?'Agent '+i:'=HYPERLINK("bad")',date:'2026-11-02',available:1.234+i,busy:2,wrapup:3,unknown:0,loggedInSeconds:6.234+i,coveragePct:100}));
  return {spec,rows,totals:{available:1905.274,busy:122,wrapup:183,unknown:0,loggedInSeconds:2210.274,coveragePct:100},agentCount:61,runId:'full-export-fixture',metricVersion:'v1',window:{from:'2026-11-02',to:'2026-11-03',fromDate:'2026-11-02',toDateExclusive:'2026-11-03',requestedTo:'2026-11-03',asOf:'2026-11-11',timezone:'UTC'},coverage:{basis:'Controlled historical evidence'},warnings:['<script>untrusted</script>']};
}
test('complete PDF contains KPI summary and each selected view in on-screen order, exactly once',()=>{
  const result=fixture(),html=reportHtml(result,'report');
  const headings=[...html.matchAll(/<h2>(.*?)<\/h2>/g)].map(m=>m[1]);
  assert.deepEqual(headings,['Summary','Data table','3D bars','Measure mix','3D scatter','Metadata']);
  assert.equal((html.match(/<svg/g)||[]).length,3);assert.ok(html.includes('Agent 60'));assert.ok(html.includes('2210.274'));assert.ok(html.includes('first 50 of 61'));
  assert.ok(!html.includes('<script>'));assert.ok(html.includes('&lt;script&gt;'));
});
test('complete CSV has one rectangular schema, all selected views, full groups and formula-safe labels',()=>{
  const result=fixture(),csv=reportCsvExport(result).toString();
  const parsed=Papa.parse(csv,{header:true,skipEmptyLines:true});assert.deepEqual(parsed.errors,[]);
  const rows=parsed.data;assert.deepEqual([...new Set(rows.map(r=>r['View ID']))],['summary','table','bar3d','donut','scatter3d','metadata']);
  for(const id of ['table','bar3d','scatter3d'])assert.equal(rows.filter(r=>r['View ID']===id).length,61);
  const donut=rows.filter(r=>r['View ID']==='donut');assert.equal(donut.length,3);assert.equal(donut[0].Seconds,'1905.274');
  assert.equal(rows.find(r=>r['View ID']==='table').Agent,"'=HYPERLINK(\"bad\")");
  assert.equal(rows.find(r=>r.Measure==='Logged in').Value,'2210.274');
});
test('complete Excel has ordered sheets, embedded chart images, exact typed data and valid internal image links',async()=>{
  const bytes=await reportXlsxExport(fixture()),book=XLSX.read(bytes,{type:'buffer',cellDates:true}),zip=await JSZip.loadAsync(bytes);
  assert.deepEqual(book.SheetNames,['1 Summary','2 Data table','3 3D bars','4 Measure mix','5 3D scatter','6 Metadata']);
  assert.equal(book.Sheets['2 Data table'].C2.v,1.234);assert.equal(book.Sheets['2 Data table'].B2.t,'d');assert.equal(book.Sheets['2 Data table'].A2.f,undefined);
  assert.equal(book.Sheets['3 3D bars'].C30.v,1.234);assert.equal(book.Sheets['4 Measure mix'].B30.v,1905.274);
  assert.equal(Object.keys(zip.files).filter(p=>/^xl\/media\/.*png$/.test(p)).length,3);
  for(const i of [3,4,5]){
    const xml=await zip.file(`xl/worksheets/sheet${i}.xml`).async('string');assert.ok(xml.includes('<drawing r:id="rIdReportImage"'));assert.ok(xml.includes('xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'));
    const rels=await zip.file(`xl/worksheets/_rels/sheet${i}.xml.rels`).async('string');assert.ok(rels.includes(`../drawings/report${i}.xml`));
    const png=await zip.file(`xl/media/report${i}.png`).async('nodebuffer');assert.equal(png.subarray(1,4).toString(),'PNG');
    assert.ok((await zip.file('[Content_Types].xml').async('string')).includes(`/xl/drawings/report${i}.xml`));
  }
});
test('full export preserves unavailable KPIs and comparison totals, notes, and both periods',async()=>{
  const result=fixture();result.spec.charts=['table'];result.totals.coveragePct=null;
  result.comparison={mode:'previous_period',metrics:[{id:'available',label:'Available',unit:'seconds'}],totals:{available:{current:12,baseline:10,delta:2,changePct:20}},rows:[{agent:'A',date:'2026-11-02',baselineDate:'2026-10-26',changes:{available:{current:12,baseline:10,delta:2,changePct:20,status:'complete'}}}],baseline:{window:{from:'2026-10-26',to:'2026-10-27'},totals:{coveragePct:null},metricVersion:'v1',warnings:['Missing baseline evidence']},notes:['No calculated change for incomplete evidence.']};
  const sections=reportSections(result);assert.equal(sections[0].data.rows.at(-1)[1],null);assert.deepEqual(sections[1].data.rows[0],['Available','seconds',12,10,2,20]);
  const book=XLSX.read(await reportXlsxExport(result),{type:'buffer',cellDates:true});assert.equal(book.Sheets['3 Data table'].B2.t,'d');assert.equal(book.Sheets['3 Data table'].C2.t,'d');
  assert.ok(reportCsvExport(result).toString().includes('No calculated change for incomplete evidence.'));
});
test('report scope is allowlisted, while unknown widgets remain rejected and single-view exports stay unchanged',async()=>{
  const result=fixture();assert.equal((await exportReport(result,'csv','report')).type,'text/csv; charset=utf-8');
  await assert.rejects(exportReport(result,'csv','not-a-view'));
  const csv=(await exportReport(result,'csv','donut')).bytes.toString();assert.ok(csv.startsWith('\uFEFF"Status","Seconds"'));assert.ok(!csv.includes('View ID'));
  result.spec.charts=['donut'];assert.deepEqual(reportSections(result).map(s=>s.id),['summary','donut','data','metadata']);
});

test('chat PNG exports use the selected chart and reject tables and unknown widgets', async () => {
  const result = fixture();
  const {bytes,type} = await exportReport(result,'png','donut');
  assert.equal(type,'image/png');
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  for(const kind of ['table','report','all','unknown']) await assert.rejects(exportReport(result,'png',kind));
});

test('PowerPoint and Word preserve summary, period, charts and provenance as Office files', async () => {
  for (const format of ['pptx','docx']) {
    const result = fixture();
    const {bytes, type} = await exportReport(result,format,'report');
    const zip = await JSZip.loadAsync(bytes);
    assert.match(type,/officedocument/);
    const parts = format === 'pptx' ? zip.file(/^ppt\/slides\/slide\d+\.xml$/) : [zip.file('word/document.xml')];
    if (format === 'pptx') assert.ok(parts.length >= 3);
    const text = (await Promise.all(parts.map(p => p.async('string')))).join('');
    for (const phrase of [result.runId,'2026-11-02','Agent 1','Coverage','Complete report &lt;test&gt;']) assert.ok(text.includes(phrase), phrase);
    assert.ok(zip.file(/\/media\/.*\.png$/).length >= 1);
  }
});
