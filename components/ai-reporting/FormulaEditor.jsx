'use client';
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Checkbox} from '@/components/ui/checkbox';
import {useUiText} from '@/components/i18n/use-ui-text';
import {baseMetricsFor} from '@/lib/ai-reporting/spec.mjs';
import {formulaErrors} from '@/lib/ai-reporting/formulas.mjs';

export default function FormulaEditor({spec,disabled,onChange}) {
  const tUi=useUiText(),metrics=baseMetricsFor(spec),[label,setLabel]=useState(''),[left,setLeft]=useState(metrics[0].id),[right,setRight]=useState(metrics[1]?.id||metrics[0].id),[op,setOp]=useState('divide'),[percent,setPercent]=useState(true),[error,setError]=useState('');
  const formulas=spec.calculatedMetrics||[],style='rounded-md border bg-background p-2 text-sm';
  const add=()=>{
    const a=metrics.find(m=>m.id===left).unit,b=metrics.find(m=>m.id===right).unit;
    const unit=op==='divide'?(a===b?'number':a):op==='multiply'?(a==='number'?b:a):a;
    const asPercent=op==='divide'&&a===b&&percent,base={op,left:{metric:left},right:{metric:right}};
    const formula={id:'calc_'+crypto.randomUUID().replaceAll('-','').slice(0,12),label:label.trim(),unit:asPercent?'percent':unit,
      expression:asPercent?{op:'multiply',left:base,right:{value:100}}:base};
    const errors=formulaErrors({...spec,calculatedMetrics:[...formulas,formula]},metrics);
    if(errors.length){setError(errors[0]);return;}
    onChange({calculatedMetrics:[...formulas,formula],metrics:[formula.id],charts:['bar','table']});setError('');setLabel('');
  };
  return <details className="rounded-xl border bg-background p-3" data-testid="formula-editor"><summary className="cursor-pointer text-sm font-medium">{tUi('Calculated measures')}</summary><div className="mt-3 space-y-3"><p className="text-xs text-muted-foreground">{tUi('Combine native aggregate measures with unit checks. Ratios use combined numerators and denominators. Missing values and division by zero remain unavailable.')}</p>{formulas.map(m=><div key={m.id} className="flex items-center justify-between gap-2 rounded border p-2 text-sm"><span>{m.label} · {tUi(m.unit)}</span><Button size="sm" variant="ghost" disabled={disabled} onClick={()=>{const selected=spec.metrics.filter(id=>id!==m.id);onChange({calculatedMetrics:formulas.filter(f=>f.id!==m.id),metrics:selected.length?selected:[metrics[0].id]});}}>{tUi('Remove')}</Button></div>)}{formulas.length<5&&<><Label className="grid gap-1">{tUi('Measure name')}<Input value={label} maxLength={100} disabled={disabled} onChange={e=>setLabel(e.target.value)}/></Label><Label className="grid gap-1">{tUi('First measure')}<select className={style} disabled={disabled} value={left} onChange={e=>setLeft(e.target.value)}>{metrics.map(m=><option key={m.id} value={m.id}>{tUi(m.label)}</option>)}</select></Label><Label className="grid gap-1">{tUi('Operation')}<select className={style} disabled={disabled} value={op} onChange={e=>setOp(e.target.value)}>{[['add','Add'],['subtract','Subtract'],['multiply','Multiply'],['divide','Divide']].map(([id,title])=><option key={id} value={id}>{tUi(title)}</option>)}</select></Label><Label className="grid gap-1">{tUi('Second measure')}<select className={style} disabled={disabled} value={right} onChange={e=>setRight(e.target.value)}>{metrics.map(m=><option key={m.id} value={m.id}>{tUi(m.label)}</option>)}</select></Label>{op==='divide'&&<label className="flex gap-2 text-sm"><Checkbox checked={percent} disabled={disabled} onCheckedChange={v=>setPercent(v===true)}/>{tUi('Express a dimensionless ratio as a percentage')}</label>}{error&&<p role="alert" className="text-xs text-destructive">{tUi(error)}</p>}<Button size="sm" disabled={disabled||!label.trim()} onClick={add}>{tUi('Add calculated measure')}</Button></>}</div></details>;
}
