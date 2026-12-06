import {z} from 'zod';
import {withPermission} from '@/lib/authz/guard';
import {getPostgresPool} from '@/lib/postgres.mjs';
import {canOpenCopilot,copilotScreens} from '@/lib/admin-chat/workspaces.mjs';
import {body,json} from '@/lib/admin-chat/browser-api';
import {controlRules,changeControl,revokeGrant,surfaces,families} from '@/lib/admin-chat/control-store.mjs';
const route=withPermission(copilotScreens,async(request,_ctx,authz)=>{
  const db=getPostgresPool(),workspace=new URL(request.url).searchParams.get('workspace')||'admin';
  if(!canOpenCopilot(authz.can,workspace))return json({},403);
  if(request.method!=='GET'&&request.headers.get('origin')!==new URL(process.env.APP_BASE_URL||process.env.NEXTAUTH_URL).origin)return json({},403);
  const actor=String(authz.user.id),operator=workspace==='admin'&&authz.can('administration_chat:configure');
  if(request.method==='DELETE'){
    const {id}=await body(request,z.strictObject({id:z.uuid()}));
    return json({revoked:await revokeGrant(db,id,actor)});
  }
  if(request.method==='PUT'){
    if(!operator)return json({},403);
    const input=await body(request,z.strictObject({surface:z.enum(surfaces),family:z.enum(['*',...families]),reads:z.boolean(),writes:z.boolean()}));
    await changeControl(db,actor,input.surface,input.family,input.reads,input.writes);
    return json({saved:true});
  }
  const grants=(await db.query('SELECT id,client_id,scopes,last_used,revoked_at FROM cc_mcp_client_grants WHERE user_id=$1 ORDER BY last_used DESC LIMIT 100',[actor])).rows;
  const operations=workspace!=='admin'?[]:(await db.query('SELECT id,tool,status,step,updated_at,actor=$1 AS owned FROM cc_mcp_operations WHERE actor=$1 OR $2 ORDER BY updated_at DESC LIMIT 100',[actor,operator])).rows;
  const controls=operator?Object.fromEntries(await Promise.all(surfaces.map(async s=>[s,await controlRules(db,s)]))):null;
  return json({grants,operations,controls,families});
},{webSessionOnly:true});
export {route as GET,route as PUT,route as DELETE};
