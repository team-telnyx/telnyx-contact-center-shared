import {randomUUID} from 'node:crypto';
import {digest} from '../ai-reporting/hash.mjs';
import {checkControl,linkedGrant} from './control-store.mjs';
import {scopeForObject,toolScope} from './tool-scope.mjs';
import {changes,conflict,previewOf,unavailable} from './change-adapters.mjs';
import {can,effectiveAccess,loadRoleDefinitions,publishAuthzChanged} from '../authz/effective.mjs';
import {resolveScope} from '../authz/scope.mjs';
import {writeAudit} from '../authz/roles-store.mjs';

const proposalScopes=['cc.config.propose','cc.admin.propose'];
const forbidden=()=>Object.assign(Error('Permission required'),{status:403});
async function authorize(db,row,{write=true}={}) {
  const change=changes[row.tool];
  if(!change)throw unavailable();
  const user=(await db.query('SELECT id,username,roles,agent_groups FROM users WHERE id=$1 AND active IS TRUE',[row.actor])).rows[0];
  if(!user)throw forbidden();
  const access=await effectiveAccess(user,await loadRoleDefinitions(db,{force:true}));
  const reviewedKeys = row.preview ? change.reviewPermissions?.(row.preview) : [];
  const keys=[...new Set([...change.permissions,...(change.extraPermissions?.(row.args)||[]),...(reviewedKeys||[])])];
  const permissions=['screen:admin.administration-chat','administration_chat:use',...keys];
  if(!permissions.every(p=>can(access,p)))throw forbidden();
  if(write){
    for (const scope of change.delegatedScopes || []) if (!await linkedGrant(db,row.grant_id,row.actor,[scope])) throw forbidden();
    for (const family of change.requiredFamilies || []) await checkControl(db,row.grant_id?'external':'internal',family);
    await checkControl(db,row.grant_id?'external':'internal',change.family,true);
    const proposals=change.localTransaction || change.provider ? ['cc.config.propose'] : proposalScopes;
    if(!await linkedGrant(db,row.grant_id,row.actor,proposals))throw forbidden();
    if(change.provider && row.grant_id && (
      !await linkedGrant(db,row.grant_id,row.actor,['cc.config.read','cc.admin.read']) ||
      !await linkedGrant(db,row.grant_id,row.actor,['cc.provider.manage'])
    ))throw forbidden();
  }
  const scopes = await Promise.all(keys.map(async key => {
    const anchors = await resolveScope(db,user,access,key);
    const scope = await toolScope(anchors,access,key,db,user);
    if(change.usesRawScope || (change.localTransaction && key==='queues:agents.assign'))return scope;
    return scopeForObject(scope,change.objectId?.(key,row.args));
  }));
  await change.authorize(db,row.args,scopes,{user,access,keys,write,preview:row.preview});
  if(row.preview && change.authorizePreview)await change.authorizePreview(row.preview,Object.fromEntries(keys.map((key,i)=>[key,scopes[i]])));
  return change;
}
function requiresMfa(row) {
  const change = changes[row.tool];
  const required = change.requiresStepUp ? change.requiresStepUp(row.args, row.grant_id) : change.highImpact !== false;
  return required && !(row.mfa_at && Date.now() - new Date(row.mfa_at).getTime() < 300000);
}
const publicRow=r=>({id:r.id,operationId:r.id,tool:r.tool,target:r.target,status:r.status==='pending'&&new Date(r.expires_at)<=new Date()?'expired':r.status,
  step:r.step,receipt:r.receipt||null,preview:{before:r.preview.before,after:r.preview.after,impact:r.preview.impact},digest:r.digest,expiresAt:r.expires_at,updatedAt:r.updated_at,
  mfaRequired:requiresMfa(r)});
