'use client';
import { SupervisorRefresh } from '@/components/contact-center/SupervisorPageLayout';
import {useEffect,useState} from 'react';
import {useUiText} from '@/components/i18n/use-ui-text';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {Tabs,TabsList,TabsTrigger,TabsContent} from '@/components/ui/tabs';
import {OperationReview} from './OperationReview';

export function AccessPanel({operationId,workspace='admin'}){
  const SectionTitle = workspace === 'supervisor' ? 'h2' : 'h1';
  const api='/api/admin/administration-chat/access?workspace='+workspace;
  const tUi=useUiText(),[data,set]=useState(null),[error,fail]=useState(false),[rev,refresh]=useState(0),[busy,working]=useState(false),[selected,select]=useState(operationId);
  function reload(){fail(false);refresh(n=>n+1);}
  useEffect(()=>{const c=new AbortController();
    fetch(api,{cache:'no-store',signal:c.signal}).then(async r=>{if(!r.ok)throw Error();const v=await r.json();if(!c.signal.aborted){fail(false);set(v);}}).catch(()=>{if(!c.signal.aborted)fail(true);});
    return ()=>c.abort();},[rev,api]);
  async function save(method,payload){
    working(true);try{const r=await fetch(api,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});if(!r.ok)throw Error();reload();}catch{fail(true);}finally{working(false);}
  }
  return <section className="min-h-0 overflow-auto rounded-2xl border bg-card p-5">
    {workspace === 'supervisor' && <SupervisorRefresh loading={!data && !error} disabled={busy} onClick={()=>reload()} />}
    <SectionTitle className="mb-4 text-base font-semibold">{tUi('MCP access and operations')}</SectionTitle>
    {error&&<p role="alert">{tUi('Could not load or update access settings.')} <Button variant="link" onClick={()=>reload()}>{tUi('Retry')}</Button></p>}
    {!data&&!error&&<Skeleton className="h-32 w-full" />}
    {data&&<Tabs defaultValue={operationId?'operations':'grants'}><TabsList><TabsTrigger value="grants">{tUi('Connected consoles')}</TabsTrigger>
      <TabsTrigger value="operations">{tUi('Operations')}</TabsTrigger>{data.controls&&<TabsTrigger value="controls">{tUi('Access controls')}</TabsTrigger>}</TabsList>
      <TabsContent value="grants">{!data.grants.length&&<p className="py-4 text-sm">{tUi('No connected consoles.')}</p>}{data.grants.map(g=><div key={g.id} className="flex items-center justify-between border-b py-3">
        <div><strong>{g.client_id}</strong><p className="text-xs text-muted-foreground">{g.scopes.join(' · ')}</p></div>
        <Button size="sm" disabled={busy||!!g.revoked_at} onClick={()=>save('DELETE',{id:g.id})}>{g.revoked_at?tUi('Revoked'):tUi('Revoke access')}</Button></div>)}</TabsContent>
      <TabsContent value="operations" className="space-y-3">{selected&&<OperationReview id={selected}/>}
        {workspace !== 'supervisor' && <Button size="sm" variant="outline" onClick={()=>reload()}>{tUi('Refresh')}</Button>}
        {!data.operations.length&&<p className="text-sm">{tUi('No recorded operations.')}</p>}{data.operations.map(o=><div key={o.id} className="flex items-center justify-between border-b py-2 text-sm"><span>{o.tool} · {tUi(o.status)}</span>{o.owned&&<Button size="sm" variant="link" onClick={()=>select(o.id)}>{tUi('View')}</Button>}</div>)}</TabsContent>
      {data.controls&&<TabsContent value="controls">{Object.entries(data.controls).map(([surface,rules])=><div key={surface} className="my-4 max-w-2xl">
        <h2 className="mb-2 font-semibold">{surface==='internal'?tUi('Admin chat'):tUi('External consoles')}</h2>
        <table className="w-full text-start text-sm"><thead><tr>{[tUi('Tool family'),tUi('Read'),tUi('Write')].map(h=><th key={h} className="text-start">{h}</th>)}</tr></thead><tbody>
        {['*',...data.families].map(family=>{const rule=rules.find(r=>r.family===family)||{reads:true,writes:true};return <tr key={family} className="border-b"><td className="py-2">{family==='*'?tUi('All families'):family}</td>
          {['reads','writes'].map(key=><td key={key}><Switch checked={rule[key]} disabled={busy} aria-label={[surface,family,key].join(' ')}
            onCheckedChange={v=>save('PUT',{surface,family,reads:rule.reads,writes:rule.writes,[key]:v})}/></td>)}</tr>;})}</tbody></table></div>)}</TabsContent>}
    </Tabs>}</section>;
}
