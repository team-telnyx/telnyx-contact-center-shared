import {randomBytes,createHash} from 'node:crypto';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {mcpResourceConfig} from './oauth-resource.mjs';
import {inspectOperation} from './operations.mjs';
const random=()=>randomBytes(32).toString('base64url');
const rejected=()=>Object.assign(Error('Multifactor authentication could not be verified'),{status:403});
async function settings(){
  const resource=mcpResourceConfig(),client=process.env.MCP_STEPUP_CLIENT_ID;
  if(resource?.native){
    const issuer=process.env.MCP_STEPUP_ISSUER,jwks=process.env.MCP_STEPUP_JWKS_URL;
    if(!issuer||!jwks)throw Object.assign(Error('Configure an MFA identity provider for this installation'),{status:503});
    if(new URL(issuer).protocol!=='https:'||new URL(jwks).protocol!=='https:')throw rejected();
    Object.assign(resource,{issuer,jwks:new URL(jwks)});
  }
  if(!resource||!client)throw Object.assign(Error('Configure the installation OIDC client for multifactor approval'),{status:503});
  const response=await fetch(resource.issuer.replace(/\/$/,'')+'/.well-known/openid-configuration',{redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw rejected();
  const data=await response.json();
  if(data.issuer!==resource.issuer)throw rejected();
  for(const endpoint of [data.authorization_endpoint,data.token_endpoint]){
    const url=new URL(endpoint);
    if(url.protocol!=='https:'&&!(process.env.NODE_ENV!=='production'&&url.origin===new URL(resource.issuer).origin))throw rejected();
  }
  return {...resource,client,authorization:data.authorization_endpoint,token:data.token_endpoint,callback:resource.origin+'/api/admin/administration-chat/step-up'};
}
export async function startStepUp(db,actor,operation){
  if((await inspectOperation(db,actor,operation)).status!=='pending')throw rejected();
  const cfg=await settings(),state=random(),verifier=random(),nonce=random();
  await db.query('DELETE FROM cc_mcp_stepup WHERE expires_at<now()');
  await db.query('INSERT INTO cc_mcp_stepup(state,actor,operation,verifier,nonce) VALUES($1,$2,$3,$4,$5)',[state,actor,operation,verifier,nonce]);
  const url=new URL(cfg.authorization);
  url.search=new URLSearchParams({response_type:'code',client_id:cfg.client,redirect_uri:cfg.callback,scope:'openid',state,nonce,prompt:'login',max_age:'0',
    ...(process.env.MCP_STEPUP_ACR?{acr_values:process.env.MCP_STEPUP_ACR}:{}),code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  return {url:url.href,state};
}
export function freshMfa(payload,nonce,client,time=Math.floor(Date.now()/1000)){
  const trustedAcr=process.env.MCP_STEPUP_ACR;
  return payload.nonce===nonce&&(!Array.isArray(payload.aud)||payload.aud.length<2||payload.azp===client)
    &&(!payload.azp||payload.azp===client)&&Number.isInteger(payload.auth_time)&&payload.auth_time<=time+5&&time-payload.auth_time<=300
    &&((Array.isArray(payload.amr)&&payload.amr.includes('mfa'))||Boolean(trustedAcr&&payload.acr===trustedAcr));
}
export async function finishStepUp(db,actor,state,code){
  const stored=(await db.query('DELETE FROM cc_mcp_stepup WHERE state=$1 AND actor=$2 AND expires_at>now() RETURNING *',[state,actor])).rows[0];
  if(!stored)throw rejected();
  const cfg=await settings(),secret=process.env.MCP_STEPUP_CLIENT_SECRET;
  const response=await fetch(cfg.token,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/x-www-form-urlencoded',
    ...(secret?{Authorization:'Basic '+Buffer.from(encodeURIComponent(cfg.client)+':'+encodeURIComponent(secret)).toString('base64')}:{})},
    body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:stored.verifier,client_id:cfg.client,redirect_uri:cfg.callback})});
  if(!response.ok)throw rejected();
  const {id_token}=await response.json();
  const {payload}=await jwtVerify(id_token,createRemoteJWKSet(cfg.jwks),{issuer:cfg.issuer,audience:cfg.client,algorithms:['RS256','ES256','PS256'],requiredClaims:['sub','iat','exp','nonce','auth_time']});
  if(!freshMfa(payload,stored.nonce,cfg.client))throw rejected();
  const saved=await db.query(`UPDATE cc_mcp_operations SET mfa_at=to_timestamp($5) WHERE id=$1 AND actor=$2 AND status='pending' AND expires_at>now()
    AND EXISTS(SELECT 1 FROM cc_mcp_subjects WHERE issuer=$3 AND subject=$4 AND user_id=$2) RETURNING id`,[stored.operation,actor,cfg.issuer,payload.sub,payload.auth_time]);
  if(!saved.rowCount)throw rejected();
  return new URL('/admin/administration-chat?operation='+stored.operation,cfg.origin).href;
}
