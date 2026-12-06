'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useUiText } from '@/components/i18n/use-ui-text';
import {TimeZoneField} from '@/components/schedules/ScheduleFields';
import {pollJobList,mergeJobPoll,appendJobPage} from '@/lib/ai-reporting/job-list.mjs';
const selectClass='w-full rounded-md border bg-background px-3 py-2 text-sm';
const pending=()=> <div className="space-y-3"><Skeleton className="h-10"/><Skeleton className="h-40"/><Skeleton className="h-10"/></div>;
export function SharingPanel({document,api,disabled}) {
  const tUi=useUiText(),[value,setValue]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[saved,setSaved]=useState(false);
  useEffect(()=>{if(!document||document.shared)return;const abort=new AbortController();
    Promise.all([api('recipients',null,abort.signal),api('reports/'+document.id+'/shares',null,abort.signal)])
      .then(([recipients,shares])=>setValue({...recipients,...shares})).catch(e=>{if(e.name!=='AbortError')setError(e.message);});return()=>abort.abort();
  },[document,api]);
  if(!document||document.shared)return <p className="text-sm text-muted-foreground">{tUi('Save your own report before sharing its definition.')}</p>;
  const toggle=(kind,id)=>{setSaved(false);setValue(v=>({...v,shares:v.shares.some(s=>s.kind===kind&&s.subject_id===id)?v.shares.filter(s=>s.kind!==kind||s.subject_id!==id):[...v.shares,{kind,subject_id:id}]}));};
  return <div className="space-y-4" data-testid="sharing-panel"><p className="text-sm text-muted-foreground">{tUi('Share a read-only definition with users or teams. Recipients generate private results using their own permissions. Conversation and saved results remain private.')}</p>
    {error&&<p role="alert" className="text-sm text-destructive">{tUi(error)}</p>}
    {!value?(!error&&pending()):<><fieldset disabled={busy||disabled} className="space-y-4">{[['user','Users',value.users],['team','Teams',value.teams]].map(([kind,label,items])=><label className="grid gap-2 text-sm" key={kind}>{tUi(label)}<select multiple size={6} className={selectClass} value={value.shares.filter(s=>s.kind===kind).map(s=>s.subject_id)} onChange={e=>{const ids=[...e.target.selectedOptions].map(o=>o.value);setSaved(false);setValue(v=>({...v,shares:[...v.shares.filter(s=>s.kind!==kind),...ids.map(subject_id=>({kind,subject_id}))]}));}}>{items.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label>)}</fieldset>
    <div className="space-y-1">{value.shares.map(s=><div key={s.kind+s.subject_id} className="flex items-center justify-between gap-2 rounded border bg-background p-2 text-xs"><span>{(s.kind==='user'?value.users:value.teams).find(i=>i.id===s.subject_id)?.name||tUi('Unavailable recipient')}</span><Button variant="ghost" size="sm" disabled={busy||disabled} onClick={()=>toggle(s.kind,s.subject_id)}>{tUi('Remove')}</Button></div>)}</div>
    <Button disabled={busy||disabled} onClick={async()=>{setBusy(true);setError('');try{const v=await api('reports/'+document.id+'/shares',{version:document.version,shares:value.shares});setValue({...value,...v});setSaved(true);}catch(e){setError(e.message);}finally{setBusy(false);}}}>{tUi('Save sharing')}</Button>{saved&&<p role="status" className="text-sm">{tUi('Sharing updated.')}</p>}</>}
  </div>;
}
export function SchedulePanel({document,api,canExport,onJobs}) {
  const tUi=useUiText(),[list,setList]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [cadence,setCadence]=useState('weekly'),[time,setTime]=useState('08:00'),[weekday,setWeekday]=useState(1),[timezone,setTimezone]=useState(document?.spec.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone),[formats,setFormats]=useState([]);
  useEffect(()=>{const abort=new AbortController();api('schedules',null,abort.signal).then(v=>setList(v.schedules)).catch(e=>{if(e.name!=='AbortError')setError(e.message);});return()=>abort.abort();},[api]);
  const act=async fn=>{setBusy(true);setError('');setNotice('');try{await fn();setList((await api('schedules')).schedules);}catch(e){setError(e.message);}finally{setBusy(false);}};
  const items=list?.filter(s=>!document||s.report_id===document.id);
  return <div className="space-y-4" data-testid="schedule-panel">
    <p className="text-sm text-muted-foreground">{tUi('Schedules pin the saved report version and resolve relative periods at the scheduled time. Results and optional files appear in Background jobs. Files expire after seven days.')}</p>
    <p className="text-xs text-muted-foreground">{tUi('After downtime, only the latest missed occurrence is generated. A missing DST clock time advances across the gap; a repeated time runs once at standard time.')}</p>
    {error&&<p role="alert" className="text-sm text-destructive">{tUi(error)}</p>}{notice&&<p role="status" className="text-sm">{tUi(notice)}</p>}
    {document&&!document.shared&&<form onSubmit={e=>{e.preventDefault();act(async()=>{await api('schedules',{reportId:document.id,reportVersion:document.version,cadence,timezone,localTime:time,weekday,formats,enabled:true});setNotice('Schedule created.');});}} className="space-y-3 rounded-lg border bg-background p-3"><h3 className="font-medium">{tUi('New schedule')}</h3><fieldset disabled={busy} className="space-y-3">
      <label className="grid gap-1 text-sm">{tUi('Frequency')}<select className={selectClass} value={cadence} onChange={e=>setCadence(e.target.value)}><option value="daily">{tUi('Daily')}</option><option value="weekly">{tUi('Weekly')}</option></select></label>
      {cadence==='weekly'&&<label className="grid gap-1 text-sm">{tUi('Weekday')}<select className={selectClass} value={weekday} onChange={e=>setWeekday(Number(e.target.value))}>{['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((d,i)=><option key={d} value={i+1}>{tUi(d)}</option>)}</select></label>}
      <label className="grid gap-1 text-sm">{tUi('Local time')}<Input type="time" value={time} onChange={e=>setTime(e.target.value)} required/></label>
      <TimeZoneField value={timezone} onChange={setTimezone} disabled={busy}/>
      <p className="text-xs">{tUi('Saved version')}: {document.version}</p><div className="flex flex-wrap gap-3">{['pdf','csv','xlsx'].map(f=><label key={f} className="flex items-center gap-1 text-sm"><input type="checkbox" disabled={!canExport} checked={formats.includes(f)} onChange={e=>setFormats(v=>e.target.checked?[...v,f]:v.filter(x=>x!==f))}/>{f==='xlsx'?'Excel':f.toUpperCase()}</label>)}</div>
      <Button type="submit">{tUi('Create schedule')}</Button></fieldset></form>}
    {!document&&<p className="text-sm">{tUi('In Saved reports, choose Manage and open Schedule to add a schedule.')}</p>}
    {!items?(!error&&pending()):!items.length?<p className="text-sm text-muted-foreground">{tUi('No reporting schedules.')}</p>:items.map(s=><div key={s.id} data-schedule-id={s.id} className="space-y-2 rounded-lg border bg-background p-3"><div className="flex justify-between gap-2"><strong className="break-words text-sm">{s.title}</strong><span className="text-xs">{tUi(s.enabled?'Enabled':'Paused')}</span></div><p className="text-xs">{tUi(s.cadence==='daily'?'Daily':'Weekly')} · {s.local_time} · {s.timezone} · {tUi('Revision')} {s.report_version}</p>{s.enabled&&<p className="text-xs">{tUi('Next run')}: {new Date(s.next_at).toLocaleString()}</p>}{s.last_error&&<p className="text-xs text-destructive">{tUi(s.last_error)}</p>}<div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={()=>act(()=>api('schedules/'+s.id,{version:s.version,action:s.enabled?'pause':'resume'}))}>{tUi(s.enabled?'Pause':'Resume')}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>act(()=>api('schedules/'+s.id,{version:s.version,action:'delete'}))}>{tUi('Delete')}</Button></div></div>)}
    <Button variant="outline" onClick={onJobs}>{tUi('View background jobs')}</Button>
  </div>;
}
export function JobsView({api,onOpen,download}) {
  const tUi=useUiText(),[value,setValue]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const latest=useRef(value);
  useEffect(()=>{latest.current=value;},[value]);
  useEffect(()=>{let disposed=false,loading=false;const abort=new AbortController();const load=async()=>{if(loading)return;loading=true;try{const update=await pollJobList(api,latest.current,abort.signal);if(!disposed){setValue(prev=>mergeJobPoll(prev,update));setError('');}}catch(e){if(!disposed&&e.name!=='AbortError')setError(e.message);}finally{loading=false;}};void load();const timer=setInterval(load,3000);return()=>{disposed=true;abort.abort();clearInterval(timer);};},[api]);
  const act=async fn=>{setError('');setBusy(true);try{await fn();setValue(await api('jobs'));}catch(e){setError(e.message);}finally{setBusy(false);}};
  const states={queued:'Queued',running:'Running',completed:'Completed',failed:'Failed',cancelled:'Cancelled'};
  const phases={queued:'Waiting for a worker',authorizing:'Checking permissions',querying:'Calculating report',exporting:'Generating files',saving:'Saving result'};
  return <main className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card" data-testid="background-jobs"><div className="flex shrink-0 items-center justify-between border-b p-4"><h2 className="font-semibold">{tUi('Background jobs')}</h2><Button variant="ghost" disabled={busy} onClick={()=>act(async()=>{})}>{tUi('Refresh')}</Button></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"><p className="text-sm text-muted-foreground">{tUi('You can close this page while a job runs. Downloads require current permissions and expire after seven days.')}</p>{error&&<p role="alert" className="text-sm text-destructive">{tUi(error)}</p>}
    {!value?(!error&&pending()):!value.jobs.length?<p className="text-sm">{tUi('No background report jobs.')}</p>:value.jobs.map(job=><div key={job.id} data-job-id={job.id} data-job-state={job.state} className="space-y-2 rounded-lg border bg-background p-4"><div className="flex flex-wrap justify-between gap-2"><strong className="break-words text-sm">{job.title}</strong><span className="text-sm">{tUi(states[job.state])}</span></div><p className="text-xs text-muted-foreground">{new Date(job.created_at).toLocaleString()}{phases[job.phase]?' · '+tUi(phases[job.phase]):''}{job.cancel_requested&&job.state==='running'?' · '+tUi('Cancelling…'):''}</p>{job.error&&<p className="text-xs text-destructive">{tUi(job.error)}</p>}<div className="flex flex-wrap gap-2">{['queued','running'].includes(job.state)&&<Button size="sm" variant="outline" disabled={busy||job.cancel_requested} onClick={()=>act(()=>api('jobs/'+job.id+'/cancel',{}))}>{tUi('Cancel')}</Button>}{job.state==='completed'&&<><Button size="sm" onClick={()=>onOpen(job.run_id)}>{tUi('Open result')}</Button>{(job.kind==='export'?[job.format]:job.formats).map(format=><Button key={format} size="sm" variant="outline" disabled={busy} onClick={()=>act(()=>download('jobs/'+job.id+'/download?format='+format,'report.'+format))}>{format==='xlsx'?'Excel':format.toUpperCase()}</Button>)}</>}</div></div>)}
    {value?.next&&<Button variant="outline" disabled={busy} onClick={async()=>{setBusy(true);try{const next=await api('jobs?after='+value.next);setValue(prev=>appendJobPage(prev,next));}catch(e){setError(e.message);}finally{setBusy(false);}}}>{tUi('Load more')}</Button>}
  </div></main>;
}