async function owned(db,actor,id,lock=false){
  const row=(await db.query('SELECT * FROM cc_mcp_operations WHERE id=$1 AND actor=$2'+(lock?' FOR UPDATE':''),[id,actor])).rows[0];
  if(!row)throw unavailable();return row;
}
export async function inspectOperation(db,actor,id,grantId) {
  const row=await owned(db,actor,id);
  if (grantId && row.grant_id !== grantId) throw unavailable();
  await authorize(db,row,{write:false});
  const steps = (await db.query('SELECT status,step,recorded_at FROM cc_mcp_operation_steps WHERE operation=$1 ORDER BY id',[id])).rows;
  return {...publicRow(row),steps};
}
export async function prepareOperation(db,actor,tool,input,grantId=null,services) {
  const {requestId=randomUUID(),...rawArgs}=input;
  const change=changes[tool];
  if(!change)throw unavailable();
  const args=change.schema.parse(rawArgs);
  const row={tool,args,actor,grant_id:grantId};
  const old=(await db.query('SELECT * FROM cc_mcp_operations WHERE actor=$1 AND request_id=$2',[actor,requestId])).rows[0];
  if(old){
    await authorize(db,old,{write:false});
    if(old.tool!==tool||old.grant_id!==grantId||digest(old.args)!==digest(args))throw conflict();
    return publicRow(old);
  }
  await authorize(db,row);
  const snapshot=await change.snapshot(db,args,services);
  if(change.creates && snapshot.before)throw conflict();
  const preview=previewOf(snapshot);
  // Provider reads may take several requests and reveal additional affected objects.
  if(change.provider)await authorize(db,{...row,preview});
  const {rows}=await db.query(`INSERT INTO cc_mcp_operations(id,actor,grant_id,request_id,tool,target,args,preview,digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(actor,request_id) DO UPDATE SET request_id=excluded.request_id
    WHERE cc_mcp_operations.tool=excluded.tool AND cc_mcp_operations.args=excluded.args
    AND cc_mcp_operations.grant_id IS NOT DISTINCT FROM excluded.grant_id RETURNING *`,
    [randomUUID(),actor,grantId,requestId,tool,change.target(args),args,preview,digest([tool,args,preview])]);
  if(!rows.length)throw conflict();return publicRow(rows[0]);
}
export async function decideOperation(db,actor,id,hash,decision) {
  if(!['approve','decline','reconcile'].includes(decision))throw Object.assign(Error('Invalid review decision'),{status:422});
  const tx=await db.connect();
  try{
    await tx.query('BEGIN');
    const row=await owned(tx,actor,id,true);
    await authorize(tx,row,{write:decision!=='decline'});
    if(hash!==row.digest)throw conflict();
    let next;
    if(decision==='reconcile'&&row.status==='needs_reconciliation')next='verifying';
    if(row.status==='pending'){
      if(decision==='reconcile'||new Date(row.expires_at)<=new Date())throw conflict();
      if(decision==='approve'&&requiresMfa(row))throw Object.assign(Error('Recent multifactor authentication required'),{status:428});
      next=decision==='decline'?'declined':'queued';
    }
    if(next){
      const saved=await tx.query('UPDATE cc_mcp_operations SET status=$2,updated_at=now(),available_at=now(),attempts=0 WHERE id=$1 RETURNING *',[id,next]);
      await writeAudit(tx,{actorId:actor,action:'mcp.operation.'+decision,targetType:'mcp_operation',targetId:id,after:{tool:row.tool,digest:hash}});
      Object.assign(row,saved.rows[0]);
    }
    await tx.query('COMMIT');return publicRow(row);
  }catch(e){await tx.query('ROLLBACK');if(e.code==='23505')throw conflict();throw e;}finally{tx.release();}
}

async function executeLocalChange(client,row,change,services) {
  let result;
  await client.query('BEGIN');
  try {
    await change.lock(client,row.args);
    const {rows:[actor]}=await client.query('SELECT roles FROM users WHERE id=$1 FOR SHARE',[row.actor]);
    if(!actor)throw forbidden();
    const roleKeys=[...(actor.roles||[]),...(row.args.roles||[])];
    if(row.tool==='propose_user_creation')roleKeys.push('agent');
    await client.query('SELECT id FROM cc_roles WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE',[roleKeys]);
    await authorize(client,row);
    const current=await change.snapshot(client,row.args,services);
    if(digest(previewOf(current))!==digest(row.preview))throw conflict();
    result=await change.apply(client,row.args,current,{id:row.actor},row.grant_id);
    if(result.invite)result.receipt.invitationDelivery='pending';
    await client.query("UPDATE cc_mcp_operations SET receipt=$2,status='verified',step='readback_verified',dispatched_at=now(),updated_at=now() WHERE id=$1",[row.id,result.receipt]);
    await writeAudit(client,{actorId:row.actor,action:'mcp.operation.verified',targetType:'mcp_operation',targetId:row.id,after:{tool:row.tool,digest:row.digest,...(result.receipt.userId?{userId:result.receipt.userId}:{targetId:result.receipt.id})}});
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK');
    if(error.code==='23505')throw conflict();
    throw error;
  }
  const changedUserIds=result.changedUserIds || (result.receipt.userId ? [result.receipt.userId] : []);
  if(changedUserIds.length || result.changedRoleIds?.length)await publishAuthzChanged({userIds:changedUserIds,roleKeys:result.changedRoleIds || [],reason:row.tool});
  if(result.invite){
    const {username,firstName,lastName,token}=result.invite;
    try {
      const {resolveMobileAppBaseUrl}=await import('../mobile-app-setup.mjs');
      const send=services?.sendInvite || (await import('../email-notifications.js')).sendUserInviteEmail;
      const delivery=await send({username,first_name:firstName,last_name:lastName},resolveMobileAppBaseUrl(process.env)+'/set-password/'+token);
      result.receipt.invitationDelivery=delivery?.success?'submitted':'failed';
    } catch { result.receipt.invitationDelivery='failed'; }
    await client.query('UPDATE cc_mcp_operations SET receipt=$2 WHERE id=$1',[row.id,result.receipt]);
  }
}

