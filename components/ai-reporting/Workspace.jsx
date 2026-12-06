'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconArrowBackUp, IconArrowForwardUp, IconChevronDown, IconDownload, IconChartBar, IconClock, IconDeviceFloppy, IconLayoutGrid, IconHistory, IconShare, IconCalendar, IconListCheck, IconMessage, IconPlayerPlay, IconRefresh, IconSparkles } from '@tabler/icons-react';
import { SupervisorPageShell, SupervisorPageHeader } from '@/components/contact-center/SupervisorPageLayout';
import { SectionRail, SECTION_RAIL_PAGE_GRID_CLASS, SECTION_RAIL_WIDTH } from '@/components/ui/section-rail';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import {Checkbox} from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { useUiText } from '@/components/i18n/use-ui-text';
import { DATASETS, datasetId, defaultDatasetSpec, groupsFor, metricsFor, visualizationsFor } from '@/lib/ai-reporting/spec.mjs';
import { CHART_ROW_LIMIT, chartRowCount } from '@/lib/ai-reporting/charts.mjs';
import ReportChart from './ReportChart';
import { SchedulePanel, JobsView } from './WorkflowPanels';
import FormulaEditor from './FormulaEditor';
import FilterChecklist from './FilterChecklist';
import PromptPicker from './PromptPicker';
import SavedReportManager from './SavedReportManager';
import {TimeZoneField} from '@/components/schedules/ScheduleFields';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem} from '@/components/ui/dropdown-menu';
import {reportDateLabel} from '@/lib/ai-reporting/date-label.mjs';
import { visualizationReason, visualization } from '@/lib/ai-reporting/visualizations.mjs';
import { chartCaption } from '@/lib/ai-reporting/chart-extended.mjs';
import { business, businessDataset, businessSummary, BUSINESS_DIMENSIONS } from '@/lib/ai-reporting/business-catalog.mjs';
import { operational, operationalSummary } from '@/lib/ai-reporting/operational-catalog.mjs';
import {allowsOther} from '@/lib/ai-reporting/ranking.mjs';
import {drillSpec} from '@/lib/ai-reporting/exploration.mjs';
import {ExplorationPanel,PivotTable} from './ExplorationPanel';
import { ReportTable, duration } from './ReportTable';
import { VisualizationPreview, sampleReport } from './VisualizationPreview';
import { ComparisonSummary } from './ComparisonView';

