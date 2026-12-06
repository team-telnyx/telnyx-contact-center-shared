import { businessDataset, BUSINESS_DATASETS } from './business-catalog.mjs';
import { readBusinessCatalog } from './business-data.mjs';
import { assertBusinessResultAccess } from './business-access.mjs';
import { getPostgresPool } from '../postgres.mjs';
import { METRICS, VISUALIZATIONS, DATASETS, ACD_METRICS, defaultSpec, defaultDatasetSpec, fail, parseSpec } from './spec.mjs';
import { readAgents, readTeams } from './data.mjs';
import { readAcdCatalog, subjectInScope } from './acd-data.mjs';
import { createRun, readRun, saveReport, digest, scopeDigest, readReport, listRuns, listRevisions, readRevision, listReports, deleteReport } from './store.mjs';
import { planReport } from './planner.mjs';
import { shareRecipients, readShares, replaceShares, listShared, openShared, listLibraryTemplates } from './sharing.mjs';
import { listSchedules, saveSchedule, scheduleAction } from './schedules.mjs';
import { enqueueJob, listJobs, readJob, cancelJob, downloadArtifact } from './jobs.mjs';
import { reportingAccess, intersectReportingScopes, assertSpecAccess } from './access.mjs';
import { readAvailableOperationalCatalogs } from './operational-data.mjs';
import { OPERATIONAL_DATASETS } from './operational-catalog.mjs';
import { reportTemplates } from './templates.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
async function bodyOf(request) {
  const text = await request.text();
  if (text.length > 120000) throw fail('Reporting request is too large.', 413);
  try { const value = JSON.parse(text); if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error(); return value; } catch { throw fail('Invalid JSON request.'); }
}
export async function dispatchReporting(request, context, initial, authorize) {
  try {
    if (!initial.can('screen:supervisor.ai-reporting')) throw fail('AI reporting access is required.', 403);
    const pool = getPostgresPool();
    if (!pool) throw fail('Reporting database is unavailable.', 503);
    const path = (await context.params)?.path || [], method = request.method, owner = String(initial.user.id), scopeHash = scopeDigest(initial.scope);
    initial={...initial,scope:{...initial.scope,_reportingOwner:owner}};
    const reauthorize = async permission => {
      const current = await authorize('reports:read');
      if (!current.can('screen:supervisor.ai-reporting') || String(current.user.id) !== owner || scopeDigest(current.scope) !== scopeHash)
        throw fail('Your reporting access changed. Reload the page.', 403);
      return permission ? authorize(permission) : current;
    };
    const restrict = async permission => {
      const action = await reauthorize(permission);
      return {...await intersectReportingScopes(pool,initial.scope,action.scope),_reportingOwner:owner};
    };
    const checkResultAccess = async (result, permission) => {
      // Exports can finish after a role changes. Reload policies both before
      // rendering and before returning bytes instead of trusting the API cache.
      const access = await reportingAccess(pool,owner,permission);
      if(access.scopeHash!==scopeHash)throw fail('Your reporting access changed. Reload the page.',403);
      await assertBusinessResultAccess(pool,result,access.scope);
      const scope = access.scope, permitted = new Set((await readAgents(pool,scope)).map(a=>a.id));
      if ((result.sourceAgentIds || []).some(id => !permitted.has(id)) || (result.sourceSubjects || []).some(subject => !subjectInScope(scope, subject)))
        throw fail('This result contains data outside your current operation scope. Narrow and run the report again.', 403);
      const baseline = result.comparison?.baseline;
      if (baseline && ((baseline.sourceAgentIds || []).some(id => !permitted.has(id)) || (baseline.sourceSubjects || []).some(subject => !subjectInScope(scope,subject))))
        throw fail('The comparison contains data outside your current operation scope. Narrow and run the report again.',403);
    };
    const checkSpecAccess = (spec, scope) => assertSpecAccess(pool,spec,scope);
    if (method === 'GET' && path.join('/') === 'catalog') {
      const agents = await readAgents(pool, initial.scope), teams = await readTeams(pool, agents);
      const timezone = new URL(request.url).searchParams.get('timezone') || 'UTC';
      const spec = defaultSpec(timezone);
      const audit = (await pool.query('SELECT min(started_at) first,max(ended_at) last,count(*)::int intervals FROM cc_agent_status_intervals WHERE user_id=ANY($1::text[])', [agents.map(a => a.id)])).rows[0];
      const acd = await readAcdCatalog(pool, initial.scope);
      const operational=await readAvailableOperationalCatalogs(pool,initial.scope);
      const businessCatalog={};
      for(const d of BUSINESS_DATASETS){try{businessCatalog[d.id]=await readBusinessCatalog(pool,initial.scope,d.id);}catch(e){if(e.status!==403&&e.status!==422)throw e;}}
      const datasets=DATASETS.filter(d=>(!businessDataset(d.id)||businessCatalog[d.id])&&(!OPERATIONAL_DATASETS.some(o=>o.id===d.id)||operational[d.id]));
      return json({ agents, teams, metrics: METRICS, datasets, business:businessCatalog, acdMetrics: ACD_METRICS, acd, operational, visualizations: VISUALIZATIONS, defaultSpec: spec, audit,
        permissions: { ai: initial.can('reports:ai'), save: initial.can('reports:create'), update: initial.can('reports:update'), export: initial.can('reports:export'), share: initial.can('reports:share'), schedule: initial.can('reports:schedule'), delete:initial.can('reports:delete') },
        templates: reportTemplates(timezone).filter(t=>datasets.some(d=>d.id===(t.spec.dataset||'agent_time'))) });
    }
    if(method==='GET'&&path.join('/')==='templates')return json(await listLibraryTemplates(pool,owner,scopeHash,initial.scope));
    if(method==='GET'&&path.join('/')==='recipients')return json(await shareRecipients(pool,await restrict('reports:share')));
    if(method==='GET'&&path.join('/')==='shared')return json(await listShared(pool,owner,initial.scope));
    if(method==='GET'&&path.length===2&&path[0]==='shared')return json(await openShared(pool,path[1],owner,initial.scope));
    if(path[0]==='reports'&&((method==='POST'&&path.length===3&&path[2]==='delete')||(method==='DELETE'&&path.length===2))){
      const scope=await restrict('reports:delete'),body=await bodyOf(request);
      const report=await readReport(pool,path[1],owner,scopeHash);
      await checkSpecAccess(parseSpec(report.spec),scope);
      if(report.run_id)await checkResultAccess(await readRun(pool,report.run_id,owner,scopeHash),'reports:delete');
      return json(await deleteReport(pool,path[1],owner,body.version));
    }
    if(path.length===3&&path[0]==='reports'&&path[2]==='shares'){
      const scope=await restrict('reports:share');
      if(method==='GET')return json(await readShares(pool,path[1],owner,scopeHash));
      if(method==='POST')return json(await replaceShares(pool,path[1],owner,scopeHash,await bodyOf(request),scope));
    }
    if(path.join('/')==='schedules'){
      await reauthorize('reports:schedule');
      if(method==='GET')return json(await listSchedules(pool,owner,scopeHash));
      if(method==='POST')return json({schedule:await saveSchedule(pool,owner,scopeHash,await bodyOf(request))},201);
    }
    if(method==='POST'&&path.length===2&&path[0]==='schedules'){
      await reauthorize('reports:schedule');return json(await scheduleAction(pool,path[1],owner,scopeHash,await bodyOf(request)));
    }
    if(path.join('/')==='jobs'){
      if(method==='POST')return json({job:await enqueueJob(pool,owner,scopeHash,await bodyOf(request))},202);
      if(method==='GET')return json(await listJobs(pool,owner,scopeHash,new URL(request.url).searchParams.get('after')));
    }
    if(path[0]==='jobs'&&path.length===2&&method==='GET')return json({job:await readJob(pool,path[1],owner,scopeHash)});
    if(path[0]==='jobs'&&path.length===3&&path[2]==='cancel'&&method==='POST')return json({job:await cancelJob(pool,path[1],owner,scopeHash)});
    if(path[0]==='jobs'&&path.length===3&&path[2]==='download'&&method==='GET'){
      const format=new URL(request.url).searchParams.get('format'),artifact=await downloadArtifact(pool,path[1],format,owner,scopeHash);
      return new Response(artifact.bytes,{headers:{'Content-Type':artifact.content_type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Disposition':`attachment; filename="report-${path[1]}.${format}"`}});
    }
    if (method === 'POST' && path.join('/') === 'plan') {
      const body = await bodyOf(request), scope = await restrict('reports:ai');
      const plan = await planReport(pool, { ...body, owner, scope, scopeHash: digest([scopeHash, scopeDigest(scope)]), reauthorize: async () => {
        if (scopeDigest(await restrict('reports:ai')) !== scopeDigest(scope)) throw fail('AI reporting scope changed. Reload the page.', 403);
      } });
      return json(plan);
    }
    if (method === 'POST' && path.join('/') === 'runs') {
      const body = await bodyOf(request);
      const result = await createRun(pool, { owner, scope: initial.scope, scopeHash, spec: body.spec, requestId: body.requestId, reauthorize: () => reauthorize() });
      return json(result, 201);
    }
    if (method === 'GET' && path.join('/') === 'runs') return json(await listRuns(pool,owner,scopeHash,new URL(request.url).searchParams.get('after')));
    if (method === 'GET' && path.length === 2 && path[0] === 'runs') {
      const result = await readRun(pool, path[1], owner, scopeHash);
      await checkResultAccess(result, 'reports:read');
      return json(result);
    }
    if (method === 'GET' && path.length === 3 && path[0] === 'runs' && path[2] === 'export') {
      const result = await readRun(pool, path[1], owner, scopeHash);
      await checkResultAccess(result, 'reports:export');
      const url = new URL(request.url), format = url.searchParams.get('format'), widget = url.searchParams.get('widget') || 'all';
      const { exportReport } = await import('./exports.mjs');
      const output = await exportReport(result, format, widget);
      await checkResultAccess(result, 'reports:export');
      return new Response(output.bytes, { headers: { 'Content-Type': output.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${result.spec.dataset || 'agent-time'}-${result.runId}.${format}"` } });
    }
    if (method === 'GET' && path.join('/') === 'reports') return json(await listReports(pool,owner,scopeHash));
    if (method === 'GET' && path.length === 3 && path[0] === 'reports' && path[2] === 'revisions')
      return json(await listRevisions(pool,path[1],owner,scopeHash,new URL(request.url).searchParams.get('before')));
    if (method === 'GET' && path.length === 4 && path[0] === 'reports' && path[2] === 'revisions') {
      const value=await readRevision(pool,path[1],path[3],owner,scopeHash);
      await checkSpecAccess(parseSpec(value.revision.spec),initial.scope);
      const result=value.revision.run_id ? await readRun(pool,value.revision.run_id,owner,scopeHash) : null;
      return json({...value,result});
    }
    if (method === 'POST' && path.length === 3 && path[0] === 'reports' && path[2] === 'restore') {
      const body=await bodyOf(request),scope=await restrict('reports:update');
      const {revision}=await readRevision(pool,path[1],body.revision,owner,scopeHash);
      await checkSpecAccess(parseSpec(revision.spec),scope);
      const result=revision.run_id ? await readRun(pool,revision.run_id,owner,scopeHash) : null;
      if(result) await checkResultAccess(result,'reports:update');
      await reauthorize('reports:update');
      const report=await saveReport(pool,owner,{id:path[1],version:body.version,spec:revision.spec,messages:revision.messages,runId:revision.run_id},scopeHash,{restoredFrom:revision.version});
      return json({report,result});
    }
    if (method === 'GET' && path.length === 2 && path[0] === 'reports') {
      const report = await readReport(pool,path[1],owner,scopeHash);
      // Conversation and definitions can contain scoped labels. Require that all
      // saved result subjects remain authorized before returning the document.
      let result = null, resultError = null;
      if (report.run_id) {
        try { result = await readRun(pool, report.run_id, owner, scopeHash); }
        catch (error) { if (error.status === 403) throw error; resultError = error.message; }
      }
      const spec = parseSpec(report.spec);
      await checkSpecAccess(spec,initial.scope);
      return json({ report, result, resultError });
    }
    if (method === 'POST' && path.join('/') === 'reports') {
      const body = await bodyOf(request), permission = body.id ? 'reports:update' : 'reports:create';
      const scope = await restrict(permission);
      const spec = parseSpec(body.spec);
      await checkSpecAccess(spec,scope);
      if (body.runId) await checkResultAccess(await readRun(pool, body.runId, owner, scopeHash), permission);
      return json({ report: await saveReport(pool, owner, body, scopeHash) }, body.id ? 200 : 201);
    }
    throw fail('Reporting endpoint not found.', 404);
  } catch (error) {
    if (error.status) return json({ error: error.message }, error.status);
    // Database/provider diagnostics must not leak query text or credentials.
    console.error('ai_reporting_failed', { code: error.code || 'internal', type: error.name });
    return json({ error: 'Reporting could not complete. Retry or narrow the report.' }, 500);
  }
}
