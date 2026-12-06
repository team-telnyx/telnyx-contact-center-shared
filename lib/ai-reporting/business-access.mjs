import { effectiveAccess, loadRoleDefinitions, can } from '../authz/effective.mjs';
import { resolveScope, interactionScopeSql, agentScopeSql } from '../authz/scope.mjs';
import { unitInScope } from '../wfm/domain.mjs';
import { businessDataset } from './business-catalog.mjs';
import { reportingScopes } from './acd-data.mjs';
import { scopeDigest } from './hash.mjs';
import { fail } from './spec.mjs';

// Domain grants are independent of reporting grants. Carry the authenticated
// actor only in server-side scope objects, never in a ReportSpec or result.
export async function businessAccess(db, scope, dataset) {
  const d = businessDataset(dataset);
  const user = scope?._reportingOwner && (await db.query('SELECT * FROM users WHERE id=$1', [scope._reportingOwner])).rows[0];
  if (!d || !user || user.active === false) throw fail('Source data access is unavailable.', 403);
  const access = await effectiveAccess(user, await loadRoleDefinitions(db, {force:true}));
  if (!can(access, d.permission)) throw fail('The source data permission is required for this report.', 403);
  const source = await resolveScope(db, user, access, d.permission);
  const scopes = [...reportingScopes(scope), source];
  if(d.category==='Workforce'&&scope._reportingPermission==='reports:export'){
    if(!can(access,'workforce:export'))throw fail('Workforce export permission is required for this report.',403);
    scopes.push(await resolveScope(db,user,access,'workforce:export'));
  }
  let units = [];
  if (d.category === 'Workforce') {
    if (!(await db.query("SELECT to_regclass('wfm_units') present")).rows[0].present)
      throw fail('Workforce data has not been initialized.', 422);
    units = (await db.query('SELECT id::text,name,config FROM wfm_units ORDER BY name,id')).rows
      .filter(u => !u.config.sandbox && scopes.every(s => unitInScope(u,s)));
  }
  return {scopes, units, hash:scopeDigest({source, units:units.map(u=>({id:u.id,config:u.config}))})};
}

function campaignClause(scope, values) {
  if (!scope?.restricted) return 'TRUE';
  if (scope.clauses) return '(' + scope.clauses.map(s=>campaignClause(s,values)).join(' OR ') + ')';
  // A campaign ledger has no historical agent/queue participation. A narrow
  // membership grant cannot silently become access to all campaign outcomes.
  if (scope.campaignIds == null && (scope.queueIds != null || scope.teamAgentIds != null || scope.agentIds != null)) return 'FALSE';
  const parts=[];
  if(scope.campaignIds != null)parts.push(`f.campaign_id=ANY($${values.push(scope.campaignIds)}::text[])`);
  if(scope.channels != null)parts.push(`f.channel=ANY($${values.push(scope.channels)}::text[])`);
  return parts.length ? '('+parts.join(' AND ')+')' : 'TRUE';
}
function creatorClause(scope,values) {
  if(!scope?.restricted)return 'TRUE';
  if(scope.clauses)return '('+scope.clauses.map(s=>creatorClause(s,values)).join(' OR ')+')';
  if(scope.channels!=null||scope.campaignIds!=null)return 'FALSE';
  return '('+(agentScopeSql(scope,'f.agent_id',values).join(' AND ')||'TRUE')+')';
}
function creatorInScope(scope,id){
  if(!scope?.restricted)return true;
  if(scope.clauses)return scope.clauses.some(s=>creatorInScope(s,id));
  if(scope.channels!=null||scope.campaignIds!=null)return false;
  return scope.agentIds==null||scope.agentIds.includes(id)||scope.selfId===id;
}
export function businessScopeSql(dataset, access, values) {
  const d=businessDataset(dataset);
  if(d.category==='Workforce')return [`f.unit_id=ANY($${values.push(access.units.map(u=>u.id))}::text[])`];
  if(d.category==='Contacts')return access.scopes.map(scope=>creatorClause(scope,values));
  if(d.category==='Outbound')return access.scopes.map(scope=>campaignClause(scope,values));
  return access.scopes.flatMap(scope=>interactionScopeSql(scope,{...(dataset==='assisted_intake'?{}:{workItem:'f.work_item_id'}),queue:'f.queue_id',agent:'f.agent_id',channel:'f.channel'},values));
}

function campaignInScope(scope, subject) {
  if(!scope?.restricted)return true;
  if(scope.clauses)return scope.clauses.some(s=>campaignInScope(s,subject));
  if(scope.campaignIds==null&&(scope.queueIds!=null||scope.teamAgentIds!=null||scope.agentIds!=null))return false;
  return (scope.campaignIds==null||scope.campaignIds.includes(subject.id))&&(scope.channels==null||scope.channels.includes(subject.channel));
}

export async function assertBusinessResultAccess(db,result,scope) {
  for(const part of [result,result.comparison?.baseline].filter(Boolean)) {
    if(!businessDataset(part.spec))continue;
    const access=await businessAccess(db,scope,part.spec.dataset);
    if(access.hash!==part.sourcePolicyHash)throw fail('Source permissions or planning configuration changed. Run this report again.',403);
    if((part.sourceCreators||[]).some(id=>!access.scopes.every(s=>creatorInScope(s,id))))throw fail('Contact record scope changed. Run a narrower report.',403);
    if((part.sourceCampaigns||[]).some(subject=>!access.scopes.every(s=>campaignInScope(s,subject))))
      throw fail('The source result is outside the current operation scope. Run a narrower report.',403);
  }
}
