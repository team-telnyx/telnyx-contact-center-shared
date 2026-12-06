import {rankedRows} from './ranking.mjs';
import {chartMetricUnit} from './formulas.mjs';
import { extendedChart } from './chart-extended.mjs';
import { visualization } from './visualizations.mjs';
import { datasetId, metricsFor } from './spec.mjs';
import { durationDataset } from './operational-catalog.mjs';
export const STATUS_COLORS = { available: '#16a34a', busy: '#0284c7', wrapup: '#8b5cf6', break: '#d97706', other: '#64748b', offline: '#a1a1aa', unknown: '#dc2626',
  answered: '#16a34a', abandoned: '#dc2626', pending: '#0284c7', met: '#16a34a', breached: '#dc2626', unserved: '#d97706', excluded: '#8b5cf6', disabled: '#64748b', not_configured: '#a1a1aa', unavailable: '#db2777' };
export const CHART_ROW_LIMIT = 50;
export const chartRowCount = result => result.comparison?.rows.length ?? result.rows.length;
export function chartLabel(row) { return row.dimensions ? [row.date,...Object.values(row.dimensions).map(v=>v.label)].filter(Boolean).join(' · ') : [row.date, row.agent, row.queue, row.channel,row.direction].filter(Boolean).join(' · '); }
export function chartOptions(result, kind, dark = false, tUi = text => text) {
  const metrics = metricsFor(result.spec).filter(m => result.spec.metrics.includes(m.id)).map(m => ({ ...m, label: tUi(m.label) }));
  const comparison = result.comparison, rows = rankedRows(result,CHART_ROW_LIMIT);
  const unit=chartMetricUnit(result.spec);
  const time = durationDataset(result.spec), divisor = time ? 3600 : 1;
  const foreground = dark ? '#e4e4e7' : '#27272a', muted = dark ? '#52525b' : '#e4e4e7';
  const common = { animation: false, backgroundColor: 'transparent', textStyle: { color: foreground, fontFamily: 'Arial, sans-serif' },
    color: metrics.map((m,i) => STATUS_COLORS[m.id]||['#16a34a','#0284c7','#8b5cf6','#d97706','#64748b','#dc2626'][i%6]), aria: { enabled: true },
    legend: { type: 'scroll', bottom: 0, textStyle: { color: foreground } }, tooltip: { trigger: kind === 'donut' ? 'item' : 'axis', renderMode: 'richText' } };
  const extended=extendedChart(result,kind,{common,metrics,rows,divisor,foreground,muted,chartLabel,tUi});
  if(extended)return extended;
  if (['donut','pie','rose'].includes(kind)) {
    const periods = comparison ? [[tUi('Current'),result.totals,'25%'],[tUi('Baseline'),comparison.baseline.totals,'75%']] : [['',result.totals,'50%']];
    return { ...common,
      ...(comparison ? { title:periods.map(([name,,left]) => ({text:name,left,top:8,textAlign:'center',textStyle:{color:foreground,fontSize:13}})) } : {}),
      series:periods.map(([name,totals,center]) => ({ name,type:'pie',stillShowZeroSum:false,minShowLabelAngle:1,
        radius:comparison ? [kind==='donut'?'25%':0,'43%'] : [kind==='donut'?'42%':0,'68%'],center:[center,'45%'],...(kind==='rose'?{roseType:'radius'}:{}),
        label:{color:foreground,formatter:comparison ? '{d}%' : '{b}: {d}%'},
        data:metrics.map(m => ({name:m.label,value:totals[m.id]/divisor})) })) };
  }
  const options = { ...common, grid: { top: 24, left: 65, right: 24, bottom: 110 },
    xAxis: { type: 'category', data: rows.map(chartLabel), axisLabel: { color: foreground, rotate: rows.length > 7 ? 35 : 0, width: 110, overflow: 'truncate' } },
    yAxis: { type: 'value', name: time ? tUi('Hours') : unit==='percent'?'%':unit==='number'?tUi('Value'):tUi('Count'), minInterval: time||unit!=='count' ? 0 : 1, nameTextStyle: { color: foreground }, axisLabel: { color: foreground }, splitLine: { lineStyle: { color: muted } } },
    series: metrics.flatMap(m => (comparison ? ['current','baseline'] : ['current']).map(side => ({
      name:comparison ? `${m.label} · ${side === 'current' ? tUi('Current') : tUi('Baseline')}` : m.label,
      type:['line','area','stackedArea','stepLine'].includes(kind) ? 'line' : 'bar',...(['stackedBar','normalizedBar','stackedArea'].includes(kind) ? {stack:side} : {}),
      ...(['area','stackedArea'].includes(kind)?{areaStyle:{opacity:side==='baseline'?.12:.3}}:{}),...(kind==='stepLine'?{step:'end'}:{}),
      itemStyle:{color:STATUS_COLORS[m.id],opacity:side === 'baseline' ? 0.5 : 1},
      lineStyle:{color:STATUS_COLORS[m.id],type:side === 'baseline' ? 'dashed' : 'solid'},
      data:rows.map(r => {const value=(comparison ? r[side] : r)?.[m.id];const part=comparison?r[side]:r,total=part?metrics.reduce((s,m)=>s+(part[m.id]||0),0):0;return value == null ? null : kind==='normalizedBar'?(total?100*value/total:null):value/divisor;}),
      connectNulls:false,showSymbol:rows.length<20,
    }))) };
  if(kind==='normalizedBar'){options.yAxis.name='%';options.yAxis.max=100;}
  if(kind==='horizontalBar'){[options.xAxis,options.yAxis]=[options.yAxis,options.xAxis];options.yAxis.axisLabel.rotate=0;options.grid.left=140;}
  return options;
}
export function staticChartKind(kind){return visualization(kind)?.fallback||kind;}
