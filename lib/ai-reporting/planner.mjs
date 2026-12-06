import {buildReportingRequest,parsePlan} from './prompt.mjs';
export {parsePlan} from './prompt.mjs';
import { BUSINESS_DATASETS, business } from './business-catalog.mjs';
import { readBusinessCatalog, validateBusinessSelection } from './business-data.mjs';
import { prepareAiOperation } from '../ai-operations/runtime.mjs';
import { widgetAiRequest } from '../widgets/ai-provider.js';
import { defaultSpec, parseSpec, METRICS, ACD_METRICS, ACD_NOTES, VISUALIZATIONS, fail } from './spec.mjs';
import { claimRequest, digest, parseMessages } from './store.mjs';
import { readAgents, readTeams, resolveWindow } from './data.mjs';
import { readAcdCatalog, validateAcdSelection } from './acd-data.mjs';
import { comparisonSpec, COMPARISON_NOTES } from './comparison.mjs';
import { OPERATIONAL_DATASETS, OPERATIONAL_METRICS, OPERATIONAL_NOTES } from './operational-catalog.mjs';
import { readAvailableOperationalCatalogs, validateOperationalSelection } from './operational-data.mjs';

// One bounded correction of completed but invalid structured output. Provider
// failures and truncated responses are not retried; no invalid plan is executed.
export async function requestValidatedPlan(body,request) {
  let next=body,inputTokens=0,outputTokens=0,hasInput=true,hasOutput=true;
  for(let attempt=0;attempt<2;attempt++){
    const payload=await request('/ai/chat/completions',{method:'POST',body:next,timeoutMs:90000});
    const response=payload.choices?payload:payload.data||{},choice=response.choices?.[0];
    hasInput&&=response.usage?.prompt_tokens!=null;hasOutput&&=response.usage?.completion_tokens!=null;
    inputTokens+=response.usage?.prompt_tokens??0;outputTokens+=response.usage?.completion_tokens??0;
    if(choice?.finish_reason!=='stop')throw fail('AI did not finish a report definition. Try again or use the editor.',502);
    try{return {plan:parsePlan(choice.message?.content),validationRepairs:attempt,usage:{inputTokens:hasInput?inputTokens:null,outputTokens:hasOutput?outputTokens:null}};}
    catch(error){
      if(attempt||![400,502].includes(error.status))throw error;
      next={...body,messages:[...body.messages,{role:'assistant',content:String(choice.message?.content||'').slice(0,40000)},
        {role:'user',content:JSON.stringify({validationError:error.message,instruction:'Correct the report definition using the original request and catalog. Preserve the requested intent, dates and filters. Select only the requested measures in metrics; formula input measures need not be displayed. Every non-table chart must use matching units. Return the full validated JSON, or clarify if the request cannot be represented.'})}]};
    }
  }
}
export async function planReport(pool, { owner, scope, scopeHash, spec: input, question, messages, requestId, reauthorize = async () => {} }, { request = widgetAiRequest } = {}) {
  if (typeof question !== 'string' || !question.trim() || question.length > 4000) throw fail('Enter a reporting question of up to 4,000 characters.');
  scope={...scope,_reportingOwner:owner};
  const spec = parseSpec(input || defaultSpec()), history = parseMessages(messages);
  if(business(spec))await validateBusinessSelection(pool,scope,spec);
  const reservation = await claimRequest(pool, 'plan', owner, requestId, digest({ spec, question, history }), scopeHash);
  if (reservation.previous) { await reauthorize(); if(business(reservation.previous.result.spec))await validateBusinessSelection(pool,scope,reservation.previous.result.spec);return reservation.previous.result; }
  try {
    let agents = await readAgents(pool, scope);
    if (agents.length > 200 && (spec.agentIds.length || spec.teamIds.length)) agents = await readAgents(pool, scope, spec);
    const teams = await readTeams(pool, agents);
    const acd = await readAcdCatalog(pool, scope);
    const availableOperational=await readAvailableOperationalCatalogs(pool,scope);
    const operationalCatalog=Object.fromEntries(Object.entries(availableOperational).map(([id,c])=>
      [id,{...c,agents:c.agents.slice(0,200),teams:c.teams.slice(0,200),queues:c.queues.slice(0,200),truncated:c.agents.length>200||c.teams.length>200||c.queues.length>200}]));
    const operationalDatasets=OPERATIONAL_DATASETS.filter(d=>operationalCatalog[d.id]);
    const businessCatalog={};
    for(const d of BUSINESS_DATASETS){try{const c=await readBusinessCatalog(pool,scope,d.id);businessCatalog[d.id]=Object.fromEntries(Object.entries(c).map(([key,items])=>[key,items.slice(0,200)]));businessCatalog[d.id].truncated=Object.values(c).some(items=>items.length>200);}catch(e){if(e.status!==403&&e.status!==422)throw e;}}
    const businessDatasets=BUSINESS_DATASETS.filter(d=>businessCatalog[d.id]);
    if (acd.queues.length > 200 && spec.queueIds?.length) acd.queues = acd.queues.filter(q => spec.queueIds.includes(q.id));
    if (acd.queues.length > 200) throw fail('Select queues before using AI with more than 200 available queues.', 422);
    // Bound context size and never send source intervals or customer content.
    if (agents.length > 200) throw fail('Select an agent or team before using AI with more than 200 available agents.', 422);
    const periods = {};
    for (const period of ['last_week','last_7_days','this_week','today']) periods[period] = await resolveWindow(pool, { ...spec, period });

    const body = await prepareAiOperation('report-planning', buildReportingRequest({
      currentSpec: spec, periods, agents: agents.map(a => ({ id: a.id, name: a.name })), teams, metrics: METRICS, visualizations: VISUALIZATIONS,
      acd: { queues: acd.queues, channels: acd.channels }, acdMetrics: ACD_METRICS, acdNotes: ACD_NOTES, comparisonNotes: COMPARISON_NOTES, history, question,
      businessCatalog,businessDatasets,operationalCatalog,operationalDatasets,operationalMetrics:Object.fromEntries(operationalDatasets.map(d=>[d.id,OPERATIONAL_METRICS[d.id]])),operationalNotes:OPERATIONAL_NOTES,
    }), { pool });
    const {plan,usage,validationRepairs}=await requestValidatedPlan(body,request);
    if (plan.spec) {
      if(plan.spec.schemaVersion===4)await validateBusinessSelection(pool,scope,plan.spec);
      else if(plan.spec.schemaVersion===3)await validateOperationalSelection(pool,scope,plan.spec);
      else if (plan.spec.schemaVersion === 2) await validateAcdSelection(pool, scope, plan.spec);
      else {
        const selected = await readAgents(pool, scope, plan.spec), allowedTeams = await readTeams(pool, selected);
        if (plan.spec.teamIds.some(id => !allowedTeams.some(t => t.id === id))) throw fail('AI selected an unavailable team. Please clarify the selection.', 422);
      }
      comparisonSpec(plan.spec,await resolveWindow(pool, plan.spec));
    }
    await reauthorize();
    if(business(plan.spec))await validateBusinessSelection(pool,scope,plan.spec);
    const result = { ...plan, model: body.model, usage, validationRepairs };
    await pool.query("UPDATE cc_ai_reporting_plans SET state='completed',result=$2::jsonb WHERE id=$1", [reservation.id, JSON.stringify(result)]);
    return result;
  } catch (e) { await pool.query("UPDATE cc_ai_reporting_plans SET state='failed' WHERE id=$1", [reservation.id]); throw e; }
}