export async function runOperation(db,id,services){
  const client=await db.connect();
  const set=(status,step,delay=0)=>client.query("UPDATE cc_mcp_operations SET status=$2,step=$3,updated_at=now(),available_at=now()+$4*interval '1 second' WHERE id=$1 AND status IN ('queued','verifying')",[id,status,step,delay]);
  try{
    // A session lock serializes executors across replicas without holding a transaction over provider I/O.
    const locked=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok',[id]);
    if(!locked.rows[0].ok)return;
    const row=(await client.query("SELECT * FROM cc_mcp_operations WHERE id=$1 AND status IN ('queued','verifying') AND available_at<=now()",[id])).rows[0];
    if(!row)return;
    const change=changes[row.tool];
    const recovering=Boolean(row.dispatched_at);
    let dispatched=recovering;
    try{
      if(change.localTransaction){
        await executeLocalChange(client,row,change,services);
        return;
      }
      await authorize(client,row,{write:!recovering});
      let current=await change.snapshot(client,row.args,services,row);
      if(!recovering){
        if(digest(previewOf(current))!==digest(row.preview))return await set('conflict','preview_changed');
        await authorize(client,row);
        await client.query("UPDATE cc_mcp_operations SET dispatched_at=now(),status='verifying',step='dispatch_recorded' WHERE id=$1",[id]);
        dispatched=true;
        if(!current.matches){
          if(!change.provider)await client.query('BEGIN');
          try{const receipt=await change.dispatch(client,row.args,current,services,row.actor);
            if(receipt){row.receipt=receipt;await client.query('UPDATE cc_mcp_operations SET receipt=$2 WHERE id=$1',[id,receipt]);}
            if(!change.provider)await client.query('COMMIT');}
          catch(error){if(!change.provider)await client.query('ROLLBACK');throw error;}
        }
        current=await change.snapshot(client,row.args,services,row);
      }
      if((change.requiresReceipt&&!row.receipt)||!current.matches||digest(current.after)!==digest(row.preview.after)||digest(current.impact)!==digest(row.preview.impact)){
        if(row.attempts<3){await client.query('UPDATE cc_mcp_operations SET attempts=attempts+1 WHERE id=$1',[id]);return await set('verifying','awaiting_readback',10);}
        return await set('needs_reconciliation','readback_differs');
      }
      await client.query('BEGIN');
      try{
        if(change.reconcile) {
          if((current.localVersion??null)!==(row.preview.localVersion??null))throw conflict();
          await authorize(client,row);
          await change.reconcile(client,row.args,current,row.actor,row.receipt);
        }
        await set('verified','readback_verified');
        await writeAudit(client,{actorId:row.actor,action:'mcp.operation.verified',targetType:'mcp_operation',targetId:id,after:{tool:row.tool,digest:row.digest}});
        await client.query('COMMIT');
      }catch(e){await client.query('ROLLBACK');throw e;}
    }catch(error){
      if(dispatched && (!error.status || error.status>=500 || [408,429].includes(error.status)) && row.attempts<3){
        await client.query('UPDATE cc_mcp_operations SET attempts=attempts+1 WHERE id=$1',[id]);await set('verifying','provider_readback_pending',10);
      }else await set(dispatched?'needs_reconciliation':error.status===409?'conflict':'failed',dispatched?'check_provider_state':'precondition_failed');
    }
  }finally{try{await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[id]);}finally{client.release();}}
}
export function startAdminOperationWorker(db,onError){
  let active=false, nextCleanup=0;
  async function tick(){
    if(active)return;active=true;
    try{
      const {rows}=await db.query("SELECT id FROM cc_mcp_operations WHERE status IN ('queued','verifying') AND available_at<=now() ORDER BY available_at LIMIT 8");
      for(const row of rows)await runOperation(db,row.id);
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 3600000;
        await db.query('DELETE FROM cc_mcp_oidc WHERE expires_at < now()');
        await db.query("DELETE FROM cc_mcp_authenticators WHERE NOT enrolled AND setup_expires < now()-interval '1 day'");
      }
    }catch(e){onError(e);}finally{active=false;}
  }
  const timer=setInterval(tick,5000);timer.unref();void tick();return ()=>clearInterval(timer);
}
