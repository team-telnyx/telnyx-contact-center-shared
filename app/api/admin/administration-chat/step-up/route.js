import {z} from 'zod';
import {NextResponse} from 'next/server';
import {adminBrowser,body,json} from '@/lib/admin-chat/browser-api';
import {verifyUserPassword} from '@/lib/auth';
import {inspectOperation} from '@/lib/admin-chat/operations.mjs';
import {factorStatus,useLocalFactor,verifyLocalFactor} from '@/lib/admin-chat/local-mfa.mjs';
import {startStepUp,finishStepUp} from '@/lib/admin-chat/step-up.mjs';
const cookie='cc_mcp_stepup';
const options={httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',path:'/api/admin/administration-chat/step-up',maxAge:300};
export const POST=adminBrowser(async(request,_ctx,authz,db)=>{
  const input=await body(request,z.union([
    z.strictObject({id:z.uuid()}),
    z.strictObject({id:z.uuid(),digest:z.string().length(64),action:z.literal('enroll'),password:z.string().min(1).max(256)}),
    z.strictObject({id:z.uuid(),digest:z.string().length(64),action:z.literal('verify'),code:z.string().regex(/^[0-9]{6}$/)}),
  ]));
  const {id}=input;
  const operation=await inspectOperation(db,authz.user.id,id);
  if(operation.status!=='pending')return json({error:'Operation unavailable'},409);
  if(!operation.mfaRequired)return json({verified:true});
  if(useLocalFactor()){
    if(!input.action)return json(await factorStatus(db,authz.user.id));
    const {rows:[account]}=await db.query('SELECT id,hash,salt,iterations FROM users WHERE id=$1 AND active IS TRUE',[authz.user.id]);
    if(!account)return json({},403);
    return json(await verifyLocalFactor(db,account,id,input.digest,input,verifyUserPassword));
  }
  const result=await startStepUp(db,authz.user.id,id);
  const response=NextResponse.json({url:result.url},{headers:{'Cache-Control':'no-store'}});
  response.cookies.set(cookie,result.state,options);
  return response;
});
export const GET=adminBrowser(async(request,_ctx,authz,db)=>{
  const params=new URL(request.url).searchParams,state=params.get('state'),code=params.get('code');
  if(!state||!code||request.cookies.get(cookie)?.value!==state)return json({},403);
  const response=NextResponse.redirect(await finishStepUp(db,authz.user.id,state,code));
  response.cookies.set(cookie,'',{...options,maxAge:0});response.headers.set('Cache-Control','no-store');return response;
});
