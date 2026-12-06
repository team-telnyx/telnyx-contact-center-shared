import { reconciliationReads } from './handoff-reconciliation.mjs';
import { auditCommands } from './audit-reads.mjs';
import { describeAccess, effectiveAccess, loadRoleDefinitions } from '../authz/effective.mjs';
import {incidentReports} from './incident-reports.mjs';
import {investigationCommands} from './interaction-evidence.mjs';
import {numberMarketReads} from './number-lifecycle.mjs';
import {assistantDistribution,assistantTags} from './assistant-lifecycle.mjs';
import {configurationReads,assistantRequester} from './configuration-reads.mjs';
import {readUtilization} from '../acd/utilization.mjs';
import {conversationCommands} from './conversation-analytics.mjs';
import {z} from 'zod';
import {queueConfigConditions,accessible,channelObjectConditions,visibleIds} from './tool-scope.mjs';
import {agentScopeSql} from '../authz/scope.mjs';
import {emailAdminResource} from '../email/admin.mjs';
import {voiceRequest} from './voice-changes.mjs';
const page=z.strictObject({offset:z.number().int().nonnegative().max(100000).optional()});
const slice=(items,offset)=>({items:items.slice(offset,offset+25),nextOffset:offset+25<items.length?offset+25:null});
export function readCommands(authz,scopeFor,db){
  const tools={...reconciliationReads(authz,scopeFor,db),...auditCommands(authz,scopeFor,db),...incidentReports(authz,scopeFor,db),...investigationCommands(authz,scopeFor,db),...numberMarketReads(authz,scopeFor),...conversationCommands(authz,scopeFor,db),...configurationReads(authz,scopeFor,db)};
  if(authz.can('ai_assistants:read'))tools.get_ai_assistant_rollout={family:'assistants',description:'Read the live tags and the percentage of incoming traffic served by each version.',schema:z.strictObject({assistantId:z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)}),async run(a){
    accessible(await scopeFor('ai_assistants:read'),a.assistantId);
    const [tags,traffic]=await Promise.all([assistantTags(voiceRequest,a),assistantDistribution(voiceRequest,a)]);
    return {tags,traffic};
  }};
  if (authz.can('users:read')) {
    async function readUsers({userId, search = '', offset = 0}) {
      const scope = await scopeFor('users:read');
      const params = [];
      const grants = (scope.objectClauses || scope.clauses || [scope]).map(grant => {
        const terms = agentScopeSql(grant, 'u.id', params);
        if (grant.objectIds) {
          params.push(grant.objectIds);
          terms.push('u.id = ANY($' + params.length + '::text[])');
        }
        return '(' + (terms.join(' AND ') || 'TRUE') + ')';
      });
      const where = ['(' + (grants.join(' OR ') || 'FALSE') + ')'];
      if (userId) {
        params.push(userId);
        where.push('u.id=$' + params.length);
      } else if (search) {
        params.push(search);
        where.push("strpos(lower(concat_ws(' ',u.username,u.first_name,u.last_name,u.nick)),lower($" + params.length + '))>0');
      }
      const fields = userId ? ',u.nick,u.agent_groups,u.skills,u.experimental_features,u.headset_controls_enabled,u.extension,u.voice_number,u.sms_number,u.mobile,ARRAY(SELECT qa.queue_id FROM cc_queue_user_assignments qa WHERE qa.user_id=u.id AND qa.enabled AND qa.deactivated_at IS NULL ORDER BY qa.queue_id) AS queue_ids' : '';
      params.push(offset);
      const {rows} = await db.query('SELECT u.id,u.username,u.first_name,u.last_name,u.roles,u.active,u.verified' + fields +
        ' FROM users u WHERE ' + where.join(' AND ') + ' ORDER BY u.username,u.id LIMIT 26 OFFSET $' + params.length, params);
      if (userId) {
        if (!rows.length) throw Error('User unavailable');
        const {budget,policies}=await readUtilization(db,'agent',userId);
        return {...rows[0],utilization:{budget,policies}};
      }
      return {items:rows.slice(0,25),nextOffset:rows.length > 25 ? offset + 25 : null};
    }
    if (authz.can('roles:read')) tools.get_user_effective_access = {
      family:'users',description:'Read the effective roles, operations, screens and configured scope policies of a visible user. Requires full role visibility.',
      schema:z.strictObject({userId:z.string().min(1).max(160)}),
      async run({userId}) {
        if ((await scopeFor('roles:read')).restricted) throw Object.assign(Error('Role inventory permission required'),{status:403});
        const user = await readUsers({userId});
        const definitions = await loadRoleDefinitions(db,{force:true});
        const effective = await effectiveAccess(user,definitions);
        return {userId,...describeAccess(effective),grantingRoles:effective.definitions.map(role=>({id:role.key,permissions:role.permissions,scopes:role.scopes}))};
      },
    };
    tools.list_users = {family:'users',description:'Search visible Contact Center accounts by username or name. Returns IDs, roles and account state.',schema:page.extend({search:z.string().trim().max(160).optional()}),run:readUsers};
    tools.get_user = {family:'users',description:'Read the scoped user profile, roles, team IDs, skills, headset and experimental settings by exact account ID.',schema:z.strictObject({userId:z.string().min(1).max(160)}),run:readUsers};
  }
  function simple(name,family,permission,description,sql){
    if(!authz.can(permission))return;
    tools[name]={family,description,schema:page,async run({offset=0}){
      if((await scopeFor(permission)).restricted)throw Error('Account inventory permission required');
      const r=await db.query(sql+' LIMIT 26 OFFSET $1',[offset]);
      return {items:r.rows.slice(0,25),nextOffset:r.rows.length>25?offset+25:null};
    }};
  }
  simple('list_user_roles','users','users:read','List configured user role names and keys for the Users editor. Proposal validation checks which roles you may assign.', 'SELECT id,name,is_system FROM cc_roles ORDER BY name,id');
  simple('list_workflow_drafts','workflows','workflows:read','Inspect inactive Agent Assist workflow definitions.','SELECT id,name,category,updated_at FROM aa_workflows WHERE NOT is_active ORDER BY name,id');
  simple('list_widget_drafts','widgets','widgets:read','List widget drafts with their review version.','SELECT w.id,w.name,r.version,r.edit_version FROM cc_widgets w JOIN cc_widget_revisions r ON w.id=r.widget_id WHERE r.state=\'draft\' ORDER BY w.name,w.id');
  simple('list_process_definitions','processes','process_definitions:read','List published process names and versions.','SELECT flow_id,version,name,published_at,retired_at FROM cc_process_versions ORDER BY name,version DESC');
  for(const [name,family,permission,table] of [['list_managed_sms_numbers','sms','sms_admin:read','cc_sms_numbers'],['list_whatsapp_routing','whatsapp','whatsapp_admin:read','cc_whatsapp_numbers']]){
    if(!authz.can(permission)||!authz.can('queues:read'))continue;
    tools[name]={family,description:'Inspect managed business-number mappings, queue routing and sending state.',schema:page,async run({offset=0}){
      const params=[],qs=await scopeFor('queues:read'),ps=await scopeFor(permission);
      const conditions=[...queueConfigConditions(qs,'queue_id',params),...channelObjectConditions(ps,family,params)];
      params.push(offset);
      const {rows}=await db.query(`SELECT id,name,queue_id,messaging_profile_id,routing_enabled,sending_enabled FROM ${table} WHERE ${conditions.join(' AND ')} ORDER BY name,id LIMIT 26 OFFSET $${params.length}`,params);
      return {items:rows.slice(0,25),nextOffset:rows.length>25?offset+25:null};
    }};
  }
  if(authz.can('email_admin:read'))tools.list_email_domains={family:'email',description:'Read the verification status of managed email domains.',schema:page,async run({offset=0}){
    if((await scopeFor('email_admin:read')).restricted)throw Error('Domain inventory permission required');
    const {data}=await emailAdminResource(db,new URLSearchParams({resource:'domains'}));
    return slice(data.map(d=>({id:d.id,name:d.domain||d.name,status:d.status||d.verification_status||null})),offset);
  }};
  if(authz.can('ai_tools:read'))tools.list_shared_assistant_tools={family:'assistants',description:'List names and IDs from the shared Tools Library.',schema:page,async run({offset=0}){
    const ids=visibleIds(await scopeFor('ai_tools:read'));
    if(ids && !ids.length)return slice([],offset);
    const {data}=await voiceRequest('/ai/tools');return slice(data.filter(t=>!ids || ids.includes(t.id)).map(t=>({id:t.id,name:t.name||t.display_name,type:t.type})),offset);
  }};
  if(authz.can('ai_assistants:read'))tools.list_assistant_versions={family:'assistants',description:'List versions for a visible assistant by exact ID.',schema:page.extend({assistantId:z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)}),async run({assistantId,offset=0}){
    accessible(await scopeFor('ai_assistants:read'),assistantId);
    const request=await assistantRequester(db,assistantId);
    const {data}=await request('/ai/assistants/'+assistantId+'/versions');
    return slice(data.map(v=>({id:v.id,version:v.version_id||v.version,created_at:v.created_at})),offset);
  }};
  if(authz.can('ai_assistants:read'))tools.inspect_assistant_evaluation={
    family:'assistants',description:'Read the outcome of an assistant version test launched by this user and connection.',
    schema:z.strictObject({operationId:z.uuid()}),
    async run({operationId}){
      const {rows:[op]}=await db.query(`SELECT args,receipt FROM cc_mcp_operations WHERE id=$1 AND actor=$2
        AND grant_id IS NOT DISTINCT FROM $3 AND tool='propose_assistant_version_test' AND status='verified'`,
        [operationId,authz.user.id,authz.grantId||null]);
      if(!op?.receipt?.runId)throw Error('Evaluation unavailable');
      accessible(await scopeFor('ai_assistants:read'),op.args.assistantId);
      const request=await assistantRequester(db,op.args.assistantId);
      const reply=await request('/ai/assistants/tests/'+encodeURIComponent(op.args.testId)+'/runs/'+encodeURIComponent(op.receipt.runId));
      const run=reply.data??reply;
      if(run.run_id!==op.receipt.runId||run.test_id!==op.args.testId)throw Error('Evaluation unavailable');
      return {assistantId:op.args.assistantId,versionId:op.args.versionId,testId:run.test_id,runId:run.run_id,status:run.status,completedAt:run.completed_at||null};
    },
  };
  return tools;
}
