import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { can, effectiveAccess, loadRoleDefinitions } from '../authz/effective.mjs';
import { resolveScope } from '../authz/scope.mjs';
import { scopeForObject, toolScope } from './tool-scope.mjs';
import { checkControl, linkedGrant } from './control-store.mjs';
import { incidentReports } from './incident-reports.mjs';
import { workflowAssistantApiKey } from '../ai/workflow-assistant-account.mjs';
import { voiceRequest } from './voice-changes.mjs';
import { digest } from '../ai-reporting/hash.mjs';

const identity = { assistantId:z.string().regex(/^[A-Za-z0-9_-]{1,160}$/), channel:z.enum(['phone_call','web_chat']) };
const readKeys = ['system_settings:read','reports:read','reports:ai','screen:supervisor.ai-reporting','interactions_history:read','ai_assistants:read','ai_insights:read'];
const writeKeys = [...readKeys,'system_settings:update'];
const delegatedScopes = ['cc.config.read','cc.diagnostics.read','cc.reports.read'];
const denied = () => Object.assign(Error('Reconciliation permission required'),{status:403});
function requirePopulation(key,scope,id) {
  if ((key==='ai_assistants:read' ? scopeForObject(scope,id) : scope).restricted) throw denied();
}
const configFields = 'assistant_id AS "assistantId",channel,enabled,days,revision,actor';
const params = a => [a.assistantId,a.channel];

export const reconciliationChange = {
  family:'reporting',localTransaction:true,highImpact:true,usesRawScope:true,permissions:writeKeys,
  delegatedScopes,requiredFamilies:['assistants','diagnostics'],
  schema:z.strictObject({...identity,enabled:z.boolean(),days:z.int().min(1).max(31)}),
  target:a=>'handoff-reconciliation/'+a.assistantId+'/'+a.channel,
  description:'Review enabling, changing or stopping daily UTC handoff reconciliation. Rechecks the last 1–31 complete days on the approving account and grant. Replacing the setting resets its saved aggregates.',
  authorize(_db,args,scopes,{keys}) { scopes.forEach((s,i)=>requirePopulation(keys[i],s,args.assistantId)); },
  async lock(db,a) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[this.target(a)]);
  },
  async snapshot(db,a) {
    const {rows:[current]}=await db.query('SELECT '+configFields+' FROM cc_mcp_handoff_schedules WHERE assistant_id=$1 AND channel=$2',params(a));
    const before=current || null;
    return {before,after:{assistantId:a.assistantId,channel:a.channel,enabled:a.enabled,days:a.days},
      revision:before?.revision ?? null, impact:{dailyProviderReads:a.enabled,backfillCompleteUtcDays:a.days,replacesPreviousSnapshots:!!before}};
  },
  async apply(db,a,_snapshot,actor,grantId) {
    // Deleting the prior revision clears its snapshots in the same transaction.
    await db.query('DELETE FROM cc_mcp_handoff_schedules WHERE assistant_id=$1 AND channel=$2',params(a));
    const revision=randomUUID();
    await db.query('INSERT INTO cc_mcp_handoff_schedules(assistant_id,channel,enabled,days,revision,actor,grant_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [...params(a),a.enabled,a.days,revision,actor.id,grantId]);
    const {rows:[row]}=await db.query('SELECT enabled,days,actor FROM cc_mcp_handoff_schedules WHERE revision=$1',[revision]);
    if (row?.enabled!==a.enabled || row?.days!==a.days || row.actor!==actor.id) throw Error('Reconciliation read-back failed');
    return {receipt:{id:revision,verified:true}};
  },
};

export function reconciliationReads(authz,scopeFor,db) {
  if (!readKeys.every(key=>authz.can(key))) return {};
  return {get_assistant_handoff_reconciliation:{
    family:'reporting',requiredFamilies:['assistants','diagnostics'],description:'Read the approved daily handoff schedule, UTC coverage watermark, measurement times and retained aggregate results for one assistant/channel. Pending or failed days have no invented totals.',
    schema:z.strictObject(identity),
    async run(a) {
      for (const key of readKeys) requirePopulation(key,await scopeFor(key),a.assistantId);
      const {rows:[row]}=await db.query(`SELECT ${configFields},account_hash,next_day::text AS "nextDay",last_completed_at AS "lastCompletedAt",last_error AS "lastError",
        (SELECT coalesce(jsonb_agg(jsonb_build_object('day',d.day,'measuredAt',d.measured_at,'summary',d.summary) ORDER BY d.day),'[]')
        FROM cc_mcp_handoff_daily d WHERE d.revision=s.revision) AS days_reported FROM cc_mcp_handoff_schedules s
        WHERE assistant_id=$1 AND channel=$2`,params(a));
      if (!row) return {configured:false,days_reported:[]};
      const {account_hash,...result}=row;
      if (account_hash) {
        const key=await workflowAssistantApiKey(a.assistantId,{db});
        if (!key || digest(key)!==account_hash) throw denied();
      }
      return {configured:true,...result};
    },
  }};
}

