import {randomUUID} from 'node:crypto';
import {writeAudit} from '../authz/roles-store.mjs';

export const surfaces = ['internal','external'];
export const families = ['diagnostics','users','queues','teams','skills','statuses','schedules','wrapup','sms','email','voice','assistants','reporting','operations','images','personal','monitoring','guides','web','widgets','workflows','processes','whatsapp'];
export const toolFamily = name => ({
  configuration_guide:'guides',web_search:'web',list_email_mailboxes:'email',list_voice_applications:'voice',
  list_messaging_profiles:'sms',list_ai_assistants:'assistants',list_wrapup_codes:'wrapup',
  list_reporting_queues:'reporting',generate_queue_report:'reporting',list_queues:'queues',
  propose_queue_description:'queues',get_queue:'queues',list_teams:'teams',list_skills:'skills',list_schedules:'schedules',
}[name] || name.split('_')[0]);

export async function controlRules(db,surface) {
  return (await db.query('SELECT family,reads,writes FROM cc_mcp_controls WHERE surface=$1',[surface])).rows;
}
export function allowsTool(rules, family, mutation = false) {
  return rules.filter(row=>row.family==='*'||row.family===family).every(r=>mutation ? r.writes && r.reads : r.reads);
}
export async function checkControl(db,surface,family,mutation=false) {
  if(!allowsTool(await controlRules(db,surface),family,mutation))throw Object.assign(Error('MCP capability disabled'),{status:403});
}
export async function changeControl(db,userId,surface,family,reads,writes) {
  const tx=await db.connect();
  try {
    await tx.query('BEGIN');
    await tx.query(`INSERT INTO cc_mcp_controls(surface,family,reads,writes) VALUES($1,$2,$3,$4)
      ON CONFLICT(surface,family) DO UPDATE SET reads=excluded.reads,writes=excluded.writes`,[surface,family,reads,writes]);
    await writeAudit(tx,{actorId:userId,action:'mcp.control.update',targetType:'mcp_control',targetId:surface+'/'+family,after:{reads,writes}});
    await tx.query('COMMIT');
  }catch(error){await tx.query('ROLLBACK');throw error;}finally{tx.release();}
}

export async function trackGrant(db,grant,userId) {
  if (grant.native) {
    if (typeof grant.nativeGrant !== 'string') return null;
    const { rows } = await db.query(`UPDATE cc_mcp_client_grants SET last_used=now()
      WHERE issuer=$1 AND subject=$2 AND client_id=$3 AND user_id=$4 AND native_grant=$5 AND revoked_at IS NULL
      AND scopes @> $6::text[] RETURNING id`,[grant.issuer,grant.subject,grant.clientId,userId,grant.nativeGrant,[...grant.scopes].filter(s=>s.startsWith('cc.'))]);
    return rows[0]?.id;
  }
  const {rows}=await db.query(`INSERT INTO cc_mcp_client_grants(id,issuer,subject,client_id,user_id,scopes)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(issuer,subject,client_id,user_id) WHERE native_grant IS NULL DO UPDATE SET
    last_used=now(),scopes=excluded.scopes WHERE cc_mcp_client_grants.revoked_at IS NULL
    RETURNING id`,[randomUUID(),grant.issuer,grant.subject,grant.clientId,userId,[...grant.scopes]]);
  return rows[0]?.id;
}

export async function linkedGrant(db,id,userId,scope) {
  if(!id)return true;
  return Boolean((await db.query(`SELECT 1 FROM cc_mcp_client_grants g JOIN cc_mcp_subjects b
    ON (b.issuer,b.subject,b.user_id)=(g.issuer,g.subject,g.user_id)
    WHERE g.id=$1 AND g.user_id=$2 AND g.revoked_at IS NULL AND (g.scopes && $3::text[])`,[id,userId,scope])).rowCount);
}
export async function revokeGrant(db,id,userId) {
  const result=await db.query(`WITH revoked AS (
    UPDATE cc_mcp_client_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,native_grant
  ), erased AS (
    DELETE FROM cc_mcp_oidc o USING revoked r WHERE o.data->>'grantId'=r.native_grant OR (o.model='Grant' AND o.id=r.native_grant)
  ) SELECT id FROM revoked`,[id,userId]);
  return result.rowCount>0;
}

export async function beginMcpRequest(db,actor,client) {
  const tx=await db.connect(),id=randomUUID();
  try{
    await tx.query('BEGIN');
    // Matching lock order on every replica prevents overlapping requests evading either limit.
    for(const key of ['mcp-limit-client/'+client,'mcp-limit-user/'+actor])await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);
    await tx.query("DELETE FROM cc_mcp_requests WHERE created_at<now()-interval '2 minutes'");
    const {rows:[usage]}=await tx.query(`SELECT count(*) FILTER(WHERE actor=$1)::int AS actor_total,
      count(*) FILTER(WHERE client=$2)::int AS client_total,count(*) FILTER(WHERE actor=$1 AND NOT finished)::int AS concurrent
      FROM cc_mcp_requests WHERE (actor=$1 OR client=$2) AND created_at>=now()-interval '1 minute'`,[actor,client]);
    if(usage.actor_total>=120||usage.client_total>=600||usage.concurrent>=8){await tx.query('ROLLBACK');return null;}
    await tx.query('INSERT INTO cc_mcp_requests(id,actor,client) VALUES($1,$2,$3)',[id,actor,client]);await tx.query('COMMIT');return id;
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
}
