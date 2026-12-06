'use client';
import {useEffect,useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {Item,ItemContent,ItemTitle,ItemActions} from '@/components/ui/item';
import {ChatCodeBlock} from '@/components/ai-elements/ChatCodeBlock';
import {useUiText} from '@/components/i18n/use-ui-text';
export function OperationReview({id}){
  const tUi=useUiText(),[op,set]=useState(null),[error,setError]=useState(''),[busy,working]=useState(false),[reload,retry]=useState(0);
  const [factor,setFactor]=useState(null),[proof,setProof]=useState('');
  const api='/api/admin/administration-chat/operations/'+encodeURIComponent(id);
  useEffect(()=>{
    const controller=new AbortController();let timer;
    async function read(){
      try{const res=await fetch(api,{signal:controller.signal,cache:'no-store'});if(!res.ok)throw Error();
        const row=await res.json();if(controller.signal.aborted)return;set(row);setError('');
        if(['queued','verifying'].includes(row.status))timer=setTimeout(read,2500);
      }catch{if(!controller.signal.aborted){set(null);setError('Operation unavailable');}}
    }
    void read();return ()=>{controller.abort();clearTimeout(timer);};
  },[api,reload]);
  async function act(decision){
    working(true);setError('');
    try{
      const verify=decision==='verify';
      const r=await fetch(verify?'/api/admin/administration-chat/step-up':api,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(verify?{id}:{digest:op.digest,decision})});
      const data=await r.json();if(!r.ok)throw Error(data.error||'Operation unavailable');
      if(verify&&data.verified){setFactor(null);setProof('');retry(n=>n+1);}
      else if(verify&&data.mode==='authenticator'){setFactor(data);setProof('');}
      else if(verify)window.location.assign(data.url);else{setProof('');setFactor(null);set(data);retry(n=>n+1);}
    }catch(e){setError(e.message);}finally{working(false);}
  }
  async function submitFactor(event){
    event.preventDefault();working(true);setError('');
    const enroll=!factor.enrolled&&!factor.setupKey;
    try{
      const response=await fetch('/api/admin/administration-chat/step-up',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id,digest:op.digest,...(enroll?{action:'enroll',password:proof}:{action:'verify',code:proof})})});
      const data=await response.json();if(!response.ok)throw Error(data.error||'Identity verification failed');
      setProof('');if(data.verified){setFactor(null);retry(n=>n+1);}else setFactor(data);
    }catch(e){setError(e.message);}finally{working(false);}
  }
  if(!op&&!error)return <Skeleton className="h-24 w-full max-w-3xl" />;
  return <Item variant="outline" className="w-full max-w-3xl bg-card"><ItemContent className="min-w-0">
    {op&&<><ItemTitle><ShieldCheck className="size-4"/>{tUi('Configuration change')} · {tUi(op.status)}</ItemTitle>
      <p className="break-all text-sm text-muted-foreground">{op.target}</p>
      <details open={op.status==='pending'}><summary className="cursor-pointer text-sm">{tUi('Review changes')}</summary>
        <ChatCodeBlock label={tUi('Before')} language="json" code={JSON.stringify(op.preview.before,null,2)} />
        <ChatCodeBlock label={tUi('After')} language="json" code={JSON.stringify(op.preview.after,null,2)} />
        <ChatCodeBlock label={tUi('Affected resources')} language="json" code={JSON.stringify(op.preview.impact,null,2)} />
      </details>
      {op.steps?.length>0&&<details><summary className="cursor-pointer text-sm">{tUi('Operation history')}</summary><ol className="space-y-1 text-sm">{op.steps.map((entry,i)=><li key={i}>{new Date(entry.recorded_at).toLocaleTimeString()} · {tUi(entry.status)} {entry.step&&' · '+tUi(entry.step)}</li>)}</ol>
      {op.receipt&&<ChatCodeBlock label={op.tool.startsWith('propose_user_')?tUi('Account change result'):tUi('Provider receipt')} language="json" code={JSON.stringify(op.receipt,null,2)} />}</details>}</>}
    {error&&<p role="alert" className="text-sm text-destructive">{tUi(error)}</p>}
    {factor&&op?.status==='pending'&&op.mfaRequired&&<form className="space-y-2" onSubmit={submitFactor}>
      {factor.setupKey&&<p>{tUi('Add this setup key to your authenticator app.')} <code className="select-all break-all">{factor.setupKey}</code></p>}
      <label className="block text-sm">{factor.enrolled||factor.setupKey?tUi('Authenticator code'):tUi('Confirm your Contact Center password to set up an authenticator')}
        <Input autoFocus required autoComplete={factor.enrolled||factor.setupKey?'one-time-code':'current-password'} type={factor.enrolled||factor.setupKey?'text':'password'} value={proof} onChange={e=>setProof(e.target.value)}/>
      </label><Button type="submit" size="sm" disabled={busy}>{tUi('Continue')}</Button>
    </form>}
    <ItemActions>{op?.status==='pending'&&<>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>act('decline')}>{tUi('Decline')}</Button>
      {(!factor||!op.mfaRequired)&&<Button type="button" size="sm" disabled={busy} onClick={()=>act(op.mfaRequired?'verify':'approve')}>{op.mfaRequired?tUi('Verify identity'):tUi('Apply change')}</Button>}</>}
      {op?.status==='needs_reconciliation'&&<Button type="button" disabled={busy} onClick={()=>act('reconcile')}>{tUi('Verify provider state')}</Button>}
      {error&&<Button type="button" variant="ghost" onClick={()=>retry(n=>n+1)}>{tUi('Retry')}</Button>}
    </ItemActions></ItemContent></Item>;
}
