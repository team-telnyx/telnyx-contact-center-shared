import { queueWaitMetrics } from './service-metrics.mjs';
import {chartMetricUnit} from './formulas.mjs';
import { businessDataset } from './business-catalog.mjs';
// Pure registry shared by validation, AI, gallery and static exports.
export const VISUALIZATIONS = [
  {id:'stackedBar',label:'Stacked bars',description:'Compare the selected measures within each group.',category:'Comparison',comparison:true},
  {id:'bar',label:'Grouped bars',description:'Compare measures side by side without stacking.',category:'Comparison',comparison:true},
  {id:'horizontalBar',label:'Horizontal bars',description:'Read long group labels alongside their values.',category:'Comparison',comparison:true},
  {id:'normalizedBar',label:'100% stacked bars',description:'Share of each selected measure within a group; empty groups remain empty.',category:'Composition',comparison:true},
  {id:'line',label:'Trend',description:'Compare selected measures in report order.',category:'Trends',comparison:true},
  {id:'area',label:'Area',description:'Show each selected measure as a filled trend.',category:'Trends',comparison:true},
  {id:'stackedArea',label:'Stacked area',description:'Show how the selected measures combine through report order.',category:'Trends',comparison:true},
  {id:'stepLine',label:'Step line',description:'Connect discrete reporting buckets without smoothing.',category:'Trends',comparison:true},
  {id:'donut',label:'Measure mix',description:'Share of selected measures across the complete report.',category:'Composition',comparison:true,aggregate:true},
  {id:'pie',label:'Pie',description:'Selected measures as parts of their combined total.',category:'Composition',comparison:true,aggregate:true},
  {id:'rose',label:'Rose chart',description:'Compare selected measure totals using radial sectors.',category:'Composition',comparison:true,aggregate:true},
  {id:'heatmap',label:'Measure heatmap',description:'Compare group and measure values using color.',category:'Patterns'},
  {id:'treemap',label:'Treemap',description:'Nested groups and their selected measure totals.',category:'Composition'},
  {id:'sunburst',label:'Sunburst',description:'Groups and measures shown as two concentric levels.',category:'Composition'},
  {id:'radar',label:'Radar',description:'Compare up to six groups across at least three measures in the same unit.',category:'Patterns',minMetrics:3},
  {id:'scatter',label:'Scatter',description:'One point per group, using the first two selected measures.',category:'Patterns',minMetrics:2},
  {id:'bubble',label:'Bubble',description:'First two measures define position; bubble area represents the third.',category:'Patterns',minMetrics:3},
  {id:'boxplot',label:'Group distribution',description:'Minimum, quartiles, median and maximum of each measure across report groups.',category:'Patterns',aggregate:true},
  {id:'calendar',label:'Calendar heatmap',description:'Daily totals of selected measures. Requires grouping by day.',category:'Trends',daily:true,aggregate:true},
  {id:'gauge',label:'Coverage or SLA gauge',description:'Overall evidence coverage for agent time, or weighted SLA for queue SLA.',category:'Indicators',datasets:['agent_time','sla'],aggregate:true},
  {id:'bar3d',label:'3D bars',description:'Groups × measures × values. Rotate to explore; exports use a labeled heatmap.',category:'3D',fallback:'heatmap'},
  {id:'scatter3d',label:'3D scatter',description:'First three measures define the axes. Exports use a bubble projection.',category:'3D',minMetrics:3,fallback:'bubble'},
  {id:'pivot',label:'Daily pivot table',description:'One row per group, with exact measure values for each local day.',category:'Data',aggregate:true},
  {id:'table',label:'Data table',description:'Exact values, totals and evidence coverage for every group.',category:'Data',comparison:true,aggregate:true},
];
export const visualization = id => VISUALIZATIONS.find(v=>v.id===id);
export function visualizationReason(spec,id) {
  const v=visualization(id);
  if(id==='pivot'&&(!spec.groupBy.endsWith('_day')||spec.comparison))return 'Choose a group-and-day breakdown without comparison for a pivot table.';
  if(!['table','pivot'].includes(id)&&chartMetricUnit(spec)==='mixed')return 'Choose measures in the same unit for this chart, or use a data table.';
  if((spec.calculatedMetrics||[]).some(m=>spec.metrics.includes(m.id))&&['stackedBar','normalizedBar','stackedArea','donut','pie','rose','treemap','sunburst','calendar'].includes(id))return 'Calculated measures require a comparison chart or table.';
  const d=businessDataset(spec);
  if(spec.dataset==='queue_traffic' && spec.metrics.some(metric=>queueWaitMetrics.some(m=>m.id===metric)) && ['stackedBar','normalizedBar','stackedArea','donut','pie','rose','treemap','sunburst','calendar'].includes(id))return 'These measures do not form a disjoint total. Choose a comparison chart.';
  if(d&&!['table','pivot'].includes(id)){
    if(['stackedBar','normalizedBar','stackedArea','donut','pie','rose','treemap','sunburst','calendar'].includes(id)&&!spec.metrics.every(m=>d.composition?.includes(m)))return 'These measures do not form a disjoint total. Choose a comparison chart.';
  }
  if(!v)return 'Unknown visualization.';
  if(spec.dataset==='agent_handling'&&['stackedBar','normalizedBar','stackedArea','donut','pie','rose','treemap','sunburst','calendar'].includes(id))return 'These time measures overlap and have different coverage. Choose a comparison chart instead of a combined total.';
  if(spec.comparison&&!v.comparison)return 'Use this visualization without a period comparison.';
  if(v.minMetrics&&spec.metrics.length<v.minMetrics)return v.minMetrics===2?'Select at least two measures.':'Select at least three measures.';
  if(v.daily&&spec.groupBy!=='day')return 'Group by day to use this visualization.';
  if(v.datasets&&!v.datasets.includes(spec.dataset||'agent_time'))return 'Available for agent coverage and queue SLA.';
  return null;
}
