'use client';
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {useUiText} from '@/components/i18n/use-ui-text';
import {groupsFor} from '@/lib/ai-reporting/spec.mjs';
import {groupLabel,pivotData} from '@/lib/ai-reporting/exploration.mjs';

export function ExplorationPanel({result,disabled,onExplore}) {
  const tUi=useUiText(),[query,setQuery]=useState(''),[selected,setSelected]=useState(''),[group,setGroup]=useState(groupsFor(result.spec).find(([id])=>id!==result.spec.groupBy)?.[0]||'day');
  const rows=result.rows.filter(r=>(groupLabel(r)+' '+(r.date||'')).toLowerCase().includes(query.toLowerCase())).slice(0,100);
  return <details className="mb-4 rounded-xl border bg-background p-3" data-testid="report-exploration"><summary className="cursor-pointer text-sm font-medium">{tUi('Explore a report group')}</summary><div className="mt-3 space-y-3"><p className="text-xs text-muted-foreground">{tUi('Choose a group and another breakdown. This creates a new run using current source data and permissions. Undo returns to the previous snapshot.')}</p><Input aria-label={tUi('Search report groups')} placeholder={tUi('Search report groups')} value={query} onChange={e=>setQuery(e.target.value)}/><Label className="grid gap-1">{tUi('Report group')}<select className="rounded-md border bg-background p-2 text-sm" value={selected} onChange={e=>setSelected(e.target.value)}><option value="">{tUi('Choose a group')}</option>{rows.map(r=><option key={r.key} value={r.key}>{[groupLabel(r),r.date].filter(Boolean).join(' · ')}</option>)}</select></Label>{result.rows.length>100&&<p className="text-xs text-muted-foreground">{tUi('Search to narrow the first 100 matching groups.')}</p>}<Label className="grid gap-1">{tUi('Break down by')}<select className="rounded-md border bg-background p-2 text-sm" value={group} onChange={e=>setGroup(e.target.value)}>{groupsFor(result.spec).filter(([id])=>id!==result.spec.groupBy).map(([id,label])=><option key={id} value={id}>{tUi(label)}</option>)}</select></Label><Button size="sm" disabled={disabled||!selected} onClick={()=>onExplore(selected,group)}>{tUi('Explore group')}</Button></div></details>;
}
export function PivotTable({result}) {
  const tUi=useUiText(),[page,setPage]=useState(0);let data;
  try{data=pivotData(result);}catch(e){return <p role="alert" className="text-sm text-destructive">{tUi(e.message)}</p>;}
  return <div data-testid="report-pivot"><div className="max-h-[540px] overflow-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-card"><tr>{data.headers.map(h=><th key={h} className="whitespace-nowrap border-b p-2 text-left">{tUi(h)}</th>)}</tr></thead><tbody>{data.rows.slice(page*25,(page+1)*25).map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j} className="whitespace-nowrap border-b p-2 tabular-nums">{v==null?'—':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:3}):v}</td>)}</tr>)}</tbody></table></div><div className="mt-3 flex items-center justify-between text-xs"><p>{tUi('Cells retain the exact measure unit; missing groups remain unavailable.')}</p><div className="flex gap-2"><Button size="sm" variant="outline" disabled={!page} onClick={()=>setPage(page-1)}>{tUi('Previous')}</Button><span>{page+1} / {Math.max(1,Math.ceil(data.rows.length/25))}</span><Button size="sm" variant="outline" disabled={(page+1)*25>=data.rows.length} onClick={()=>setPage(page+1)}>{tUi('Next')}</Button></div></div></div>;
}