const ROOT = '/api/contact-center/ai-reporting';
const sections = [
  { id: 'create', label: 'Create report', icon: IconSparkles },
  { id: 'templates', label: 'Templates', icon: IconLayoutGrid },
  { id: 'saved', label: 'Saved reports', icon: IconDeviceFloppy },
  { id: 'history', label: 'Run history', icon: IconHistory },
  { id: 'shared', label: 'Shared with me', icon: IconShare },
  { id: 'jobs', label: 'Background jobs', icon: IconListCheck },
  { id: 'schedules', label: 'Schedules', icon: IconCalendar },
];
const selectClass = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
async function api(path, body, signal) {
  const response = await fetch(ROOT + '/' + path, { cache: 'no-store', signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Reporting request failed.');
  return result;
}
export function ReportingLoading({ inline = false }) {
  if (inline) return <div className="space-y-4" aria-label="Loading AI reporting"><div className="grid grid-cols-2 gap-3"><Skeleton className="h-24" /><Skeleton className="h-24" /></div><Skeleton className="h-64" /><Skeleton className="h-24" /></div>;
  return <div className={`${SECTION_RAIL_PAGE_GRID_CLASS} grid-cols-[100px_minmax(0,1fr)] xl:grid-cols-[100px_minmax(0,1fr)_380px]`} aria-label="Loading AI reporting"><Skeleton className="h-full min-h-72 rounded-2xl" /><Skeleton className="h-full min-h-72 rounded-2xl" /><Skeleton className="hidden h-full min-h-72 rounded-2xl xl:block" /></div>;
}
function Field({ label, children }) { return <label className="grid gap-1.5 text-sm font-medium">{label}{children}</label>; }
export default function ReportingWorkspace() {
  const tUi = useUiText(), questionRef=useRef(null);
  const [catalog, setCatalog] = useState(null), [spec, setSpec] = useState(null), [result, setResult] = useState(null);
  const [section, setSection] = useState('create'), [tab, setTab] = useState('conversation'), [busy, setBusy] = useState('catalog');
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [question, setQuestion] = useState(''), [messages, setMessages] = useState([]);
  const [saved, setSaved] = useState([]), [savedLoaded, setSavedLoaded] = useState(false), [document, setDocument] = useState(null), [gallerySearch, setGallerySearch] = useState('');
  const [libraryTemplates,setLibraryTemplates]=useState(null);
  const [templateSearch,setTemplateSearch]=useState(''),[templateDataset,setTemplateDataset]=useState('all');
  const [shared,setShared]=useState(null),[backgroundExports,setBackgroundExports]=useState(false);
  const [runHistory,setRunHistory] = useState(null), [manageId,setManageId]=useState(null),[emptySelections,setEmptySelections]=useState({});
  const [undoStack,setUndoStack]=useState([]),[redoStack,setRedoStack]=useState([]);
  const capture=()=>({spec,result,messages,question,emptySelections});
  const remember=()=>{setUndoStack(stack=>[...stack.slice(-29),capture()]);setRedoStack([]);};
  const restoreDraft=value=>{setSpec(value.spec);setResult(value.result);setMessages(value.messages);setQuestion(value.question);setEmptySelections(value.emptySelections);setError('');setNotice('');};
  const undo=()=>{const previous=undoStack.at(-1);if(!previous)return;setRedoStack(stack=>[...stack,capture()]);setUndoStack(stack=>stack.slice(0,-1));restoreDraft(previous);};
  const redo=()=>{const next=redoStack.at(-1);if(!next)return;setUndoStack(stack=>[...stack,capture()]);setRedoStack(stack=>stack.slice(0,-1));restoreDraft(next);};
  const invalidFilters=Object.values(emptySelections).some(Boolean);
  const loadCatalog = useCallback(async signal => {
    setBusy('catalog'); setError('');
    try { const value = await api('catalog?timezone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone), null, signal); setCatalog(value); setSpec(s => s || value.defaultSpec); }
    catch (e) { if (e.name !== 'AbortError') setError(e.message); }
    finally { if (!signal?.aborted) setBusy(''); }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    api('catalog?timezone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone), null, abort.signal).then(value => {
      if (abort.signal.aborted) return;
      setCatalog(value); setSpec(value.defaultSpec); setBusy('');
    }).catch(e => { if (e.name !== 'AbortError') { setError(e.message); setBusy(''); } });
    return () => abort.abort();
  }, []);
  const change = patch => { remember(); setSpec(s => {const next={...s,...patch};if(next.display?.other&&!allowsOther(next))next.display={...next.display,other:false};next.charts=next.charts.filter(id=>!visualizationReason(next,id));if(!next.charts.length)next.charts=['table'];return next;}); setResult(null); setNotice(''); };
  const run = async nextSpec => { setBusy('run'); const value = await api('runs', { spec: nextSpec, requestId: crypto.randomUUID() }); setResult(value); return value; };
  const action = async fn => { setError(''); setNotice(''); try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  const generate = () => action(async () => {
    if (!question.trim() || invalidFilters) return;
    remember();setBusy('plan'); const text = question.trim(), previous = messages.slice(-18);
    setMessages([...previous, { role: 'user', content: text }]); setQuestion('');
    const plan = await api('plan', { question: text, messages: previous, spec, requestId: crypto.randomUUID() });
    setMessages([...previous, { role: 'user', content: text }, { role: 'assistant', content: plan.message }]);
    if (plan.action === 'report') { setSpec(plan.spec); setResult(null); await run(plan.spec); }
  });
  const listSaved = () => action(async () => { setSection('saved'); setBusy('list'); setSavedLoaded(false); const value = await api('reports'); setSaved(value.reports); setSavedLoaded(true); });
  const open = id => action(async () => {
    setBusy('open'); setEmptySelections({}); const value = await api('reports/' + id); setUndoStack([]); setRedoStack([]); setDocument(value.report); setSpec(value.report.spec); setMessages(value.report.messages); setResult(value.result); setSection('create'); setTab('conversation');
    if (value.resultError) setNotice(value.resultError);
  });
  const save = () => action(async () => {
    setBusy('save'); const value = await api('reports', { id: document?.shared ? undefined : document?.id, version: document?.shared ? undefined : document?.version, spec, messages: messages.slice(-20), runId: result?.runId });
    setDocument(value.report);  setNotice('Report saved.');
  });
  const fetchDownload=async (path,filename)=>{const response=await fetch(ROOT+'/'+path);if(!response.ok)throw new Error((await response.json()).error);const url=URL.createObjectURL(await response.blob()),a=window.document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  const queueRun=()=>action(async()=>{setBusy('queue');await api('jobs',{kind:'run',spec,requestId:crypto.randomUUID()});setSection('jobs');setNotice('Report queued. You can leave this page.');});
  const download = (format, widget = 'all') => action(async () => {
    setBusy('export');
    if(backgroundExports||chartRowCount(result)>2000){await api('jobs',{kind:'export',runId:result.runId,format,widget,requestId:crypto.randomUUID()});setSection('jobs');setNotice('Export queued. You can leave this page.');return;}
    await fetchDownload(`runs/${result.runId}/export?format=${format}&widget=${widget}`,`${spec.dataset || 'agent-time'}-${widget}.${format}`);
  });
  const loadTemplates=()=>action(async()=>{setSection('templates');setBusy('templates');setLibraryTemplates(null);setLibraryTemplates((await api('templates')).templates);});
  const listShared=()=>action(async()=>{setSection('shared');setBusy('shared');setShared(null);setShared((await api('shared')).reports);});
  const openShared=id=>action(async()=>{setBusy('open');const value=await api('shared/'+id);fresh(value.report.spec);setDocument(value.report);setNotice('Shared definition opened. Run it with your permissions, or save your own copy.');});
  const fresh = next => { setUndoStack([]);setRedoStack([]);setEmptySelections({}); setSpec(next || catalog.defaultSpec); setDocument(null); setMessages([]); setResult(null); setError(''); setNotice(''); setSection('create'); setTab('conversation'); };
  const loadRuns = after => action(async () => {
    setSection('history'); setBusy('history'); if (!after) setRunHistory(null);
    const value=await api('runs'+(after ? '?after='+encodeURIComponent(after) : ''));
    setRunHistory(previous => ({...value,runs:after ? [...(previous?.runs || []),...value.runs] : value.runs}));
  });
  const openRun = id => action(async () => { setBusy('open');const value=await api('runs/'+id);fresh(value.spec);setResult(value); });
  const openManaged = (value,version) => {
    const definition=value.revision||value.report;fresh(definition.spec);setDocument(value.report);setMessages(definition.messages);setResult(value.result);setManageId(null);
    setNotice(version?'Viewing a saved revision. Save this draft or restore a version to change the report.':'Revision restored as a new saved version.');
  };
  const explore=(key,group)=>action(async()=>{const next=drillSpec(result,key,group);remember();setSpec(next);setEmptySelections({});await run(next);});
  const checklist=(field,label,options,searchable=true)=><FilterChecklist key={datasetId(spec)+field} field={field} label={label} options={options} value={spec[field]} empty={!!emptySelections[field]} disabled={!!busy} searchable={searchable} onChange={(values,empty)=>{setEmptySelections(s=>({...s,[field]:empty}));change({[field]:values});}}/>;
  const acd = spec && datasetId(spec) !== 'agent_time';
  const visualizations = spec ? visualizationsFor(spec) : [];
  const biz=spec&&businessDataset(spec);
  const ops=spec&&operational(spec), facets=biz?catalog?.business?.[spec.dataset]:ops?catalog?.operational?.[spec.dataset]:acd?catalog?.acd:catalog;
  const history = biz?null:ops?facets:acd ? catalog?.acd : catalog?.audit;
  const agentOptions=(ops||biz)?facets?.agents||[]:catalog?.agents||[],teamOptions=(ops||biz)?facets?.teams||[]:catalog?.teams||[];
  const filteredTemplates=[...(catalog?.templates||[]),...(libraryTemplates||[])].filter(t=>(templateDataset==='all'||t.dataset===templateDataset)&&`${tUi(t.title)} ${tUi(t.description)} ${(t.tags||[]).join(' ')}`.toLowerCase().includes(templateSearch.toLowerCase()))||[];
  const preview = sampleReport(spec);
  const kpis = !result ? [] : business(result.spec)?businessSummary(result).map(m=>[tUi(m.label),m.value==null?'—':m.unit==='seconds'?duration(m.value):m.unit==='percent'?m.value.toFixed(1)+'%':m.value.toLocaleString(undefined,{maximumFractionDigits:2})]):operational(result.spec)?operationalSummary(result).map(m=>[tUi(m.label),m.value==null?'—':m.unit==='seconds'?duration(m.value):m.value]):acd ? (spec.dataset === 'sla'
    ? [[tUi('Total records'),result.totals.total],[tUi('Evaluated measurements'),result.totals.evaluated],[tUi('SLA (%)'),result.totals.slaPct == null ? '—' : result.totals.slaPct.toFixed(1)+'%'],[tUi('SLA pending'),result.totals.pending]]
    : [[tUi('Queue visits'),result.totals.total],[tUi('Answered visits'),result.totals.answered],[tUi('Abandoned visits'),result.totals.abandoned],[tUi('Average wait'),duration(result.totals.averageWaitSeconds)]])
    : [[tUi('Agents'),result.agentCount],[tUi('Logged in'),duration(result.totals.loggedInSeconds)],[tUi('Unknown time'),duration(result.totals.unknown)],[tUi('Coverage'),result.totals.coveragePct == null ? '—' : result.totals.coveragePct.toFixed(1)+'%']];
  const exportButtons = widget => <div className="flex flex-wrap items-center gap-1" role="group" aria-label={tUi(widget === 'report' ? 'Export entire report' : 'Export report data')}>{['pdf','csv','xlsx'].map(format => <Button key={format} size="sm" variant="outline" disabled={!result || !!busy || !catalog?.permissions.export} onClick={() => download(format, widget)}>{format === 'xlsx' ? 'Excel' : format.toUpperCase()}</Button>)}</div>;

  return <SupervisorPageShell><SupervisorPageHeader title={tUi('AI reporting')} icon={IconChartBar} actions={catalog && <>
    <Button variant="outline" size="icon" title={tUi('Undo report edit')} aria-label={tUi('Undo report edit')} disabled={!!busy||!undoStack.length} onClick={undo}><IconArrowBackUp className="size-4"/></Button><Button variant="outline" size="icon" title={tUi('Redo report edit')} aria-label={tUi('Redo report edit')} disabled={!!busy||!redoStack.length} onClick={redo}><IconArrowForwardUp className="size-4"/></Button>
    <Button variant="outline" disabled={!!busy} onClick={() => fresh()}>{tUi('New report')}</Button>
    <Button variant="outline" disabled={!!busy || invalidFilters || !(document&&!document.shared ? catalog.permissions.update : catalog.permissions.save)} onClick={save}><IconDeviceFloppy className="size-4" />{tUi(document?.shared?'Save own copy':'Save report')}</Button>
    <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline" data-testid="report-export-menu" disabled={!result||!!busy||!catalog.permissions.export||section!=='create'||invalidFilters}><IconDownload className="size-4"/>{tUi('Export')}<IconChevronDown className="size-4"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{['pdf','csv','xlsx'].map(format=><DropdownMenuItem key={format} data-export-format={format} onSelect={()=>download(format,'report')}>{format==='xlsx'?'Excel':format.toUpperCase()}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>
    <Button variant="outline" disabled={!!busy||!spec||invalidFilters} onClick={queueRun}>{tUi('Run in background')}</Button>
    <Button disabled={!!busy || !spec || invalidFilters} onClick={() => action(() => run(spec))}><IconPlayerPlay className="size-4" />{tUi('Run report')}</Button></>} />
    {error && <div role="alert" className="mx-3 mt-3 flex items-center justify-between rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive">{tUi(error)}{!catalog && <Button variant="outline" onClick={() => loadCatalog()}>{tUi('Retry')}</Button>}</div>}
    {notice && <div role="status" className="mx-3 mt-3 rounded-lg border bg-card p-3 text-sm">{tUi(notice)}</div>}
    {!catalog || !spec ? (busy === 'catalog' ? <ReportingLoading /> : null) : <div className={SECTION_RAIL_PAGE_GRID_CLASS} style={{ gridTemplateColumns: `${SECTION_RAIL_WIDTH} minmax(0,1fr)` }}>
      <SectionRail items={sections.filter(s=>s.id!=='schedules'||catalog.permissions.schedule)} activeId={section} onSelect={id => { if (busy) return; if (id === 'saved') listSaved(); else if(id === 'history') loadRuns(); else if(id==='shared') listShared(); else if(id==='templates')loadTemplates();else setSection(id); }} />
      {section==='jobs'?<JobsView api={api} onOpen={openRun} download={fetchDownload}/> : section==='schedules'?<main className="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"><h2 className="shrink-0 border-b p-4 font-semibold">{tUi('Schedules')}</h2><div className="min-h-0 flex-1 overflow-y-auto p-4"><SchedulePanel api={api} canExport={catalog.permissions.export} onJobs={()=>setSection('jobs')}/></div></main>
      : section==='shared'?<main className="flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card"><div className="flex shrink-0 justify-between border-b p-4"><h2 className="font-semibold">{tUi('Shared with me')}</h2><Button variant="ghost" disabled={!!busy} onClick={listShared}>{tUi('Refresh')}</Button></div><div className="min-h-0 flex-1 overflow-y-auto p-4">{!shared?(busy==='shared'?<ReportingLoading inline/>:null):!shared.length?<p className="text-sm">{tUi('No reports shared with you.')}</p>:shared.map(item=><button key={item.id} data-shared-id={item.id} disabled={!!busy} className="mb-2 flex w-full justify-between gap-2 rounded-lg border bg-background p-4 text-left" onClick={()=>openShared(item.id)}><span>{item.title}</span><span className="text-xs text-muted-foreground">{tUi('Read-only definition')}</span></button>)}</div></main>
      : section === 'templates' ? <main className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card" data-testid="report-templates"><div className="shrink-0 space-y-3 border-b p-4"><h2 className="text-lg font-semibold">{tUi('Report templates')}</h2><p className="text-sm text-muted-foreground">{tUi('Choose a starting point, then adjust it manually or through conversation.')}</p><div className="flex flex-wrap gap-3"><Input className="min-w-48 flex-1" placeholder={tUi('Search report templates…')} value={templateSearch} onChange={e=>setTemplateSearch(e.target.value)}/><select aria-label={tUi('Filter templates by dataset')} className={selectClass+' max-w-72'} value={templateDataset} onChange={e=>setTemplateDataset(e.target.value)}><option value="all">{tUi('All datasets')}</option>{catalog.datasets.map(d=><option key={d.id} value={d.id}>{tUi(d.label)}</option>)}</select></div></div><div className="min-h-0 flex-1 overflow-y-auto p-4">{busy==='templates'?<ReportingLoading inline/>:!filteredTemplates.length?<p className="text-sm text-muted-foreground">{tUi('No templates match these filters.')}</p>:<div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{filteredTemplates.map(template=><button key={template.id} data-template-id={template.id} disabled={!!busy} className="rounded-xl border bg-background p-5 text-left hover:border-primary" onClick={()=>fresh(template.spec)}><IconClock className="mb-3 size-7 text-emerald-600"/><Badge variant="outline">{tUi(DATASETS.find(d=>d.id===template.dataset).label)}</Badge><h3 className="mt-3 font-semibold">{tUi(template.title)}</h3><p className="mt-2 text-sm text-muted-foreground">{tUi(template.description)}</p>{template.tags?.length>0&&<div className="mt-2 flex flex-wrap gap-1">{template.tags.map(tag=><Badge key={tag} variant="outline">{tag}</Badge>)}</div>}</button>)}</div>}</div></main>
      : section === 'history' ? <main className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card" data-testid="run-history"><div className="flex shrink-0 items-center justify-between border-b p-4"><h2 className="font-semibold">{tUi('Run history')}</h2><Button variant="ghost" disabled={!!busy} onClick={() => loadRuns()}>{tUi('Refresh')}</Button></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {!runHistory ? (busy === 'history' ? <ReportingLoading inline /> : null) : !runHistory.runs.length ? <p className="text-sm text-muted-foreground">{tUi('No report runs in your current scope.')}</p> : runHistory.runs.map(item => <div key={item.id} data-run-id={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-4"><div className="min-w-0"><h3 className="break-words font-medium">{item.spec.title}</h3><p className="mt-1 text-xs text-muted-foreground">{new Date(item.created_at).toLocaleString()} · {tUi(item.state==='completed' ? 'Completed' : item.state==='failed' ? 'Failed' : 'Running')}</p></div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={!!busy} onClick={() => fresh(item.spec)}>{tUi('Edit definition')}</Button>{item.state==='completed' && <Button size="sm" disabled={!!busy} onClick={() => openRun(item.id)}>{tUi('Open result')}</Button>}</div></div>)}
        {runHistory?.next && <Button variant="outline" disabled={!!busy} onClick={() => loadRuns(runHistory.next)}>{tUi('Load more')}</Button>}
      </div></main>
      : section === 'saved' ? <main className="flex min-h-0 flex-col rounded-xl border bg-card"><div className="flex items-center justify-between border-b p-4"><h2 className="font-semibold">{tUi('Saved reports')}</h2><Button variant="ghost" disabled={!!busy} onClick={listSaved}><IconRefresh className="size-4" />{tUi('Refresh')}</Button></div><div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!savedLoaded ? (busy === 'list' ? <ReportingLoading inline /> : null) : saved.length ? saved.map(item => <div key={item.id} className="mb-2 flex items-center gap-3 rounded-lg border bg-background p-3"><button data-report-id={item.id} disabled={!!busy} onClick={() => open(item.id)} className="min-w-0 flex-1 text-left"><span className="block truncate font-medium">{item.title}</span><span className="text-xs text-muted-foreground">{new Date(item.updated_at).toLocaleString()}</span></button><Button size="sm" variant="outline" disabled={!!busy} data-manage-report={item.id} onClick={()=>setManageId(item.id)}>{tUi('Manage')}</Button></div>) : <p className="text-sm text-muted-foreground">{tUi('No saved reports yet. Create and save your first report.')}</p>}
      </div></main> : <div className="grid min-h-0 min-w-0 gap-3 grid-rows-[minmax(240px,1fr)_minmax(240px,1fr)] xl:grid-rows-1 xl:grid-cols-[minmax(0,1fr)_380px]">
        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm" data-testid="ai-reporting-content">
          <header className="flex h-10 min-h-10 shrink-0 items-center justify-between gap-3 border-b px-4" data-testid="report-header"><h2 className="min-w-0 truncate text-sm font-semibold" title={spec.title}>{spec.title}</h2><span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground" title={spec.timezone} data-testid="report-date-range">{reportDateLabel(spec,result?.window)}</span></header>
          <div className="min-h-0 flex-1 overflow-y-auto p-5" data-testid="ai-reporting-visualizations">

          {busy === 'run' || busy === 'open' ? <div role="status"><p className="mb-3 text-sm">{tUi('Calculating report…')}</p><ReportingLoading inline /></div> : result ? <>
            <div className="mb-4 grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">{kpis.map(([label,value]) => <div key={label} className="rounded-lg border bg-background p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-2 text-xl font-semibold tabular-nums">{value}</p></div>)}</div>
            <div className="mb-5 space-y-1 rounded-lg border bg-background p-3 text-xs text-muted-foreground"><p>{tUi(result.coverage.basis)}</p>{result.warnings.map(w => <p key={w}>{tUi(w)}</p>)}<p>{tUi('Recorded at')}: {new Date(result.window.asOf).toLocaleString()}</p></div>
            <ComparisonSummary result={result} />
            {result.rows.length>0&&<ExplorationPanel key={result.runId} result={result} disabled={!!busy} onExplore={explore}/>}
            {!result.rows.length && !result.comparison?.rows.length ? <p className="rounded-lg border p-5 text-sm">{tUi('No historical records match this selection. Adjust the filters.')}</p> : result.spec.charts.map(kind => <section key={kind} className="mb-4 rounded-xl border bg-background p-4"><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><h3 className="font-medium">{tUi(visualizations.find(v => v.id === kind).label)}</h3>{exportButtons(kind)}</div>{kind==='pivot'?<PivotTable key={result.runId} result={result}/>:kind === 'table' ? <ReportTable key={result.runId} result={result} /> : <><ReportChart result={result} kind={kind} /><p className="mt-1 text-xs text-muted-foreground">{tUi(chartCaption(result.spec,kind))}{visualization(kind)?.fallback&&' '+tUi(chartCaption(result.spec,visualization(kind).fallback))}{!visualization(kind)?.aggregate && chartRowCount(result) > (result.spec.display?.limit||CHART_ROW_LIMIT) && ' ' + tUi(result.spec.display?'Chart follows the configured ranking and group limit. Table and exports include all groups.':'Chart shows the first 50 groups. Table and exports include all groups.')}</p></>}</section>)}
            {!result.spec.charts.includes('table') && <details className="rounded-lg border p-3"><summary>{tUi('View report data')}</summary><ReportTable key={result.runId} result={result} /></details>}
          </> : <div className="grid min-h-60 place-content-center rounded-xl border border-dashed p-8 text-center"><IconChartBar className="mx-auto mb-3 size-10 text-emerald-600" /><h3 className="font-medium">{tUi('Your report starts here')}</h3><p className="mt-2 max-w-sm text-sm text-muted-foreground">{tUi('Ask AI or choose your configuration, then run the report to see historical results.')}</p></div>}
          </div>
        </main>
        <aside data-testid="ai-reporting-panel" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm"><Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
          <TabsList className="h-auto shrink-0 flex-wrap justify-start gap-x-5 gap-y-0 px-3"><TabsTrigger value="conversation">{tUi('Conversation')}</TabsTrigger><TabsTrigger value="configuration">{tUi('Configuration')}</TabsTrigger><TabsTrigger value="gallery">{tUi('Gallery')}</TabsTrigger></TabsList>
          <TabsContent value="gallery" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" data-testid="visualization-gallery"><h2 className="font-semibold">{tUi('Visualization gallery')}</h2><p className="text-xs text-muted-foreground">{tUi('Choose up to 12 visualizations. Unavailable types explain the required measures or grouping. Previews use sample data.')}</p><Input placeholder={tUi('Search visualizations…')} value={gallerySearch} onChange={e=>setGallerySearch(e.target.value)}/><div className="grid gap-3">{visualizations.filter(v=>`${tUi(v.label)} ${tUi(v.description)} ${tUi(v.category)}`.toLowerCase().includes(gallerySearch.toLowerCase())).map(v=>{const reason=visualizationReason(spec,v.id);return <button key={v.id} data-visualization={v.id} disabled={!!busy||!!reason||(spec.charts.includes(v.id)?spec.charts.length===1:spec.charts.length>=12)} onClick={()=>change({charts:spec.charts.includes(v.id)?spec.charts.filter(k=>k!==v.id):[...spec.charts,v.id]})} aria-pressed={spec.charts.includes(v.id)} className={`overflow-hidden rounded-lg border bg-background p-3 text-left disabled:opacity-60 ${spec.charts.includes(v.id)?'border-emerald-600':''}`}><VisualizationPreview visualization={v} preview={preview} selected={spec.charts.includes(v.id)} reason={reason}/></button>;})}</div></TabsContent>
          <TabsContent value="conversation" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              <PromptPicker datasets={catalog.datasets} key={datasetId(spec)} dataset={datasetId(spec)} templates={catalog.templates} disabled={!!busy||!catalog.permissions.ai} onChoose={text=>{setQuestion(text);requestAnimationFrame(()=>questionRef.current?.focus());}}/>
              {!messages.length && <div className="space-y-3 text-sm"><IconMessage className="size-7 text-emerald-600" /><h2 className="font-semibold">{tUi('Explore contact center reports')}</h2><p className="text-muted-foreground">{tUi('Describe the period and measures you need: agent status, interactions, handling time, routing offers, queue visits or SLA. Refine the report in the same conversation.')}</p></div>}
              {messages.map((message, i) => <div key={i} className="rounded-lg border bg-background p-3 text-sm"><p className="mb-1 text-xs font-semibold text-muted-foreground">{message.role === 'user' ? tUi('You') : tUi('AI reporting')}</p><p className="whitespace-pre-wrap">{message.content}</p></div>)}
              {busy === 'plan' && <div role="status"><p className="mb-2 text-sm">{tUi('Preparing the report definition…')}</p><Skeleton className="h-20" /></div>}
            </div><form className="shrink-0 space-y-2 border-t p-3" onSubmit={e => { e.preventDefault(); generate(); }}><Textarea ref={questionRef} className="min-h-28 max-h-52" aria-label={tUi('Reporting question')} placeholder={tUi('Ask about agent time, interactions, offers or SLA…')} value={question} onChange={e => setQuestion(e.target.value)} maxLength={4000} disabled={!!busy || !catalog.permissions.ai} /><Button type="submit" className="w-full" disabled={!!busy || invalidFilters || !question.trim() || !catalog.permissions.ai}><IconSparkles className="size-4" />{tUi('Generate report')}</Button>{!catalog.permissions.ai && <p className="text-xs text-muted-foreground">{tUi('AI generation permission is required. You can use the configuration tab.')}</p>}</form>
          </TabsContent>
          <TabsContent value="configuration" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"><fieldset disabled={!!busy} className="space-y-4"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={backgroundExports} onChange={e=>setBackgroundExports(e.target.checked)}/>{tUi('Generate exports in background')}</label>
            <Field label={tUi('Dataset')}><select className={selectClass} value={datasetId(spec)} onChange={e => { remember();setEmptySelections({});setSpec({ ...defaultDatasetSpec(e.target.value,spec.timezone),period: spec.period,...(spec.comparison ? {comparison:spec.comparison} : {}),...(spec.period === 'custom' ? { fromDate: spec.fromDate,toDateExclusive: spec.toDateExclusive } : {}) }); setResult(null); setNotice(''); }}>{catalog.datasets.map(d => <option key={d.id} value={d.id}>{tUi(d.label)}</option>)}</select></Field>
            <p className="text-xs text-muted-foreground">{tUi(DATASETS.find(d => d.id === datasetId(spec)).description)}</p>
            <Field label={tUi('Report title')}><Input value={spec.title} maxLength={160} onChange={e => change({ title: e.target.value })} /></Field>
            <Field label={tUi('Period')}><select className={selectClass} value={spec.period} onChange={e => change({ period: e.target.value })}>{[['last_week','Previous calendar week'],['last_7_days','Previous seven complete days'],['this_week','This week'],['today','Today'],['custom','Custom range']].map(([value,label]) => <option key={value} value={value}>{tUi(label)}</option>)}</select></Field>
            {spec.period === 'custom' && <><Field label={tUi('Start date')}><Input type="date" value={spec.fromDate || ''} onChange={e => change({ fromDate: e.target.value })} /></Field><Field label={tUi('End date (exclusive)')}><Input type="date" value={spec.toDateExclusive || ''} onChange={e => change({ toDateExclusive: e.target.value })} /></Field></>}
            <Field label={tUi('Compare with')}><select className={selectClass} value={spec.comparison?.period || 'none'} onChange={e => change({comparison:e.target.value==='none' ? undefined : {period:e.target.value}})}><option value="none">{tUi('No comparison')}</option><option value="previous_period">{tUi('Previous period')}</option><option value="custom">{tUi('Custom comparison period')}</option></select></Field>
            {spec.comparison && <p className="text-xs text-muted-foreground">{tUi('Choose complete periods with the same number of calendar days. The baseline must end before the main period starts.')}</p>}
            {spec.comparison?.period==='custom' && <><Field label={tUi('Baseline start date')}><Input type="date" value={spec.comparison.fromDate || ''} onChange={e => change({comparison:{...spec.comparison,fromDate:e.target.value}})} /></Field><Field label={tUi('Baseline end date (exclusive)')}><Input type="date" value={spec.comparison.toDateExclusive || ''} onChange={e => change({comparison:{...spec.comparison,toDateExclusive:e.target.value}})} /></Field></>}
            <TimeZoneField value={spec.timezone} onChange={timezone=>change({timezone})} disabled={!!busy}/>{!biz&&<p className="text-xs text-muted-foreground">{tUi('History coverage')}: {history?.first?`${new Date(history.first).toLocaleDateString()} — ${new Date(history.last).toLocaleDateString()}`:tUi('No historical evidence available.')}</p>}
            <Field label={tUi('Group by')}><select className={selectClass} value={spec.groupBy} onChange={e => change({ groupBy: e.target.value })}>{groupsFor(spec).map(([value,label]) => <option key={value} value={value}>{tUi(label)}</option>)}</select></Field>
            {(!biz&&(!acd||(ops&&spec.dataset!=='interaction_outcomes')))&&<>{checklist('agentIds','Agents',agentOptions)}{teamOptions.length>0&&checklist('teamIds','Teams (current membership)',teamOptions)}</>}
            {!biz&&acd&&<>{(!ops||spec.dataset!=='interaction_outcomes')&&checklist('queueIds','Queues',facets?.queues||[])}{checklist('channels','Channels',(facets?.channels||[]).map(id=>({id,name:tUi(id)})),false)}{ops&&checklist('directions','Directions',['inbound','outbound','internal'].map(id=>({id,name:tUi(id)})),false)}</>}
            {biz&&<>{biz.dimensions.map(key=>{const dim=BUSINESS_DIMENSIONS[key];return checklist(dim.filter,dim.label,facets?.[dim.facet]||[],!['channel','evaluator','status','dial_state','message_state','activity'].includes(key));})}{biz.filters.includes('teamIds')&&teamOptions.length>0&&checklist('teamIds','Teams (current membership)',teamOptions)}</>}
            <div className="space-y-2"><p className="text-sm font-medium">{tUi('Measures')}</p>{metricsFor(spec).map(m => <label key={m.id} className="flex items-start gap-2 text-sm" title={tUi(m.description)}><input type="checkbox" checked={spec.metrics.includes(m.id)} disabled={spec.metrics.length === 1 && spec.metrics.includes(m.id)} onChange={e => change({ metrics: e.target.checked ? [...spec.metrics,m.id] : spec.metrics.filter(id => id !== m.id) })} />{tUi(m.label)}</label>)}</div>
            <details className="rounded-xl border bg-background p-3"><summary className="cursor-pointer text-sm font-medium">{tUi('Chart ranking')}</summary><div className="mt-3 space-y-3"><Field label={tUi('Sort chart groups by')}><select className={selectClass} value={spec.display?.sortMetric||''} onChange={e=>change({display:e.target.value?{limit:50,other:false,direction:'desc',...spec.display,sortMetric:e.target.value}:undefined})}><option value="">{tUi('Default order')}</option>{metricsFor(spec).map(m=><option key={m.id} value={m.id}>{tUi(m.label)}</option>)}</select></Field>{spec.display&&<><Field label={tUi('Order')}><select className={selectClass} value={spec.display.direction} onChange={e=>change({display:{...spec.display,direction:e.target.value}})}><option value="desc">{tUi('Highest first')}</option><option value="asc">{tUi('Lowest first')}</option></select></Field><Field label={tUi('Chart group limit')}><select className={selectClass} value={spec.display.limit} onChange={e=>change({display:{...spec.display,limit:Number(e.target.value),other:Number(e.target.value)<50&&spec.display.other&&!spec.comparison}})}>{[5,10,25,50].map(n=><option key={n} value={n}>{n}</option>)}</select></Field><label className="flex gap-2 text-sm"><Checkbox checked={!!spec.display.other} disabled={!allowsOther(spec)} onCheckedChange={v=>change({display:{...spec.display,other:v===true}})}/>{tUi('Combine remaining groups as Other')}</label></>}<p className="text-xs text-muted-foreground">{tUi('Ranking changes group charts only. Aggregate charts, data tables and exports retain all groups. Other uses combined measurements, not an average of group rates.')}</p></div></details>
            <FormulaEditor key={datasetId(spec)} spec={spec} disabled={!!busy} onChange={change}/>
          </fieldset></TabsContent>
          </Tabs></aside>
      </div>}
    </div>}
    {manageId&&<SavedReportManager key={manageId} reportId={manageId} api={api} permissions={catalog.permissions} onClose={()=>setManageId(null)} onDeleted={()=>{if(document?.id===manageId)setDocument(null);setManageId(null);listSaved();}} onOpen={openManaged} onJobs={()=>{setManageId(null);setSection('jobs');}}/>}
  </SupervisorPageShell>;
}
