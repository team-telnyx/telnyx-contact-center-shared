import { businessDataset } from './business-catalog.mjs';
import { validateBusinessSelection } from './business-data.mjs';
import { assertBusinessResultAccess } from './business-access.mjs';
import { effectiveAccess, loadRoleDefinitions, can, scopeFor } from '../authz/effective.mjs';
import { resolveScope } from '../authz/scope.mjs';
import { readAgents } from './data.mjs';
import { subjectInScope, validateAcdSelection, reportingScopes } from './acd-data.mjs';
import { fail } from './spec.mjs';
import { scopeDigest } from './store.mjs';
import { validateOperationalSelection } from './operational-data.mjs';

// Status intervals have no channel and ordinary interactions have no campaign attribution.
// An object-list grant cannot authorize a whole domain aggregate.
export function canReportDataset(access, dataset) {
  const d = businessDataset(dataset);
  if (d && (!can(access.access, d.permission) || scopeFor(access.access, d.permission)?.grants?.some(g =>
    g.objects?.[d.permission.split(':')[0]]?.mode === 'list' ||
    (g.campaigns && g.campaigns.mode !== 'all' && d.category !== 'Outbound')))) return false;
  return reportingScopes(access.scope).every(scope => (scope.clauses || [scope]).every(grant =>
    (grant.campaignIds == null || d?.category === 'Outbound') &&
    (dataset !== 'agent_time' || grant.channels == null)));
}

// Used by background processes without a browser session. Reload policies and
// the account at every boundary; stored roles or scopes never grant permission.
export async function reportingAccess(pool, owner, permission = 'reports:read') {
  const user = (await pool.query('SELECT * FROM users WHERE id=$1',[owner])).rows[0];
  if (!user || user.active === false) throw fail('Reporting account is unavailable.',403);
  const access = await effectiveAccess(user,await loadRoleDefinitions(pool,{force:true}));
  if (!can(access,'screen:supervisor.ai-reporting') || !can(access,'reports:read') || !can(access,permission))
    throw fail('Reporting permission was revoked.',403);
  const readScope = await resolveScope(pool,user,access,'reports:read');
  const actionScope = await resolveScope(pool,user,access,permission);
  const resolvedScope = permission === 'reports:read' ? readScope : await intersectReportingScopes(pool,readScope,actionScope);
  const scope={...resolvedScope,_reportingOwner:String(owner),_reportingPermission:permission};
  return {user,access,scope,readScope,scopeHash:scopeDigest(readScope),operationHash:scopeDigest(scope)};
}
export async function intersectReportingScopes(pool, read, action) {
  // Unrestricted sharing also includes supervisors without agent telemetry.
  if (!read.restricted && !action.restricted)
    return {...read,reportingScopes:[read,action]};
  const [base,allowed] = await Promise.all([readAgents(pool,read),readAgents(pool,action)]);
  const ids = new Set(allowed.map(a=>a.id));
  return {restricted:true,agentIds:base.filter(a=>ids.has(a.id)).map(a=>a.id),selfId:null,reportingScopes:[read,action]};
}
export async function assertSpecAccess(pool,spec,scope) {
  if(spec.schemaVersion===4)await validateBusinessSelection(pool,scope,spec);
  else if(spec.schemaVersion===3)await validateOperationalSelection(pool,scope,spec);
  else if (spec.schemaVersion===2) await validateAcdSelection(pool,scope,spec);
  else {
    const agents=await readAgents(pool,scope,spec), teams=new Set(agents.flatMap(a=>a.team_ids));
    if(spec.teamIds.some(id=>!teams.has(id)))throw fail('One or more selected teams are unavailable in this scope.',403);
  }
}
export async function assertResultAccess(pool,result,scope) {
  await assertBusinessResultAccess(pool,result,scope);
  const permitted=new Set((await readAgents(pool,scope)).map(a=>a.id));
  for(const part of [result,result.comparison?.baseline].filter(Boolean))
    if((part.sourceAgentIds||[]).some(id=>!permitted.has(id)) || (part.sourceSubjects||[]).some(s=>!subjectInScope(scope,s)))
      throw fail('This result contains data outside your current operation scope. Narrow and run the report again.',403);
}
