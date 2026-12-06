import {chartMetricUnit} from './formulas.mjs';
import { visualization } from './visualizations.mjs';
import { durationDataset } from './operational-catalog.mjs';
const quartile=(a,p)=>{const i=(a.length-1)*p,lo=Math.floor(i);return a[lo]+(a[Math.ceil(i)]-a[lo])*(i-lo);};
export function extendedChart(result,kind,{common,metrics,rows,divisor,foreground,muted,chartLabel,tUi}) {
  const labels=rows.map(chartLabel), values=rows.map(r=>metrics.map(m=>r[m.id]==null?null:r[m.id]/divisor));
  const maximum=Math.max(1,...values.flat().filter(v=>v!=null));
  const colors=common.color,unit=divisor===3600?tUi('Hours'):chartMetricUnit(result.spec)==='percent'?'%':chartMetricUnit(result.spec)==='number'?tUi('Value'):tUi('Count');
  const clean={...common,legend:{...common.legend,show:false},tooltip:{...common.tooltip,trigger:'item'}};
  if(kind==='heatmap')return {...clean,grid:{top:30,left:120,right:35,bottom:105},
    xAxis:{type:'category',data:labels,axisLabel:{color:foreground,rotate:35,width:90,overflow:'truncate'}},
    yAxis:{type:'category',data:metrics.map(m=>m.label),axisLabel:{color:foreground}},
    visualMap:{min:0,max:maximum,calculable:false,orient:'horizontal',bottom:0,left:'center',textStyle:{color:foreground},inRange:{color:['#ecfdf5','#059669','#064e3b']}},
    series:[{type:'heatmap',data:values.flatMap((v,x)=>v.flatMap((value,y)=>value==null?[]:[{value:[x,y,value],label:{color:value>maximum*.55?'#ffffff':'#18181b'}}])),label:{show:rows.length<=10,color:foreground,formatter:p=>Number(p.value[2].toFixed(2)).toString()}}]};
  if(['treemap','sunburst'].includes(kind))return {...clean,series:[{type:kind,radius:kind==='sunburst'?[0,'85%']:undefined,
    roam:false,nodeClick:false,breadcrumb:{show:false},label:{color:foreground},
    data:rows.map((r,i)=>({name:labels[i],children:metrics.map((m,j)=>({name:m.label,value:values[i][j],itemStyle:{color:colors[j]}}))}))}]};
  if(kind==='radar')return {...common,tooltip:{...common.tooltip,trigger:'item'},
    radar:{indicator:metrics.map((m,j)=>({name:m.label,max:Math.max(5,Math.ceil(Math.max(0,...values.slice(0,6).map(v=>v[j]||0))/5)*5)})),axisName:{color:foreground},splitLine:{lineStyle:{color:muted}}},
    series:[{type:'radar',data:values.slice(0,6).map((v,i)=>({name:labels[i],value:v}))}]};
  if(['scatter','bubble','scatter3d'].includes(kind)){
    const data=values.map((v,i)=>({name:labels[i],value:v})).filter(({value:v})=>v[0]!=null&&v[1]!=null&&(!['bubble','scatter3d'].includes(kind)||v[2]!=null));
    if(kind==='scatter3d')return {...clean,...axes3d(metrics.map(m=>m.label).slice(0,3),foreground),series:[{type:'scatter3D',data,symbolSize:10,itemStyle:{color:colors[0]},shading:'color'}]};
    const max=Math.max(1,...values.map(v=>v[2]||0));
    return {...clean,...(kind==='bubble'?{graphic:{type:'group',right:20,top:0,children:[{type:'circle',shape:{cx:5,cy:5,r:5},style:{fill:colors[0]}},{type:'text',left:16,style:{text:metrics[2].label+' (0–'+Number(max.toFixed(2))+' '+unit+')',fill:foreground,fontSize:11}}]}}:{}),grid:{left:65,right:35,top:35,bottom:65},xAxis:{type:'value',name:metrics[0].label,nameLocation:'middle',nameGap:35},yAxis:{type:'value',name:metrics[1].label},
      series:[{type:'scatter',data,symbolSize:kind==='bubble'?v=>Math.max(4,40*Math.sqrt(Math.max(0,v[2]||0)/max)):10}]};
  }
  if(kind==='boxplot'){
    const source=result.rows; // Distribution must include every group, not a chart slice.
    const data=metrics.map(m=>{const a=source.filter(r=>r[m.id]!=null).map(r=>r[m.id]/divisor).filter(Number.isFinite).sort((a,b)=>a-b);return a.length?[a[0],quartile(a,.25),quartile(a,.5),quartile(a,.75),a.at(-1)]:[];});
    return {...clean,grid:{left:65,right:30,top:30,bottom:65},xAxis:{type:'category',data:metrics.map(m=>m.label)},yAxis:{type:'value',name:unit},series:[{type:'boxplot',data,boxWidth:['20%','50%']}]};
  }
  if(kind==='calendar'){
    const data=result.rows.map(r=>[r.date,metrics.reduce((s,m)=>s+(r[m.id]||0)/divisor,0)]),years=[...new Set(data.map(d=>d[0].slice(0,4)))];
    return {...clean,visualMap:{min:0,max:Math.max(1,...data.map(d=>d[1])),orient:'horizontal',bottom:0,left:'center',textStyle:{color:foreground},inRange:{color:['#ecfdf5','#059669','#064e3b']}},
      calendar:years.map((year,i)=>({range:year,top:30+i*140,left:45,right:15,cellSize:['auto',14],yearLabel:{color:foreground},monthLabel:{color:foreground},dayLabel:{color:foreground},itemStyle:{color:muted,borderColor:foreground}})),
      series:years.map((year,i)=>({type:'heatmap',coordinateSystem:'calendar',calendarIndex:i,data:data.filter(d=>d[0].startsWith(year))}))};
  }
  if(kind==='gauge'){
    const value=result.spec.dataset==='sla'?result.totals.slaPct:result.totals.coveragePct;
    return {...clean,series:[{type:'gauge',min:0,max:100,progress:{show:true},axisLine:{lineStyle:{width:16}},axisLabel:{color:foreground},detail:{color:foreground,formatter:v=>Number(v.toFixed(1))+'%'},data:value==null?[]:[{value,name:result.spec.dataset==='sla'?tUi('SLA (%)'):tUi('Coverage')}]}],
      ...(value==null?{title:{text:tUi('No evaluated evidence'),left:'center',top:'center',textStyle:{color:foreground}}}:{})};
  }
  if(kind==='bar3d')return {...clean,...axes3d([tUi('Group'),tUi('Measure'),unit],foreground),
    xAxis3D:{type:'category',name:tUi('Group'),data:labels,axisLabel:{color:foreground}},yAxis3D:{type:'category',name:tUi('Measure'),data:metrics.map(m=>m.label),axisLabel:{color:foreground}},
    visualMap:{min:0,max:maximum,show:false,inRange:{color:['#6ee7b7','#059669','#064e3b']}},
    series:[{type:'bar3D',shading:'lambert',data:values.flatMap((v,x)=>v.flatMap((value,y)=>value==null?[]:[[x,y,value]])),label:{show:false}}]};
  return null;
}
function axes3d(names,color){return {grid3D:{boxWidth:120,boxDepth:80,viewControl:{autoRotate:false,distance:220},axisLine:{lineStyle:{color}},axisPointer:{show:true},light:{main:{intensity:1.1},ambient:{intensity:.5}}},
  xAxis3D:{type:'value',name:names[0]},yAxis3D:{type:'value',name:names[1]},zAxis3D:{type:'value',name:names[2]}};}
export function chartCaption(spec,kind){
  const v=visualization(kind);
  if(kind==='normalizedBar')return 'Values are percentages of selected measures within each group.';
  if(kind==='radar')return 'Radar shows the first six groups; each measure has its own labeled scale.';
  if(kind==='boxplot')return 'Distribution across all report groups; whiskers show the minimum and maximum.';
  if(kind==='gauge')return 'Percentage based on overall evidence, not an average of group percentages.';
  if(v?.fallback)return 'Interactive 3D requires WebGL. PDF and previews use the corresponding 2D projection.';
  return durationDataset(spec)?'Values in hours.':chartMetricUnit(spec)==='percent'?'Values are percentages.':chartMetricUnit(spec)==='number'?'Values follow the selected measure units.':'Values are outcome counts.';
}
