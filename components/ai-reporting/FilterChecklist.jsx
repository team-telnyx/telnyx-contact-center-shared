'use client';
import {useId,useMemo,useState} from 'react';
import {Checkbox} from '@/components/ui/checkbox';
import {Input} from '@/components/ui/input';
import {Button} from '@/components/ui/button';
import {useUiText} from '@/components/i18n/use-ui-text';

// Persisted empty arrays mean "all authorized" in ReportSpec. An explicitly
// cleared selection is kept as an invalid local draft until the user selects
// something, so clearing the UI can never silently run an unrestricted query.
export default function FilterChecklist({field,label,options,value,empty=false,onChange,searchable=true,disabled=false}) {
  const tUi=useUiText(),id=useId(),[query,setQuery]=useState(''),[limit,setLimit]=useState(100);
  const ordered=useMemo(()=>[...options].sort((a,b)=>a.name.localeCompare(b.name)),[options]);
  const selected=new Set(empty?[]:value.length?value:options.map(o=>o.id));
  const matches=ordered.filter(o=>(o.name+' '+o.id).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const allState=selected.size===0?false:selected.size===options.length?true:'indeterminate';
  const toggle=(key,checked)=>{const next=new Set(selected);if(checked)next.add(key);else next.delete(key);onChange(next.size===options.length?[]:[...next],next.size===0);};
  return <section role="group" aria-labelledby={id+'-heading'} className="min-w-0 space-y-3 rounded-lg border bg-background p-3" data-filter={field}>
    <h3 id={id+'-heading'} className="text-sm font-medium">{tUi(label)}</h3>
    {searchable&&<Input id={id} aria-label={tUi('Search')+': '+tUi(label)} placeholder={tUi('Search by name or ID…')} value={query} disabled={disabled} onChange={e=>{setQuery(e.target.value);setLimit(100);}}/>}
    <div className="flex items-center justify-between gap-2 border-b pb-3"><label className="flex cursor-pointer items-center gap-2 text-sm font-medium"><Checkbox checked={allState} disabled={disabled||!options.length} onCheckedChange={checked=>onChange([],checked!==true)} aria-label={tUi('Select all')+': '+tUi(label)} data-action="all"/>{tUi('Select all')}</label><span className="shrink-0 text-xs text-muted-foreground">{selected.size}/{options.length}</span></div>
    <div className="max-h-48 space-y-1 overflow-y-auto" aria-label={tUi(label)}>{matches.slice(0,limit).map(o=><label key={o.id} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1.5 text-sm hover:bg-muted/50"><Checkbox checked={selected.has(o.id)} disabled={disabled} onCheckedChange={checked=>toggle(o.id,checked===true)} aria-label={o.name} data-option-id={o.id}/><span className="min-w-0 break-words">{o.name}</span></label>)}</div>
    {!matches.length&&<p className="text-xs text-muted-foreground">{tUi(options.length?'No matches. Change your search.':'No available items.')}</p>}
    {matches.length>limit&&<Button type="button" size="sm" variant="outline" onClick={()=>setLimit(n=>n+100)}>{tUi('Load more')}</Button>}
    {empty&&<p role="status" className="text-xs text-destructive">{tUi('Select at least one item or choose Select all before running or saving.')}</p>}
  </section>;
}
