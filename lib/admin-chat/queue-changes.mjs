import {z} from 'zod';
import {digest} from '../ai-reporting/hash.mjs';
import {agentInScope,queueInScope,channelInScope} from '../authz/scope.mjs';
import {saveSlaPoliciesInTransaction,validateSlaPolicy} from '../acd/sla.mjs';
import {RELEASED_CHANNELS} from '../acd/channel-registry.mjs';
import {appendEvent} from '../acd/events.mjs';
import {randomUUID} from 'node:crypto';
const id=z.string().min(1).max(160);
const required=()=>Object.assign(Error('Queue or referenced resource unavailable'),{status:404});
const stale=()=>Object.assign(Error('Queue changed'),{status:409});
const base={family:'queues',objectId:(key,a)=>key.startsWith('queues:')?a.queueId:key==='skills:read'?a.skillId:key==='users:read'?a.agentId:undefined,permissions:['queues:read','queues:update'],target:a=>'queue/'+a.queueId,
  async authorize(db,a,scopes){if(scopes.some(s=>!queueInScope(s,a.queueId)))throw required();}};
async function readQueue(db,id){
  const {rows}=await db.query('SELECT id,name,routing_strategy,max_wait_time_secs,max_size,skill_requirements,sla_revision,sla_policies,updated_at::text AS revision FROM cc_queues WHERE id=$1',[id]);
  if(!rows[0])throw required();return rows[0];
}
function view(before,after,revision,impact){return {before,after,revision,impact,matches:digest(before)===digest(after)};}
export const queueChanges={
  propose_queue_creation:{
    ...base,creates:true,description:'Create an empty disabled queue to configure before activation.',permissions:['queues:read','queues:create'],highImpact:false,
    schema:z.strictObject({queueId:id,name:z.string().trim().min(1).max(120)}),
    async authorize(db,a,scopes){if(scopes.some(s=>s.restricted))throw required();},
    async snapshot(db,a){const row=(await db.query('SELECT id,name,enabled,active FROM cc_queues WHERE id=$1 OR name=$2 LIMIT 1',[a.queueId,a.name])).rows[0];
      return view(row||null,{id:a.queueId,name:a.name,enabled:false,active:false},null,{queueId:a.queueId});},
    async dispatch(db,a,s){if(s.before)throw stale();await db.query('INSERT INTO cc_queues(id,name,enabled,active) VALUES($1,$2,false,false)',[a.queueId,a.name]);},
  },
  propose_queue_routing:{
    ...base,description:'Review a queue routing strategy, queue size or maximum wait in seconds.',schema:z.strictObject({queueId:id,strategy:z.enum(['FIFO','Skill-based','Priority-based']).optional(),
      maxWaitSeconds:z.number().int().min(1).max(86400).optional(),maxSize:z.number().int().min(1).max(100000).optional()}),
    async snapshot(db,a){const q=await readQueue(db,a.queueId);if(!a.strategy&&!a.maxWaitSeconds&&!a.maxSize)throw Error('Choose a field to change');
      const before={strategy:q.routing_strategy,maxWaitSeconds:q.max_wait_time_secs,maxSize:q.max_size};
      return view(before,{strategy:a.strategy??before.strategy,maxWaitSeconds:a.maxWaitSeconds??before.maxWaitSeconds,maxSize:a.maxSize??before.maxSize},q.revision,{queueId:q.id});},
    async dispatch(db,a,s){const v=s.after;const saved=await db.query('UPDATE cc_queues SET routing_strategy=$3,max_wait_time_secs=$4,max_size=$5,updated_at=clock_timestamp() WHERE id=$1 AND updated_at=$2::timestamptz',[a.queueId,s.revision,v.strategy,v.maxWaitSeconds,v.maxSize]);if(!saved.rowCount)throw stale();},
  },
  propose_queue_skill:{
    ...base,permissions:[...base.permissions,'skills:read'],description:'Set the minimum proficiency for an active queue skill from 1 to 5, or clear the requirement with null.',schema:z.strictObject({queueId:id,skillId:id,level:z.number().int().min(1).max(5).nullable()}),
    async snapshot(db,a){const q=await readQueue(db,a.queueId);
      const skill=(await db.query('SELECT id,name FROM skills WHERE id=$1 AND (is_active OR $2::boolean)',[a.skillId,a.level===null])).rows[0];if(!skill)throw required();
      const after={...q.skill_requirements};if(a.level===null)delete after[skill.id];else after[skill.id]=a.level;
      return view(q.skill_requirements||{},after,q.revision,{queueId:q.id,skill:skill.name});},
    async dispatch(db,a,s){const r=await db.query('UPDATE cc_queues SET skill_requirements=$3,updated_at=clock_timestamp() WHERE id=$1 AND updated_at=$2::timestamptz',[a.queueId,s.revision,s.after]);if(!r.rowCount)throw stale();},
  },
  propose_queue_agent:{
    ...base,permissions:['queues:read','queues:agents.assign','users:read'],
    description:'Review activating or assigning one existing agent to a queue.',schema:z.strictObject({queueId:id,agentId:id,enabled:z.boolean()}),
    async authorize(db,a,scopes){if(!queueInScope(scopes[0],a.queueId)||!queueInScope(scopes[1],a.queueId)||!agentInScope(scopes[2],a.agentId))throw required();},
    async snapshot(db,a){const q=await readQueue(db,a.queueId);const user=(await db.query("SELECT id FROM users WHERE id=$1 AND active AND 'agent'=ANY(roles)",[a.agentId])).rows[0];if(!user)throw required();
      const r=(await db.query('SELECT enabled,updated_at::text AS version FROM cc_queue_user_assignments WHERE queue_id=$1 AND user_id=$2',[a.queueId,a.agentId])).rows[0];
      if(!r&&!a.enabled)throw required();
      return view(r?{enabled:r.enabled}:null,{enabled:a.enabled},r?.version||null,{queueId:q.id,agentId:user.id});},
    async dispatch(db,a,s,services,actor){
      const r=await db.query(`INSERT INTO cc_queue_user_assignments(id,queue_id,user_id,priority,enabled,activated_at,deactivated_at)
        SELECT $1,$2,$3,1,$4,CASE WHEN $4 THEN now() END,CASE WHEN NOT $4 THEN now() END WHERE $5::timestamptz IS NULL OR EXISTS(SELECT 1 FROM cc_queue_user_assignments WHERE queue_id=$2 AND user_id=$3)
        ON CONFLICT(queue_id,user_id) DO UPDATE SET enabled=excluded.enabled,updated_at=clock_timestamp(),
        activated_at=COALESCE(excluded.activated_at,cc_queue_user_assignments.activated_at),deactivated_at=excluded.deactivated_at WHERE cc_queue_user_assignments.updated_at=$5::timestamptz`,[randomUUID(),a.queueId,a.agentId,a.enabled,s.revision]);
      if(!r.rowCount)throw stale();await appendEvent(db,{agentId:a.agentId,type:'agent_queue_membership_changed',payload:{queue_ids:[a.queueId],activated:a.enabled},actor});
    },
  },
  propose_queue_sla:{
    ...base,permissions:['queues:read','sla:read','sla:update','system_settings:update'],description:'Set, disable or inherit a queue SLA for one channel.',
    schema:z.strictObject({queueId:id,channel:z.enum(RELEASED_CHANNELS),mode:z.enum(['inherit','override','disabled']),thresholdSeconds:z.number().int().positive().max(31*86400).optional(),targetPercentage:z.number().positive().max(100).optional(),warningPercentage:z.number().positive().lt(100).optional()}),
    async authorize(db,a,scopes){if(scopes.some(s=>!(s.clauses||[s]).some(c=>queueInScope(c,a.queueId)&&channelInScope(c,a.channel))))throw required();},
    async snapshot(db,a){const q=await readQueue(db,a.queueId);
      const after={mode:a.mode,...(a.mode==='override'?{policy:validateSlaPolicy({...a,enabled:true,clock:'24x7'},a.channel)}:{})};
      return view(q.sla_policies?.[a.channel]||{mode:'inherit'},after,q.sla_revision,{queueId:q.id,channel:a.channel});},
    async dispatch(db,a,s,services,actor){await saveSlaPoliciesInTransaction(db,{queueId:a.queueId,revision:Number(s.revision),policies:{[a.channel]:s.after},actor});},
  },
};
