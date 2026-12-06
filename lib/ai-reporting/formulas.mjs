import { handledInteractions, queueWaitMetrics } from './service-metrics.mjs';
import {z} from 'zod';
import {businessMetrics,business} from './business-catalog.mjs';

const expression=z.lazy(()=>z.union([
  z.object({metric:z.string().min(1).max(80)}).strict(),
  z.object({value:z.number().finite().min(-1e9).max(1e9)}).strict(),
  z.object({op:z.enum(['add','subtract','multiply','divide']),left:expression,right:expression}).strict(),
]));
export const calculatedMetricsSchema=z.array(z.object({id:z.string().regex(/^calc_[a-zA-Z0-9_]{1,40}$/),label:z.string().trim().min(1).max(100),
  unit:z.enum(['count','seconds','percent','number']),expression}).strict()).max(5).optional();
export const calculatedMetrics=spec=>(spec.calculatedMetrics||[]).map(m=>({...m,description:'Calculated from aggregate source measures. Missing operands or a zero denominator remain unavailable.',aggregation:'formula'}));
export function formulaErrors(spec,baseMetrics) {
  const errors=[],ids=new Set(),known=new Map(baseMetrics.map(m=>[m.id,m.unit]));
  for(const m of spec.calculatedMetrics||[]){
    if(ids.has(m.id)||known.has(m.id))errors.push('Calculated measure identifiers must be unique.');ids.add(m.id);
    let nodes=0;
    function unit(node,depth=0){
      if(++nodes>32||depth>8)throw Error('A formula may contain at most 32 nodes and eight nested operations.');
      if('metric'in node){if(!known.has(node.metric))throw Error('Formulas may reference only native measures from this dataset.');return known.get(node.metric);}
      if('value'in node)return 'number';
      const a=unit(node.left,depth+1),b=unit(node.right,depth+1);
      if(['add','subtract'].includes(node.op)){if(a!==b)throw Error('Addition and subtraction require matching measure units.');return a;}
      if(node.op==='multiply'){if(a!=='number'&&b!=='number')throw Error('Multiply a measure only by a dimensionless value.');return a==='number'?b:a;}
      if(b==='number')return a;
      if(a===b)return 'number';
      throw Error('Division requires matching units or a dimensionless denominator.');
    }
    try{const inferred=unit(m.expression);if(inferred!==m.unit&&!(inferred==='number'&&m.unit==='percent'))errors.push('The formula result unit does not match its declared unit.');}catch(e){errors.push(e.message);}
  }
  return errors;
}
export function evaluateFormula(node,values) {
  if('metric'in node){const v=values[node.metric];return typeof v==='number'&&Number.isFinite(v)?v:null;}
  if('value'in node)return node.value;
  const a=evaluateFormula(node.left,values),b=evaluateFormula(node.right,values);
  if(a==null||b==null||(node.op==='divide'&&b===0))return null;
  const v=node.op==='add'?a+b:node.op==='subtract'?a-b:node.op==='multiply'?a*b:a/b;
  return Number.isFinite(v)?v:null;
}
export function applyCalculatedMetrics(result) {
  const definitions=result.spec.calculatedMetrics||[];
  for(const row of [...result.rows,result.totals])for(const m of definitions)row[m.id]=evaluateFormula(m.expression,row);
  return result;
}
export function chartMetricUnit(spec) {
  const native=business(spec)?businessMetrics(spec):spec.dataset==='agent_handling'?[handledInteractions]:spec.dataset==='queue_traffic'?queueWaitMetrics:[],custom=calculatedMetrics(spec);
  const fallback=!spec.dataset||spec.dataset==='agent_time'||spec.dataset==='agent_handling'?'seconds':'count';
  const units=new Set((spec.metrics||[]).map(id=>custom.find(m=>m.id===id)?.unit||native.find(m=>m.id===id)?.unit||fallback));
  return !units.size?fallback:units.size===1?[...units][0]:'mixed';
}

export function formulaMetricRefs(spec){
  const refs=new Set(),visit=node=>{if(!node)return;if('metric'in node)refs.add(node.metric);else if('op'in node){visit(node.left);visit(node.right);}};
  for(const m of spec.calculatedMetrics||[])visit(m.expression);return refs;
}
