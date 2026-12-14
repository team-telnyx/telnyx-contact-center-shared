import { randomBytes, randomUUID } from 'node:crypto';
import Provider, { errors } from 'oidc-provider';
import { exportJWK, generateKeyPair } from 'jose';
import { encryptSecret, decryptSecret } from '../secrets.js';
import { postgresOidcAdapter } from './oidc-adapter.mjs';
import {workspaceScopes} from './delegated-scopes.mjs';
import {clientRegistration} from './client-registration.mjs';
import {registrationPath} from './connection-guide.mjs';
import {defaultWorkspace,canOpenCopilot} from './workspaces.mjs';
import { can, effectiveAccess, loadRoleDefinitions } from '../authz/effective.mjs';

export const consoleScopes = ['cc.config.read','cc.config.propose','cc.provider.manage','cc.diagnostics.read','cc.assistant.analytics.read','cc.reports.read','cc.reports.export','cc.images.generate','cc.admin.read','cc.admin.propose','cc.self.read','cc.supervisor.read','cc.help.read'];

async function signingMaterial(db,issuer) {
  let row = (await db.query('SELECT material FROM cc_mcp_issuer_keys WHERE issuer=$1',[issuer])).rows[0];
  if (!row) {
    const {privateKey} = await generateKeyPair('RS256',{extractable:true});
    const jwk = {...await exportJWK(privateKey),kid:randomUUID(),use:'sig',alg:'RS256'};
    const material = encryptSecret(JSON.stringify({jwks:{keys:[jwk]},cookies:[randomBytes(48).toString('base64url')]}));
    row = (await db.query(`INSERT INTO cc_mcp_issuer_keys(issuer,material) VALUES($1,$2)
      ON CONFLICT(issuer) DO UPDATE SET issuer=excluded.issuer RETURNING material`,[issuer,material])).rows[0];
  }
  return JSON.parse(decryptSecret(row.material));
}

export async function consoleAccount(db,id) {
  const {rows:[account]} = await db.query('SELECT id,username,roles,agent_groups,ui_locale FROM users WHERE id=$1 AND active IS TRUE',[id]);
  if (!account) return null;
  const access = await effectiveAccess(account,await loadRoleDefinitions(db,{force:true}));
  const allowed=p=>can(access,p);
  if(!defaultWorkspace(allowed))return null;
  const scopes=new Set(['agent','supervisor','admin'].flatMap(workspace=>workspaceScopes(allowed,workspace)));
  if(scopes.has('cc.config.read'))scopes.add('cc.admin.read');
  if(canOpenCopilot(allowed,'admin')&&allowed('queues:read')&&allowed('queues:update'))scopes.add('cc.admin.propose');
  return {...account,scopes};
}

export async function createInstallationIssuer(db,config) {
  const keys = await signingMaterial(db, config.issuer);
  const provider = new Provider(config.issuer,{
    jwks:keys.jwks,adapter:postgresOidcAdapter(db),
    cookies:{keys:keys.cookies,names:{session:'cc_oidc',interaction:'cc_oidc_interaction',resume:'cc_oidc_resume'}},
    scopes:['openid','offline_access',...consoleScopes],
    responseTypes:['code'],pkce:{required:()=>true},rotateRefreshToken:true,
    ttl:{AccessToken:600,AuthorizationCode:60,Grant:30*86400,RefreshToken:30*86400,Interaction:600,Session:600},
    interactions:{url:(_ctx,interaction)=>config.issuer+'/interaction/'+interaction.uid},
    // Always return to Contact Center to confirm the current browser account at authorization.
    loadExistingGrant:ctx=>ctx.oidc.result?.consent?.grantId ? ctx.oidc.provider.Grant.find(ctx.oidc.result.consent.grantId) : undefined,
    extraTokenClaims:(_ctx,token)=>({cc_grant:token.grantId}),
    routes:{registration:registrationPath},
    features:{devInteractions:{enabled:false},registration:clientRegistration(),revocation:{enabled:true},
      resourceIndicators:{enabled:true,defaultResource:()=>config.resource,useGrantedResource:()=>true,
        getResourceServerInfo:async(_ctx,resource)=>{
          if(resource!==config.resource)throw new errors.InvalidTarget();
          return {scope:consoleScopes.join(' '),audience:resource,accessTokenFormat:'jwt',accessTokenTTL:600,jwt:{sign:{alg:'RS256'}}};
        }}},
    findAccount:async(_ctx,id)=>(await consoleAccount(db,id)) ? {accountId:id,claims:async()=>({sub:id})} : undefined,
    renderError:(ctx,out)=>{ctx.type='application/json';ctx.body={error:out.error};},
  });
  return provider;
}
