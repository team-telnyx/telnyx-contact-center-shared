import {businessMetrics,business} from './business-catalog.mjs';
import {applyCalculatedMetrics,formulaMetricRefs} from './formulas.mjs';

export function otherGroup(rows,spec) {
  const result={key:'__other_groups__',dimensions:{other:{id:'__other_groups__',label:'Other groups'}},date:null};
  const keys=new Set(rows.flatMap(row=>Object.keys(row).filter(key=>typeof row[key]==='number'||row[key]===null)));
  for(const key of keys){const values=rows.map(r=>r[key]).filter(v=>typeof v==='number'&&Number.isFinite(v));result[key]=values.length?values.reduce((a,b)=>a+b,0):null;}
  result.date=null;
  if(!spec.dataset||spec.dataset==='agent_time')result.coveragePct=result.elapsedSeconds?100*result.observedSeconds/result.elapsedSeconds:null;
  if(spec.dataset==='queue_traffic')result.averageWaitSeconds=result.closedVisits?result.waitSeconds/result.closedVisits:null;
  if(spec.dataset==='sla')result.slaPct=result.evaluated?100*result.met/result.evaluated:null;
  if(spec.dataset==='agent_handling')for(const id of ['segmentSeconds','connectedSeconds','wrapupSeconds','handlingSeconds'])result[id+'Average']=result[id+'Count']?result[id]/result[id+'Count']:null;
  if(business(spec))for(const m of businessMetrics(spec).filter(m=>m.aggregation==='ratio'))result[m.id]=result[m.numerator]!=null&&result[m.denominator]>0?m.scale*result[m.numerator]/result[m.denominator]:null;
  applyCalculatedMetrics({spec,rows:[],totals:result});
  return result;
}
export function rankedRows(result,cap=50) {
  const rows=[...(result.comparison?.rows||result.rows)],display=result.spec.display;
  if(display?.sortMetric)rows.sort((a,b)=>{
    const av=(result.comparison?a.current:a)?.[display.sortMetric],bv=(result.comparison?b.current:b)?.[display.sortMetric];
    if(av==null&&bv==null)return a.key.localeCompare(b.key);if(av==null)return 1;if(bv==null)return -1;
    return (display.direction==='asc'?1:-1)*(av-bv)||a.key.localeCompare(b.key);
  });
  const limit=Math.min(cap,display?.limit||cap),selected=rows.slice(0,limit);
  if(display?.other&&!result.comparison&&rows.length>limit)selected.push(otherGroup(rows.slice(limit),result.spec));
  return selected;
}

export const allowsOther=spec=>!spec.comparison&&(spec.display?.limit||50)<50&&!(spec.dataset==='agent_handling'&&[...spec.metrics,...formulaMetricRefs(spec)].some(id=>/P(?:50|90|95)$/.test(id)));