async function workerAccess(db,row) {
  const {rows:[user]}=await db.query('SELECT id,username,roles,agent_groups FROM users WHERE id=$1 AND active IS TRUE',[row.actor]);
  if (!user) throw denied();
  const access=await effectiveAccess(user,await loadRoleDefinitions(db,{force:true}));
  const authz={workspace:'admin',user,can:key=>can(access,key)};
  for (const key of ['screen:admin.administration-chat','administration_chat:use',...writeKeys]) if (!authz.can(key)) throw denied();
  const scopeFor=async key=>toolScope(await resolveScope(db,user,access,key),access,key,db,user);
  for (const key of writeKeys) requirePopulation(key,await scopeFor(key),row.assistant_id);
  for (const scope of [...delegatedScopes,'cc.config.propose']) if (!await linkedGrant(db,row.grant_id,row.actor,[scope])) throw denied();
  for (const family of ['reporting','assistants','diagnostics']) await checkControl(db,row.grant_id?'external':'internal',family);
  return {authz,scopeFor};
}

async function confirmProviderAssistant(read,id) {
  try {
    const assistant=await read('/ai/assistants/'+encodeURIComponent(id));
    if ((assistant.data || assistant).id!==id) throw denied();
  } catch(error) {
    if (error.status!==404) throw error;
    // Retired assistants can still have retained, account-bound conversations.
    const query=new URLSearchParams({'metadata->assistant_id':'eq.'+id,'page[size]':'1','page[number]':'1'});
    const {data}=await read('/ai/conversations?'+query);
    if (!Array.isArray(data) || data.length!==1 || data[0].metadata?.assistant_id!==id)
      throw Object.assign(Error('Assistant unavailable'),{status:404});
  }
}

export async function reconcileHandoffDay(pool) {
  const client=await pool.connect();
  let locked,revision,inTransaction=false;
  try {
    // A session lock avoids holding a transaction over provider I/O. A crashed worker releases it.
    locked=(await client.query("SELECT pg_try_advisory_lock(209103,52) AS acquired")).rows[0].acquired;
    if (!locked) return false;
    const {rows:[row]}=await client.query(`SELECT *,coalesce(cycle_end,(now() AT TIME ZONE 'UTC')::date)::text AS finish,
      coalesce(next_day,(now() AT TIME ZONE 'UTC')::date-days)::text AS day
      FROM cc_mcp_handoff_schedules WHERE enabled AND next_at<=now() ORDER BY next_at,revision LIMIT 1`);
    if (!row) return false;
    revision=row.revision;
    await client.query('UPDATE cc_mcp_handoff_schedules SET cycle_end=$2,next_day=$3 WHERE revision=$1 AND cycle_end IS NULL',[revision,row.finish,row.day]);
    const {authz,scopeFor}=await workerAccess(client,row);
    const key=await workflowAssistantApiKey(row.assistant_id,{db:client});
    if (!key || (row.account_hash && row.account_hash!==digest(key))) throw denied();
    const read=(path,options={})=>voiceRequest(path,{...options,apiKey:key});
    await confirmProviderAssistant(read,row.assistant_id);
    const from=row.day+'T00:00:00.000Z',to=new Date(Date.parse(from)+86400000).toISOString();
    const report=await incidentReports(authz,scopeFor,client,{voice:read}).summarize_assistant_handoffs.run(
      {assistantId:row.assistant_id,channel:row.channel,from,to},{signal:AbortSignal.timeout(180000)});
    await workerAccess(client,row);
    if (await workflowAssistantApiKey(row.assistant_id,{db:client})!==key) throw denied();
    await client.query('BEGIN');
    inTransaction=true;
    const current=await client.query('SELECT 1 FROM cc_mcp_handoff_schedules WHERE revision=$1 AND enabled FOR UPDATE',[revision]);
    if (current.rowCount) {
      await client.query(`INSERT INTO cc_mcp_handoff_daily(revision,day,summary) VALUES($1,$2,$3)
        ON CONFLICT(revision,day) DO UPDATE SET summary=excluded.summary,measured_at=now()`,[revision,row.day,report]);
      await client.query(`UPDATE cc_mcp_handoff_schedules SET account_hash=$4,last_error=NULL,
        last_completed_at=CASE WHEN $2::date+1=$3::date THEN now() ELSE last_completed_at END,
        next_at=CASE WHEN $2::date+1=$3::date THEN ($3::date+1)::timestamp AT TIME ZONE 'UTC' ELSE now() END,
        next_day=CASE WHEN $2::date+1<$3::date THEN $2::date+1 END,cycle_end=CASE WHEN $2::date+1<$3::date THEN $3::date END
        WHERE revision=$1`,[revision,row.day,row.finish,digest(key)]);
      await client.query('DELETE FROM cc_mcp_handoff_daily WHERE revision=$1 AND day<$2::date-$3::int',[revision,row.finish,row.days]);
    }
    await client.query('COMMIT');
    inTransaction=false;
    return true;
  } catch(error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (!revision) throw error;
    // Keep the checkpoint in place on failure. Never store provider text or credentials.
    await client.query("UPDATE cc_mcp_handoff_schedules SET last_error=$2,next_at=now()+interval '1 hour' WHERE revision=$1",
      [revision,error.status===403?'access_unavailable':error.status===404?'assistant_unavailable':error.status===429?'rate_limited':'source_unavailable']);
    return false;
  } finally {
    try { if (locked) await client.query('SELECT pg_advisory_unlock(209103,52)'); } finally { client.release(); }
  }
}

export function startHandoffReconciliationWorker(db,onError) {
  let active=false;
  async function tick() {
    if (active) return;
    active=true;
    try {await reconcileHandoffDay(db);} catch(error) {onError(error);} finally {active=false;}
  }
  const timer=setInterval(tick,60000);
  timer.unref();
  void tick();
  return ()=>clearInterval(timer);
}
