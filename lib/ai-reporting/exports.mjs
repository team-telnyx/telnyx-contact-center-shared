import { pivotData } from './exploration.mjs';
import { business, businessColumns, businessSummary, businessDataset } from './business-catalog.mjs';
import * as XLSX from 'xlsx';
import { init } from 'echarts';
import puppeteer from 'puppeteer';
import { metricsFor, datasetId, fail } from './spec.mjs';
import { chartOptions, chartRowCount, CHART_ROW_LIMIT, staticChartKind } from './charts.mjs';
import { visualization } from './visualizations.mjs';
import { chartCaption } from './chart-extended.mjs';
import { comparisonData } from './comparison.mjs';
import { operational, operationalColumns, operationalSummary, durationDataset } from './operational-catalog.mjs';

const activeBrowsers=new Set();
export async function closeReportingBrowsers(){await Promise.allSettled([...activeBrowsers].map(browser=>browser.close()));}
const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export function dataset(result, widget = 'all') {
  if(widget==='pivot')return pivotData(result);
  if (result.comparison) return comparisonData(result,widget);
  if(business(result.spec)){
    const columns=businessColumns(result.spec);
    if(['donut','pie','rose'].includes(widget))return {headers:['Measure','Value'],rows:metricsFor(result.spec).filter(m=>result.spec.metrics.includes(m.id)).map(m=>[m.label,result.totals[m.id]])};
    return {headers:columns.map(c=>c.label+(c.unit==='seconds'?' (seconds)':'')),rows:result.rows.map(row=>columns.map(c=>row[c.id]??null))};
  }
  if(operational(result.spec)){
    const columns=operationalColumns(result.spec);
    if(['donut','pie','rose'].includes(widget))return {headers:['Outcome','Count'],rows:metricsFor(result.spec).filter(m=>result.spec.metrics.includes(m.id)).map(m=>[m.label,result.totals[m.id]])};
    return {headers:columns.map(c=>c.label+(c.unit==='seconds'?' (seconds)':'')),rows:result.rows.map(row=>columns.map(c=>row[c.id]??null))};
  }
  const time = datasetId(result.spec) === 'agent_time';
  const metrics = metricsFor(result.spec).filter(m => result.spec.metrics.includes(m.id));
  if (['donut','pie','rose'].includes(widget)) return { headers: time ? ['Status','Seconds'] : ['Outcome','Count'], rows: metrics.map(m => [m.label,result.totals[m.id]]) };
  if (!time) return { headers: ['Queue','Local date','Channel',...metrics.map(m => m.label),'Total records',
    ...(result.spec.dataset === 'sla' ? ['Evaluated measurements','SLA (%)'] : ['Closed visits','Wait total (seconds)','Average wait (seconds)'])],
    rows: result.rows.map(r => [r.queue || '',r.date || '',r.channel || '',...metrics.map(m => r[m.id]),r.total,
      ...(result.spec.dataset === 'sla' ? [r.evaluated,r.slaPct] : [r.closedVisits,r.waitSeconds,r.averageWaitSeconds])]) };
  const unknown = !metrics.some(m => m.id === 'unknown');
  return { headers: ['Agent', 'Local date', ...metrics.map(m => `${m.label}${m.unit==='seconds'?' (seconds)':''}`), 'Logged in (seconds)', ...(unknown ? ['Unknown (seconds)'] : []), 'Coverage (%)'],
    rows: result.rows.map(r => [r.agent || '', r.date || '', ...metrics.map(m => r[m.id]), r.loggedInSeconds, ...(unknown ? [r.unknown] : []), r.coveragePct]) };
}
export function exportMetadata(result) {
  const time = datasetId(result.spec) === 'agent_time';
  if(business(result.spec))return [['Chart ranking and grouping',JSON.stringify(result.spec.display||{})],['Calculated measures',JSON.stringify(result.spec.calculatedMetrics||[])],['Title',result.spec.title],['Run ID',result.runId],['Dataset',result.spec.dataset],['From',result.window.from],['To exclusive (elapsed)',result.window.to],['Requested end',result.window.requestedTo],['Timezone',result.spec.timezone],['Generated at',result.window.asOf],['Metric version',result.metricVersion],['Grouping',result.spec.groupBy],...businessDataset(result.spec).filters.map(key=>[key,result.spec[key].join(', ')||'All permitted']),['Source records',result.coverage.records],['Coverage basis',result.coverage.basis],...result.warnings.map(w=>['Note',w]),...(result.comparison?[['Baseline from',result.comparison.baseline.window.from],['Baseline to exclusive',result.comparison.baseline.window.to]]:[])];
  if(operational(result.spec))return [['Chart ranking and grouping',JSON.stringify(result.spec.display||{})],['Calculated measures',JSON.stringify(result.spec.calculatedMetrics||[])],['Title',result.spec.title],['Run ID',result.runId],['Dataset',result.spec.dataset],['From',result.window.from],['To exclusive (elapsed)',result.window.to],['Requested end',result.window.requestedTo],['Timezone',result.window.timezone],['Generated at',result.window.asOf],['Metric version',result.metricVersion],['Grouping',result.spec.groupBy],['Agent IDs',result.spec.agentIds.join(', ')||'All permitted'],['Team IDs (current membership)',result.spec.teamIds.join(', ')||'All permitted'],['Queue IDs',result.spec.queueIds.join(', ')||'All permitted'],['Channels',result.spec.channels.join(', ')||'All permitted'],['Directions',result.spec.directions.join(', ')||'All'],['Source records',result.coverage.records],['Coverage basis',result.coverage.basis],...result.warnings.map(w=>['Note',w]),...(result.comparison?[['Baseline from',result.comparison.baseline.window.from],['Baseline to exclusive',result.comparison.baseline.window.to],...result.comparison.baseline.warnings.map(w=>['Baseline note',w])]:[])];
  return [['Chart ranking and grouping',JSON.stringify(result.spec.display||{})],['Calculated measures',JSON.stringify(result.spec.calculatedMetrics||[])],['Title', result.spec.title], ['Run ID', result.runId], ['Dataset', datasetId(result.spec)], ['From', result.window.from], ['To exclusive (elapsed)', result.window.to],
    ['Requested end', result.window.requestedTo], ['Timezone', result.window.timezone], ['Generated at', result.window.asOf],
    ['Metric version', result.metricVersion], ['Grouping', result.spec.groupBy],
    ...(time ? [['Agent IDs', result.spec.agentIds.join(', ') || 'All permitted'], ['Team IDs (current membership)', result.spec.teamIds.join(', ') || 'All permitted'],
      ['Agent count', result.agentCount], ['Coverage (%)', result.totals.coveragePct]] : [
      ['Queue IDs',result.spec.queueIds.join(', ') || 'All permitted'],['Channels',result.spec.channels.join(', ') || 'All permitted'],['Total records',result.totals.total],
      ...(result.spec.dataset === 'sla' ? [['Evaluated measurements',result.totals.evaluated],['SLA (%)',result.totals.slaPct]] : [['Closed visits',result.totals.closedVisits],['Average wait (seconds)',result.totals.averageWaitSeconds]])]),
    ['Coverage basis', result.coverage.basis], ...result.warnings.map(w => ['Note', w]),
    ...(result.comparison ? [['Comparison',result.comparison.mode],['Baseline from',result.comparison.baseline.window.from],
      ['Baseline to exclusive',result.comparison.baseline.window.to],['Baseline metric version',result.comparison.baseline.metricVersion],
      ...(time ? [['Baseline coverage (%)',result.comparison.baseline.totals.coveragePct]] : [['Baseline records',result.comparison.baseline.totals.total],
        ...(result.spec.dataset === 'sla' ? [['Baseline evaluated measurements',result.comparison.baseline.totals.evaluated],['Baseline SLA (%)',result.comparison.baseline.totals.slaPct]] : [['Baseline average wait (seconds)',result.comparison.baseline.totals.averageWaitSeconds]])]),
      ...result.comparison.baseline.warnings.filter(w => !result.warnings.includes(w)).map(w => ['Baseline note',w])] : [])];
}
export function csvCell(value) {
  // Only text can be a formula. Preserve negative numeric values as numbers.
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
  return `"${text.replaceAll('"', '""')}"`;
}
export function csvExport(result, widget) {
  const data = dataset(result, widget);
  return Buffer.from('\uFEFF' + [data.headers, ...data.rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
}
export function xlsxExport(result, widget) {
  const book = XLSX.utils.book_new(), data = dataset(result, widget);
  for (const [name, rows] of [['Report data', [data.headers, ...data.rows]], ['Metadata', exportMetadata(result)]]) {
    const dates = data.headers.flatMap((h,i)=>/date/i.test(h)?[i]:[]);
    const typedRows = name === 'Report data' ? rows.map((r,i) => i ? r.map((v,j) => dates.includes(j) && v ? new Date(v + 'T00:00:00Z') : v) : r) : rows;
    const sheet = XLSX.utils.aoa_to_sheet(typedRows, { cellDates: true, dateNF: 'yyyy-mm-dd' });
    sheet['!cols'] = rows[0].map((_, i) => ({ wch: i === 0 ? 28 : name === 'Metadata' ? 90 : 24 }));
    if (name === 'Report data') sheet['!autofilter'] = { ref: sheet['!ref'] };
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}
// A complete report is a presentation package, distinct from the original
// flat-data export (`all`) and from an individual widget export.
export function reportSections(result) {
  const t = result.totals, time = datasetId(result.spec) === 'agent_time';
  const summary = business(result.spec)?businessSummary(result).map(m=>[m.label,m.value,m.unit]):operational(result.spec)?operationalSummary(result).map(m=>[m.label,m.value,m.unit]):time ? [['Agents',result.agentCount,'count'],['Logged in',t.loggedInSeconds,'seconds'],['Unknown time',t.unknown,'seconds'],['Coverage',t.coveragePct,'percent']]
    : result.spec.dataset === 'sla' ? [['Total records',t.total,'count'],['Evaluated measurements',t.evaluated,'count'],['SLA (%)',t.slaPct,'percent'],['SLA pending',t.pending,'count']]
      : [['Queue visits',t.total,'count'],['Answered visits',t.answered,'count'],['Abandoned visits',t.abandoned,'count'],['Average wait',t.averageWaitSeconds,'seconds']];
  return [
    {id:'summary',label:'Summary',data:{headers:['Measure','Value','Unit'],rows:summary}},
    ...(result.comparison ? [{id:'comparison',label:'Period comparison',data:{headers:['Measure','Unit','Current','Baseline','Change','Change (%)'],rows:result.comparison.metrics.map(m=>{
      const v=result.comparison.totals[m.id];return [m.label,m.unit === 'percent' ? 'percent; change in percentage points' : m.unit,v.current,v.baseline,v.delta,v.changePct];
    })}}] : []),
    ...result.spec.charts.map(kind=>({id:kind,label:visualization(kind)?.label || kind,chart:!['table','pivot'].includes(kind),data:dataset(result,kind)})),
    ...(!result.spec.charts.includes('table') ? [{id:'data',label:'Report data',data:dataset(result)}] : []),
    {id:'metadata',label:'Metadata',data:{headers:['Field','Value'],rows:[...exportMetadata(result),...(result.comparison?.notes || []).map(n=>['Comparison note',n])]}}
  ];
}
export function reportCsvExport(result) {
  const sections=reportSections(result), headers=[...new Set(sections.flatMap(s=>s.data.headers))];
  const lines=[['View ID','View',...headers].map(csvCell).join(',')];let bytes=Buffer.byteLength(lines[0])+5;
  for(const section of sections){
    const columns=headers.map(h=>section.data.headers.indexOf(h));
    for(const row of section.data.rows){
      const line=[section.id,section.label,...columns.map(i=>i<0?'':row[i])].map(csvCell).join(',');bytes+=Buffer.byteLength(line)+2;
      if(bytes>50*1024*1024)throw fail('Export exceeds the 50 MB file limit. Narrow the report or export individual views.',422);
      lines.push(line);
    }
  }
  return Buffer.from('\uFEFF'+lines.join('\r\n')+'\r\n');
}
export function staticChartSvg(result, kind) {
  const chart=init(null,null,{renderer:'svg',ssr:true,width:1040,height:420});
  try {
    const options=chartOptions(result,staticChartKind(kind));
    // Static exports must show every series label without a scrolling legend.
    options.legend={...options.legend,type:'plain',width:980,left:'center',textStyle:{...options.legend.textStyle,fontSize:11}};
    if(options.grid)options.grid.bottom=130;
    chart.setOption(options);return chart.renderToSVGString();
  } finally {chart.dispose();}
}
function exportCaption(result,kind) {
  return (visualization(kind)?.fallback ? 'Static exports use the corresponding labeled 2D projection.'+' '+chartCaption(result.spec,staticChartKind(kind)) : chartCaption(result.spec,kind))
    +(!visualization(kind)?.aggregate && chartRowCount(result)>(result.spec.display?.limit||CHART_ROW_LIMIT) ? (result.spec.display?' Chart follows the configured ranking and group limit. All groups are included in the data table.':` Chart shows the first ${CHART_ROW_LIMIT} of ${chartRowCount(result)} groups. All groups are included in the data table.`) : '');
}
export async function reportXlsxExport(result) {
  const book=XLSX.utils.book_new(),images=[];
  for(const [index,section] of reportSections(result).entries()){
    const {headers,rows}=section.data, start=section.chart?28:0;
    const typed=rows.map(row=>row.map((value,i)=>/date/i.test(headers[i])&&typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?new Date(value+'T00:00:00Z'):value));
    const sheet=XLSX.utils.aoa_to_sheet(section.chart?[[section.label],[exportCaption(result,section.id)],['Static chart snapshot. Editable source data below; charts do not recalculate.']]:[],{cellDates:true});
    XLSX.utils.sheet_add_aoa(sheet,[headers,...typed],{origin:{r:start,c:0},cellDates:true,dateNF:'yyyy-mm-dd'});
    sheet['!cols']=headers.map((_,i)=>({wch:i===0?32:24}));
    sheet['!autofilter']={ref:XLSX.utils.encode_range({r:start,c:0},{r:start+rows.length,c:headers.length-1})};
    if(section.chart){sheet['!rows']=[{hpt:22},{hpt:36},{hpt:22}];sheet['!merges']=[0,1,2].map(r=>({s:{r,c:0},e:{r,c:7}}));}
    const name=`${index+1} ${section.label}`.replace(/[\\/?*\[\]:]/g,' ').slice(0,31);
    XLSX.utils.book_append_sheet(book,sheet,name);
    if(section.chart)images.push({sheet:index+1,svg:staticChartSvg(result,section.id)});
  }
  const bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:true});
  const {withChartImages}=await import('./xlsx-images.mjs');
  return withChartImages(bytes,images);
}
function htmlTable(data) {
  return `<table><thead><tr>${data.headers.map(h=>`<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${data.rows.map(row=>`<tr>${row.map(v=>`<td>${escapeHtml(typeof v==='number'?Number(v.toFixed(3)):v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
export function reportHtml(result, widget = 'all') {
  const selected = ['all','report'].includes(widget) ? result.spec.charts : [widget];
  const chartSection=kind=>`<section><h2>${escapeHtml(visualization(kind)?.label || kind)}</h2>${staticChartSvg(result,kind)}<p>${escapeHtml(exportCaption(result,kind))}</p></section>`;
  const charts = widget === 'report' ? '' : selected.filter(k => !['table','pivot'].includes(k)).map(chartSection).join('');
  const data = dataset(result, widget);
  const contents=widget==='report' ? reportSections(result).map(s=>{
    if(s.chart)return chartSection(s.id);
    const tag=['summary','comparison','metadata'].includes(s.id)?'section':'div';
    return `<${tag}><h2>${escapeHtml(s.label)}</h2>${htmlTable(s.data)}</${tag}>`;
  }).join('')
    : `${charts}<h2>Report data</h2>${htmlTable(data)}<section><h2>Run metadata</h2><table class="metadata">${exportMetadata(result).map(row=>`<tr>${row.map(v=>`<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('')}</table></section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(result.spec.title)}</title><style>
    @page{size:A4 landscape;margin:12mm}body{font:11px Arial,sans-serif;color:#18181b;background:white}h1{font-size:24px}h2{font-size:16px}
    section{break-inside:avoid}svg{width:100%;height:auto}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #d4d4d8;padding:6px;overflow-wrap:anywhere;text-align:left}th{background:#f4f4f5}thead{display:table-header-group}tr{break-inside:avoid}.metadata{font-size:10px}.metadata td{padding:4px}p{line-height:1.5}h2{break-after:avoid}
    </style></head><body><h1>${escapeHtml(result.spec.title)}</h1><p>${escapeHtml(result.window.fromDate)} → ${escapeHtml(result.window.toDateExclusive)} (exclusive), ${escapeHtml(result.spec.timezone)}</p>
    <p>${escapeHtml(result.coverage.basis)}</p>${result.warnings.map(w => `<p>${escapeHtml(w)}</p>`).join('')}
    ${result.comparison ? `<p>Baseline: ${escapeHtml(result.comparison.baseline.window.fromDate)} → ${escapeHtml(result.comparison.baseline.window.toDateExclusive)} (exclusive)</p>${result.comparison.notes.map(n => `<p>${escapeHtml(n)}</p>`).join('')}` : ''}${contents}</body></html>`;
}
let pdfJobs = 0;
export async function pdfExport(result, widget, {background=false}={}) {
  if(background && dataset(result,widget).rows.length>10000)throw fail('Background PDF supports up to 10,000 data rows. Export CSV or Excel for larger reports.',422);
  if (!background && result.rows.length > 2000) throw fail('PDF supports up to 2,000 groups. Narrow the report or export CSV/Excel.', 422);
  if (!background && result.comparison && dataset(result,widget).rows.length > 2000) throw fail('PDF comparisons support up to 2,000 measure rows. Narrow the report or export CSV/Excel.',422);
  if (pdfJobs >= 2) throw fail('PDF exports are busy. Please retry shortly.', 429);
  pdfJobs++;
  let browser;
  try {
    // The standard image already supplies a sandboxed, unprivileged Chromium launcher.
    const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.VIDEO_AI_CHROMIUM_PATH;
    browser = await puppeteer.launch({ headless: true, args: ['--disable-dev-shm-usage'], ...(executablePath ? { executablePath } : {}) });
    activeBrowsers.add(browser);
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', request => request.abort());
    await page.setContent(reportHtml(result, widget), { waitUntil: 'domcontentloaded', timeout: 15000 });
    return Buffer.from(await page.pdf({ format: 'A4', landscape: true, printBackground: true, preferCSSPageSize: true, timeout: 30000 }));
  } finally { try { await browser?.close(); } finally { activeBrowsers.delete(browser);pdfJobs--; } }
}
export async function exportReport(result, format, widget = 'all', options = {}) {
  if (!['all','report'].includes(widget) && !result.spec.charts.includes(widget)) throw fail('This visualization is not in the report.');
  if (widget === 'report' && ['pptx', 'docx'].includes(format)) {
    const { officeExport } = await import('./office.mjs');
    return officeExport(result, format, reportSections(result), kind => exportReport(result, 'png', kind));
  }
  if (format === 'png') {
    if (['all','report','table','pivot'].includes(widget)) throw fail('Choose a chart to export as an image.');
    const { default: sharp } = await import('sharp');
    const bytes = await sharp(Buffer.from(staticChartSvg(result, widget))).flatten({background:'#ffffff'}).png().toBuffer();
    return {bytes, type:'image/png'};
  }
  if (widget === 'report' && format === 'csv') return {bytes:reportCsvExport(result),type:'text/csv; charset=utf-8'};
  if (widget === 'report' && format === 'xlsx') {
    const bytes=await reportXlsxExport(result);
    if(bytes.length>50*1024*1024)throw fail('Export exceeds the 50 MB file limit. Narrow the report or export individual views.',422);
    return {bytes,type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
  }
  if (format === 'csv') return { bytes: csvExport(result, widget), type: 'text/csv; charset=utf-8' };
  if (format === 'xlsx') return { bytes: xlsxExport(result, widget), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  if (format === 'pdf') return { bytes: await pdfExport(result, widget, options), type: 'application/pdf' };
  throw fail('Choose PDF, CSV or XLSX.');
}
